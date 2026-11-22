/**
 * CCXTProvider — wraps the CCXT unified API for historical market data.
 *
 * Phase 1: Binance USDT-margined perpetuals — OHLCV candles.
 * Phase 2: Bybit + OKX; funding rate history; open interest history.
 * Phase 3: replaced for Hyperliquid by NativeHyperliquidProvider.
 *
 * IMPORTANT: 'ccxt' must be listed in next.config.ts serverExternalPackages
 * so Next.js does not attempt to bundle it. CCXT uses dynamic require() calls
 * and native bindings that are incompatible with webpack bundling.
 */

import type { Exchange as ExchangeId, Timeframe, Candle, FundingRate, OpenInterest } from "../types";
import { TIMEFRAME_MS } from "../types";
import type { MarketDataProvider } from "./base";
import type { AssetClass, MarketInfo } from "../universe";
import { toRawSymbol } from "./binance-archive";

// ─── Exchange constructor config ──────────────────────────────────────────────

interface ExchangeConfig {
  ccxtId: string;
  options: Record<string, unknown>;
}

const EXCHANGE_CONFIGS: Record<ExchangeId, ExchangeConfig> = {
  binance: {
    ccxtId: "binance",
    options: {
      // 'future' = USDT-margined perpetuals & futures on Binance
      defaultType: "future",
    },
  },
  bybit: {
    ccxtId: "bybit",
    options: { defaultType: "swap" },
  },
  okx: {
    ccxtId: "okx",
    options: { defaultType: "swap" },
  },
  hyperliquid: {
    // Phase 3: replaced by NativeHyperliquidProvider.
    // Listed here so the registry doesn't crash on lookup.
    ccxtId: "hyperliquid",
    options: {},
  },
};

// ─── CCXTProvider ─────────────────────────────────────────────────────────────

export class CCXTProvider implements MarketDataProvider {
  readonly exchangeId: string;

  private readonly config: ExchangeConfig;
  // Lazily instantiated — avoids importing ccxt at module load time
  private client: import("ccxt").Exchange | null = null;

  constructor(exchange: ExchangeId) {
    const cfg = EXCHANGE_CONFIGS[exchange];
    if (!cfg) throw new Error(`CCXTProvider: unsupported exchange "${exchange}"`);
    this.exchangeId = exchange;
    this.config = cfg;
  }

  // ── Internal helpers ──────────────────────────────────────────────────────

  private async getClient(): Promise<import("ccxt").Exchange> {
    if (this.client) return this.client;

    const ccxt = await import("ccxt");
    type CcxtModule = Record<
      string,
      new (config: Record<string, unknown>) => import("ccxt").Exchange
    >;
    const ExchangeClass = (ccxt as unknown as CcxtModule)[this.config.ccxtId];

    if (!ExchangeClass) {
      throw new Error(`CCXT: no exchange class found for id "${this.config.ccxtId}"`);
    }

    this.client = new ExchangeClass({
      ...this.config.options,
      // Rate limiting is handled externally by RateLimiter — disable CCXT's
      // built-in throttle so we have precise control over request pacing.
      enableRateLimit: false,
    });

    return this.client;
  }

  // ── MarketDataProvider ────────────────────────────────────────────────────

