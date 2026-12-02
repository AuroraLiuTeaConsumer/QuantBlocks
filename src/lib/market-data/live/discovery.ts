import { getTimescalePool } from "../storage/timescale.client";
import { INSTRUMENT_MAP } from "../types";
import { BINANCE_HTTP, HL_HTTP, jsonRequest } from "./adapters";
import { configuredMarkets, type LiveExchange, type LiveMarket } from "./types";

/** Existing stored markets plus built-in selector markets, intersected with active listings. */
export function intersectMarkets(
  exchange: LiveExchange,
  symbols: string[],
  activeCoins: Set<string>,
): LiveMarket[] {
  return [...new Set(symbols)]
    .flatMap((symbol) => {
      const coin = symbol.split("/")[0];
      if (!activeCoins.has(coin)) return [];
      return [
        {
          exchange,
          symbol,
          coin,
          instrument:
            Object.entries(INSTRUMENT_MAP).find(
              ([, m]) => m.exchange === exchange && m.symbol === symbol,
            )?.[0] ?? null,
        },
      ];
    })
    .sort((a, b) => a.symbol.localeCompare(b.symbol));
}
export async function discoverMarkets(exchange: LiveExchange): Promise<LiveMarket[]> {
  const stored = await getTimescalePool().query<{ symbol: string }>(
    "SELECT DISTINCT symbol FROM candles WHERE exchange=$1",
    [exchange],
  );
  const symbols = [
    ...stored.rows.map((r) => r.symbol),
    ...configuredMarkets()
      .filter((m) => m.exchange === exchange)
      .map((m) => m.symbol),
  ];
  let active: Set<string>;
  if (exchange === "binance") {
    const raw = (await jsonRequest(`${BINANCE_HTTP}/fapi/v1/exchangeInfo`)) as {
      symbols: {
        status: string;
        contractType: string;
        quoteAsset: string;
        baseAsset: string;
        underlyingType: string;
      }[];
    };
    if (!Array.isArray(raw.symbols)) throw new Error("Invalid Binance exchangeInfo");
    const equities = new Set(
      raw.symbols
        .filter(
          (s) =>
            s.status === "TRADING" &&
            s.quoteAsset === "USDT" &&
            s.underlyingType === "EQUITY" &&
            s.contractType === "TRADIFI_PERPETUAL",
        )
        .map((s) => s.baseAsset),
    );
    for (const coin of equities) symbols.push(coin + "/USDT:USDT");
    active = new Set(
      raw.symbols
        .filter(
          (s) =>
            s.status === "TRADING" && s.contractType === "PERPETUAL" && s.quoteAsset === "USDT",
        )
        .map((s) => s.baseAsset),
    );
    for (const coin of equities) active.add(coin);
    return intersectMarkets(exchange, symbols, active).map((m) => ({
      ...m,
      equity: equities.has(m.coin),
    }));
  } else {
    const raw = (await jsonRequest(HL_HTTP, { type: "meta" })) as {
      universe: { name: string; isDelisted?: boolean }[];
    };
    if (!Array.isArray(raw.universe)) throw new Error("Invalid Hyperliquid meta");
    active = new Set(raw.universe.filter((s) => !s.isDelisted).map((s) => s.name));
  }
  return intersectMarkets(exchange, symbols, active);
}
export async function registerMarkets(exchange: LiveExchange, markets: LiveMarket[]) {
  const client = await getTimescalePool().connect();
  try {
    await client.query("BEGIN");
    await client.query("UPDATE live_markets SET active=false WHERE exchange=$1", [exchange]);
    for (const m of markets)
      await client.query(
        `INSERT INTO live_markets(exchange,symbol,coin,instrument,active,equity) VALUES($1,$2,$3,$4,true,$5)
      ON CONFLICT(exchange,symbol) DO UPDATE SET active=true,coin=$3,instrument=$4,equity=$5`,
        [m.exchange, m.symbol, m.coin, m.instrument, !!m.equity],
      );
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}
