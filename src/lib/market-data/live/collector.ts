import { TIMEFRAMES, TIMEFRAME_MS, type Candle } from "../types";
import { getTimescalePool } from "../storage/timescale.client";
import { repairWindow } from "./repair";
import { discoverMarkets, registerMarkets } from "./discovery";
import { type LiveExchange, type LiveMarket } from "./types";
import {
  binanceQuote,
  hyperliquidQuote,
  fetchQuotes,
  fetchClosedCandles,
  websocketCandle,
} from "./adapters";
import {
  ensureSeries,
  readCursor,
  writeCursor,
  writeCandles,
  writeQuote,
  writeFeed,
} from "./store";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class LiveCollector {
  private stopping = false;
  private sockets = new Set<WebSocket>();
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private pending = new Map<string, Candle>();
  private quotePending = new Map<string, import("./types").Quote>();
  private connections = new Map<LiveExchange, number>();
  private errors = new Map<LiveExchange, string>();
  private repairRequested = new Set<LiveExchange>();
  private markets: LiveMarket[];
  private generation = 0;
  constructor(markets: LiveMarket[] = []) {
    this.markets = markets;
  }
  private async refreshMarkets() {
    for (const exchange of ["binance", "hyperliquid"] as const) {
      try {
        const found = await discoverMarkets(exchange);
        if (
          found.map((m) => m.symbol).join() ===
          this.markets
            .filter((m) => m.exchange === exchange)
            .map((m) => m.symbol)
            .join()
        )
          continue;
        // Register/checkpoint new markets before exposing them to WebSocket writes.
        const newSeries = found
          .filter(
            (m) => !this.markets.some((x) => x.exchange === exchange && x.symbol === m.symbol),
          )
          .flatMap((m) => TIMEFRAMES.map((tf) => ({ m, tf })));
        for (let i = 0; i < newSeries.length && !this.stopping; i += 4)
          await Promise.all(newSeries.slice(i, i + 4).map(({ m, tf }) => ensureSeries(m, tf)));
        if (this.stopping) return;
        await registerMarkets(exchange, found);
        this.markets = [...this.markets.filter((m) => m.exchange !== exchange), ...found];
        console.log(`[live:${exchange}] tracking ${found.length} active stored markets`);
      } catch (e) {
        this.error(exchange, e);
      }
    }
  }
  private async discoveryLoop() {
    while (!this.stopping) {
      for (let i = 0; i < (this.markets.length ? 600 : 60) && !this.stopping; i++)
        await sleep(1000);
      if (this.stopping) return;
      const before = this.markets.map((m) => `${m.exchange}:${m.symbol}`).join();
      await this.refreshMarkets();
      if (before !== this.markets.map((m) => `${m.exchange}:${m.symbol}`).join())
        this.reconnectAll();
    }
  }
  private reconnectAll() {
    this.generation++;
    for (const ws of this.sockets) ws.close();
    this.connections.clear();
    for (const ex of ["binance", "hyperliquid"] as const) {
      const ms = this.markets.filter((m) => m.exchange === ex);
      if (ms.length) this.connect(ex, ms);
    }
  }
  stop() {
    this.stopping = true;
    for (const t of this.timers) clearTimeout(t);
    for (const s of this.sockets) s.close();
  }
  private later(fn: () => void, ms: number) {
    const t = setTimeout(() => {
      this.timers.delete(t);
      if (!this.stopping) fn();
    }, ms);
    this.timers.add(t);
  }
  private error(exchange: LiveExchange, e: unknown) {
    this.errors.set(exchange, message(e));
    console.warn(`[live:${exchange}] ${message(e)}`);
  }

  async run() {
    // Dedicated connection + advisory lock prevents two collectors advancing one checkpoint.
    const lock = await getTimescalePool().connect();
    const acquired = await lock.query("SELECT pg_try_advisory_lock(71503482) AS ok");
    if (!acquired.rows[0].ok) {
      lock.release();
      throw new Error("Another live collector is already running");
    }
    lock.on("error", () => this.stop());
    try {
      await this.refreshMarkets();
      this.reconnectAll();
      const exchanges = ["binance", "hyperliquid"] as const;
      await Promise.all([
        this.flushLoop(),
        this.discoveryLoop(),
        ...exchanges.flatMap((exchange) => [this.quotesLoop(exchange), this.repairLoop(exchange)]),
      ]);
    } finally {
      this.stop();
      await lock.query("SELECT pg_advisory_unlock(71503482)").catch(() => undefined);
      lock.release();
    }
  }
  private connect(exchange: LiveExchange, markets: LiveMarket[], attempt = 0) {
    if (this.stopping) return;
    // Binance's market streams require the /market route (not the legacy root).
    if (exchange === "binance" && markets.length > 60) {
      for (let i = 0; i < markets.length; i += 60) this.connect(exchange, markets.slice(i, i + 60));
      return;
    }
    const streams = markets.flatMap((m) => [
      ...TIMEFRAMES.map((tf) => `${m.coin.toLowerCase()}usdt@kline_${tf}`),
      `${m.coin.toLowerCase()}usdt@ticker`,
    ]);
    const generation = this.generation;
    const ws = new WebSocket(
      exchange === "binance"
        ? "wss://fstream.binance.com/market/ws"
        : "wss://api.hyperliquid.xyz/ws",
    );
    this.sockets.add(ws);
    let lastMessage = Date.now();
    let opened = false;
    ws.addEventListener("open", () => {
      if (generation !== this.generation) {
        ws.close();
        return;
      }
      opened = true;
      this.connections.set(exchange, (this.connections.get(exchange) ?? 0) + 1);
      this.errors.delete(exchange);
      this.repairRequested.add(exchange);
      console.log(
        `[live:${exchange}] connected (${markets.length} markets, ${TIMEFRAMES.length} intervals)`,
      );
      if (exchange === "binance") {
        for (let i = 0; i < streams.length; i += 100)
          this.later(
            () => {
              if (ws.readyState === WebSocket.OPEN)
                ws.send(
                  JSON.stringify({
                    method: "SUBSCRIBE",
                    params: streams.slice(i, i + 100),
                    id: i + 1,
                  }),
                );
            },
            Math.floor(i / 100) * 400,
          );
      }
      if (exchange === "hyperliquid") {
        const intervals = markets.length * 9 <= 1000 ? TIMEFRAMES : (["1m"] as const);
        const subs = markets.flatMap((m) => [
          ...intervals.map((interval) => ({ type: "candle", coin: m.coin, interval })),
          { type: "activeAssetCtx", coin: m.coin },
        ]);
        subs.forEach((subscription, i) =>
          this.later(() => {
            if (ws.readyState === WebSocket.OPEN)
              ws.send(JSON.stringify({ method: "subscribe", subscription }));
          }, i * 100),
        );
      }
    });
    ws.addEventListener("message", (event) => {
      if (generation !== this.generation) return;
      lastMessage = Date.now();
      try {
        const parsed = JSON.parse(String(event.data));
        const raw = exchange === "binance" && !parsed.data ? { data: parsed } : parsed;
        if (raw.channel === "error" || raw.error || raw.code || raw.data?.code) {
          this.error(exchange, JSON.stringify(raw));
          return;
        }
        const candle = websocketCandle(markets, raw);
        if (candle)
          this.pending.set(
            `${exchange}:${candle.symbol}:${candle.timeframe}:${candle.openTime.getTime()}`,
            candle,
          );
        if (exchange === "binance" && raw.data?.e === "24hrTicker") {
          const m = markets.find((m) => m.coin + "USDT" === raw.data.s);
          if (m) {
            const q = binanceQuote(m, raw.data, {}, null);
            if (q) this.quotePending.set(`${exchange}:${m.symbol}`, q);
          }
        } else if (exchange === "hyperliquid" && raw.channel === "activeAssetCtx") {
          const m = markets.find((m) => m.coin === raw.data?.coin);
          if (m) {
            const q = hyperliquidQuote(m, raw.data.ctx);
            if (q) this.quotePending.set(`${exchange}:${m.symbol}`, q);
          }
        }
      } catch (e) {
        this.error(exchange, e);
      }
    });
    const heartbeat = () => {
      if (ws.readyState === WebSocket.CLOSED) return;
      if (Date.now() - lastMessage > 60_000) {
        this.error(exchange, "WebSocket silent for 60s; reconnecting");
        ws.close();
      } else if (exchange === "hyperliquid" && ws.readyState === WebSocket.OPEN)
        ws.send(JSON.stringify({ method: "ping" }));
      this.later(heartbeat, 20_000);
    };
    this.later(heartbeat, 20_000);
    ws.addEventListener("error", () => {
      this.error(exchange, "WebSocket connection error");
      ws.close();
    });
    ws.addEventListener("close", () => {
      this.sockets.delete(ws);
      if (generation !== this.generation) return;
      if (opened)
        this.connections.set(exchange, Math.max(0, (this.connections.get(exchange) ?? 1) - 1));
      this.repairRequested.add(exchange);
      this.later(
        () => {
          if (generation === this.generation)
            this.connect(exchange, markets, opened ? 0 : attempt + 1);
        },
        Math.min(60_000, 1000 * 2 ** Math.min(attempt, 6)) + Math.random() * 1000,
      );
    });
  }
  private async flushLoop() {
    while (!this.stopping) {
      const batch = [...this.pending.entries()].slice(0, 1000);
      try {
        await writeCandles(batch.map(([, c]) => c));
        for (const [k, c] of batch) if (this.pending.get(k) === c) this.pending.delete(k);
        for (const [key, q] of [...this.quotePending].slice(0, 1000)) {
          // Binance ticker does not include funding. Preserve REST-fetched carry metadata.
          const old = this.restQuotes.get(key);
          await writeQuote(
            q.fundingRate === null && old
              ? {
                  ...q,
                  fundingRate: old.fundingRate,
                  fundingIntervalHours: old.fundingIntervalHours,
                }
              : q,
          );
          if (this.quotePending.get(key) === q) this.quotePending.delete(key);
        }
        for (const exchange of new Set(this.markets.map((m) => m.exchange)))
          await writeFeed(
            exchange,
            (this.connections.get(exchange) ?? 0) >=
              (exchange === "binance"
                ? Math.ceil(this.markets.filter((m) => m.exchange === exchange).length / 60)
                : 1),
            this.errors.get(exchange) ?? null,
          );
      } catch (e) {
        console.warn(`[live] flush: ${message(e)}`);
      }
      // Bound memory during a DB outage; REST/checkpoint repair recovers discarded bars.
      if (this.pending.size > 10000) this.pending.clear();
      await sleep(1000);
    }
  }
  private restQuotes = new Map<string, import("./types").Quote>();
  private async quotesLoop(exchange: LiveExchange) {
    while (!this.stopping) {
      const markets = this.markets.filter((m) => m.exchange === exchange);
      try {
        const quotes = await fetchQuotes(markets);

        for (const q of quotes) {
          this.restQuotes.set(`${exchange}:${q.symbol}`, q);
          await writeQuote(q);
        }
        if (quotes.length !== markets.length)
          throw new Error("Some tracked markets are unavailable from the exchange");
        if (markets.length) this.errors.delete(exchange);
      } catch (e) {
        this.error(exchange, e);
      }
      await sleep(15_000);
    }
  }
  private async repairLoop(exchange: LiveExchange) {
    while (!this.stopping) {
      const markets = this.markets.filter((m) => m.exchange === exchange);
      this.repairRequested.delete(exchange);
      for (const m of markets)
        for (const tf of TIMEFRAMES) {
          if (this.stopping) return;
          let cursor: number | undefined;
          try {
            cursor = await readCursor(m, tf);
            const width = TIMEFRAME_MS[tf],
              end = Math.floor(Date.now() / width) * width;
            // Keep the live edge current even during a large historical catch-up.
            if (exchange === "hyperliquid" || !(this.connections.get(exchange) ?? 0)) {
              const recent = await fetchClosedCandles(m, tf, end - 2 * width, end);
              await writeCandles(recent);
            }
            if (cursor >= end) continue;
            // HL only serves the last 5000 candles. Never silently skip unrecoverable history.
            if (exchange === "hyperliquid" && cursor < end - 4998 * width) {
              await writeCursor(
                m,
                tf,
                cursor,
                "Gap exceeds Hyperliquid's 5000-candle retention; historical import required",
              );
              continue;
            }
            cursor = await repairWindow(m, tf, cursor, end);
          } catch (e) {
            if (cursor !== undefined)
              await writeCursor(m, tf, cursor, message(e)).catch(() => undefined);
            this.error(exchange, e);
            await sleep(5000);
          } finally {
            await sleep(350);
          }
        }
      // Reconcile periodically even without reconnects (lost messages/failed inserts).
      for (let i = 0; i < 15 && !this.stopping && !this.repairRequested.has(exchange); i++)
        await sleep(1000);
    }
  }
}