  /**
   * Fetch up to `limit` closed OHLCV candles starting from `since`.
   *
   * Binance caps fetchOHLCV at 1 500 candles per call; we enforce 1 000
   * to stay well within any exchange's limit.
   *
   * The current in-progress candle (open_time + tfMs > now) is excluded.
   *
   * A symbol the exchange no longer lists is not in `loadMarkets`, so ccxt's
   * unified call rejects it before any request goes out. Binance still serves
   * its klines, and that history is exactly what a backtest needs if it is not
   * to study survivors only — so for Binance those symbols fall through to the
   * raw endpoint instead of failing.
   */
  async fetchCandles(
    symbol: string,
    timeframe: Timeframe,
    since: Date,
    limit: number,
  ): Promise<Candle[]> {
    const client = await this.getClient();
    const tfMs = TIMEFRAME_MS[timeframe];
    const sinceMs = since.getTime();
    const safeLimit = Math.min(limit, 1_000);

    await client.loadMarkets();
    if (!client.markets?.[symbol]) {
      if (this.exchangeId !== "binance") {
        throw new Error(
          `${this.exchangeId} does not list ${symbol}, and only Binance has a ` +
            `delisted-history fallback.`,
        );
      }
      return this.fetchDelistedBinanceCandles(symbol, timeframe, sinceMs, safeLimit);
    }

    const raw = await client.fetchOHLCV(symbol, timeframe, sinceMs, safeLimit);
    const now = Date.now();

    return raw
      .filter((bar) => {
        const ts = bar[0] as number;
        return typeof ts === "number" && ts + tfMs <= now;
      })
      .map((bar): Candle => {
        const ts = bar[0] as number;
        const openTime = new Date(ts);
        return {
          exchange: this.exchangeId as ExchangeId,
          symbol,
          timeframe,
          openTime,
          closeTime: new Date(ts + tfMs),
          open: bar[1] as number,
          high: bar[2] as number,
          low: bar[3] as number,
          close: bar[4] as number,
          volume: bar[5] as number,
          quoteVolume: 0,
          tradeCount: null,
          closed: true,
        };
      });
  }

  /**
   * Candles for a Binance symbol that is no longer listed.
   *
   * Calls the USD-M klines endpoint directly, since the unified path needs the
   * symbol to be in `loadMarkets`. The raw payload also carries quote volume
   * and trade count, which the unified OHLCV array drops, so delisted series
   * are stored slightly richer than live ones rather than poorer.
   */
  private async fetchDelistedBinanceCandles(
    symbol: string,
    timeframe: Timeframe,
    sinceMs: number,
    limit: number,
  ): Promise<Candle[]> {
    const client = await this.getClient();
    const tfMs = TIMEFRAME_MS[timeframe];
    const rawSymbol = toRawSymbol(symbol);

    type Kline = [number, string, string, string, string, string, number, string, number, ...unknown[]];

    const rows = (await (
      client as unknown as {
        fapiPublicGetKlines: (p: Record<string, unknown>) => Promise<Kline[]>;
      }
    ).fapiPublicGetKlines({
      symbol: rawSymbol,
      interval: timeframe,
      startTime: sinceMs,
      limit,
    })) as Kline[];

    const now = Date.now();

    return rows
      .filter((r) => {
        const ts = Number(r[0]);
        return Number.isFinite(ts) && ts + tfMs <= now;
      })
      .map((r): Candle => {
        const ts = Number(r[0]);
        return {
          exchange: this.exchangeId as ExchangeId,
          symbol,
          timeframe,
          openTime: new Date(ts),
          closeTime: new Date(ts + tfMs),
          open: Number(r[1]),
          high: Number(r[2]),
          low: Number(r[3]),
          close: Number(r[4]),
          volume: Number(r[5]),
          quoteVolume: Number(r[7]) || 0,
          tradeCount: Number.isFinite(Number(r[8])) ? Number(r[8]) : null,
          closed: true,
        };
      });
  }

  /**
   * Fetch historical funding rate events.
   *
   * CCXT returns: [{ symbol, fundingRate, timestamp, datetime, markPrice? }, ...]
   * Binance/Bybit limit: 1 000 per call.
   */
  async fetchFundingRates(
    symbol: string,
    since: Date,
    limit: number,
  ): Promise<FundingRate[]> {
    const client = await this.getClient();
    const safeLimit = Math.min(limit, 1_000);

    // Not all CCXT exchange instances expose fetchFundingRateHistory
    if (typeof (client as unknown as Record<string, unknown>).fetchFundingRateHistory !== "function") {
      throw new Error(
        `${this.exchangeId} does not support fetchFundingRateHistory`,
      );
    }

    // Same gap as in fetchCandles: a delisted symbol is not in loadMarkets, so
    // the unified call rejects it. Binance still serves its funding history,
    // and a short leg's carry on instruments that later died is exactly the
    // part a survivorship-corrected backtest must not be missing.
    await client.loadMarkets();
    if (!client.markets?.[symbol]) {
      if (this.exchangeId !== "binance") {
        throw new Error(
          `${this.exchangeId} does not list ${symbol}, and only Binance has a ` +
            `delisted-history fallback.`,
        );
      }
      return this.fetchDelistedBinanceFunding(symbol, since, safeLimit);
    }

    type FundingEvent = {
      symbol: string;
      fundingRate: number;
      timestamp: number;
      markPrice?: number;
    };

    const raw: FundingEvent[] = await (
      client as unknown as {
        fetchFundingRateHistory: (
          symbol: string,
          since: number,
          limit: number,
        ) => Promise<FundingEvent[]>;
      }
    ).fetchFundingRateHistory(symbol, since.getTime(), safeLimit);

    return raw
      .filter((r) => typeof r.timestamp === "number" && typeof r.fundingRate === "number")
      .map((r): FundingRate => ({
        exchange: this.exchangeId as ExchangeId,
        symbol,
        fundingTime: new Date(r.timestamp),
        fundingRate: r.fundingRate,
        markPrice: r.markPrice ?? null,
      }));
  }

  /**
   * Funding history for a Binance symbol that is no longer listed.
   *
   * Calls the USD-M funding-rate endpoint directly, for the same reason
   * `fetchDelistedBinanceCandles` exists: the unified path needs the symbol in
   * `loadMarkets`, and a delisted symbol never is.
   */
  private async fetchDelistedBinanceFunding(
    symbol: string,
    since: Date,
    limit: number,
  ): Promise<FundingRate[]> {
    const client = await this.getClient();
    const rawSymbol = toRawSymbol(symbol);

    type RawFunding = { symbol: string; fundingRate: string; fundingTime: number | string };

    const rows = (await (
      client as unknown as {
        fapiPublicGetFundingRate: (p: Record<string, unknown>) => Promise<RawFunding[]>;
      }
    ).fapiPublicGetFundingRate({
      symbol: rawSymbol,
      startTime: since.getTime(),
      limit,
    })) as RawFunding[];

    return rows
      .filter((r) => Number.isFinite(Number(r.fundingTime)) && Number.isFinite(Number(r.fundingRate)))
      .map(
        (r): FundingRate => ({
          exchange: this.exchangeId as ExchangeId,
          symbol,
          fundingTime: new Date(Number(r.fundingTime)),
          fundingRate: Number(r.fundingRate),
          // The raw endpoint reports no mark price; the backtest falls back to
          // the bar's close, which is what `barFundingCost` already does.
          markPrice: null,
        }),
      );
  }

  /**
   * Fetch historical open interest snapshots.
   *
   * CCXT returns: [{ symbol, openInterest, openInterestValue?, timestamp }, ...]
   * Binance limit: 500 per call. OKX: 100.
   */
  async fetchOpenInterest(
    symbol: string,
    timeframe: Timeframe,
    since: Date,
    limit: number,
  ): Promise<OpenInterest[]> {
    const client = await this.getClient();
    const safeLimit = Math.min(limit, 500);

    if (typeof (client as unknown as Record<string, unknown>).fetchOpenInterestHistory !== "function") {
      throw new Error(`${this.exchangeId} does not support fetchOpenInterestHistory`);
    }

    // CCXT normalised shape for OI history entries.
    // Binance returns `openInterestAmount` (not `openInterest`), so we
    // accept both field names for cross-exchange compatibility.
    type OIEntry = {
      symbol: string;
      openInterest?: number;        // some exchanges (OKX, Bybit)
      openInterestAmount?: number;  // Binance
      openInterestValue?: number;
      timestamp: number;
    };

    // Binance and some other exchanges do not accept a `since` timestamp on the
    // OI history endpoint — passing one returns error -1130. We fetch the latest
    // `limit` records and rely on ON CONFLICT DO NOTHING for idempotency.
    const raw: OIEntry[] = await (
      client as unknown as {
        fetchOpenInterestHistory: (
          symbol: string,
          timeframe: string,
          since: number | undefined,
          limit: number,
        ) => Promise<OIEntry[]>;
      }
    ).fetchOpenInterestHistory(symbol, timeframe, undefined, safeLimit);

    return raw
      .filter((r) => {
        const oi = r.openInterestAmount ?? r.openInterest;
        return typeof r.timestamp === "number" && typeof oi === "number";
      })
      .map((r): OpenInterest => {
        const oi = (r.openInterestAmount ?? r.openInterest) as number;
        return {
          exchange: this.exchangeId as ExchangeId,
          symbol,
          timeframe,
          ts: new Date(r.timestamp),
          openInterest: oi,
          openInterestValue: r.openInterestValue ?? null,
        };
      });
  }

  /**
   * List every instrument the exchange currently publishes, annotated with
   * 24 h turnover so a universe can be cut by liquidity.
   *
   * Turnover comes from bulk `fetchTickers()` calls, one per contract subtype:
   * Binance rejects a request that mixes linear and inverse symbols. It is
   * best-effort — when the exchange refuses a bulk call (some rate-limit it
   * hard), those markets are still returned with `quoteVolume24h: null` rather
   * than failing discovery outright.
   */
  async fetchMarkets(): Promise<MarketInfo[]> {
    const client = await this.getClient();
    const markets = await client.loadMarkets();

    const entries = Object.values(markets).filter(
      (m): m is NonNullable<typeof m> => m != null,
    );

    const tickers: Record<string, { quoteVolume?: number }> = {};
    const subTypes: Array<{ label: string; linear: boolean }> = [
      { label: "linear", linear: true },
      { label: "inverse", linear: false },
    ];

    for (const sub of subTypes) {
      const symbols = entries
        .filter(
          (m) =>
            m.swap === true && m.active !== false && (m.linear === true) === sub.linear,
        )
        .map((m) => m.symbol);
      if (symbols.length === 0) continue;

      try {
        Object.assign(tickers, await client.fetchTickers(symbols));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(
          `[ccxt:${this.exchangeId}] fetchTickers(${sub.label}) failed (${msg}); ` +
            `those markets keep quoteVolume24h: null.`,
        );
      }
    }

    return entries.map((m): MarketInfo => {
      const qv = tickers[m.symbol]?.quoteVolume;
      const info = (m.info ?? {}) as Record<string, unknown>;
      return {
        exchange: this.exchangeId as ExchangeId,
        symbol: m.symbol,
        base: m.base ?? "",
        quote: m.quote ?? "",
        settle: m.settle ?? null,
        swap: m.swap === true,
        linear: m.linear === true,
        active: m.active !== false,
        quoteVolume24h: typeof qv === "number" && Number.isFinite(qv) ? qv : null,
        contractSize: typeof m.contractSize === "number" ? m.contractSize : null,
        assetClass: classifyAssetClass(info),
        tags: readTags(info),
        listedAt: readListedAt(info),
      };
    });
  }
}

// ─── Market metadata normalisation ────────────────────────────────────────────
//
// Exchanges have started listing tokenized equity and commodity perps beside
// crypto ones. Binance tags them in the raw market payload
// (`underlyingType: 'EQUITY' | 'COMMODITY' | 'COIN'`, `underlyingSubType`
// including 'TradFi'), so the distinction can be read rather than guessed from
// ticker names. Exchanges that say nothing classify as 'unknown', which callers
// treat as "no claim made" instead of "crypto".

function classifyAssetClass(info: Record<string, unknown>): AssetClass {
  const underlying = String(info.underlyingType ?? "").toUpperCase();
  if (underlying === "COIN") return "crypto";
  if (underlying === "EQUITY") return "equity";
  if (underlying === "COMMODITY") return "commodity";
  if (underlying === "FOREX" || underlying === "CURRENCY") return "forex";

  const tags = readTags(info).map((t) => t.toLowerCase());
  if (tags.includes("crypto")) return "crypto";
  if (tags.includes("tradfi")) return "equity";
  return "unknown";
}

function readTags(info: Record<string, unknown>): string[] {
  const raw = info.underlyingSubType;
  if (Array.isArray(raw)) return raw.filter((t): t is string => typeof t === "string");
  if (typeof raw === "string" && raw.length > 0) return [raw];
  return [];
}

function readListedAt(info: Record<string, unknown>): Date | null {
  const raw = info.onboardDate ?? info.launchTime ?? info.listTime;
  const ms = typeof raw === "string" ? Number(raw) : typeof raw === "number" ? raw : NaN;
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d;
}
