/**
 * Universe discovery and definition.
 *
 * A single-instrument backtest needs one symbol, which INSTRUMENT_MAP is
 * enough for. A cross-market backtest needs a *set* of symbols chosen by a
 * rule ("every Binance USDT perp with at least two years of history"), so the
 * set has to be discovered rather than hand-listed — new perps list every
 * week and dead ones stop trading.
 *
 * Two sources:
 *   - `discoverUniverse()` asks the exchange what it currently lists. Use it
 *     when deciding what to ingest.
 *   - `loadStoredUniverse()` asks TimescaleDB what has actually been ingested.
 *     Use it when running a backtest: a symbol the exchange lists today but
 *     which has no stored history is useless to a backtest, and a delisted
 *     symbol whose history we stored is still perfectly tradable in the past.
 *
 * Survivorship bias: `loadStoredUniverse()` deliberately does NOT filter on
 * what the exchange lists today. If a coin traded in 2022 and was delisted in
 * 2024, dropping it would make every historical backtest a study of coins that
 * happened to survive — the classic way to manufacture a profitable strategy.
 */

import { getProvider } from "./providers/registry";
import { getTimescaleRepo } from "./storage/timescale.repo";
import { TIMEFRAME_MS } from "./types";
import type { Exchange, Timeframe } from "./types";

// ─── Types ───────────────────────────────────────────────────────────────────

/**
 * What the contract's underlying actually is.
 *
 * Binance (and others since) list tokenized equity and commodity perps —
 * NVDA, SOXL, XAU, QQQ — next to crypto perps, on the same USDT-settled venue
 * with the same API shape. They are real markets and worth storing, but they
 * are not crypto: mixing them into a crypto cross-sectional sort silently
 * turns it into a cross-asset bet on equity beta. `unknown` means the exchange
 * does not say, in which case nothing is assumed.
 */
export type AssetClass = "crypto" | "equity" | "commodity" | "forex" | "unknown";

/** One instrument as the exchange currently lists it. */
export interface MarketInfo {
  exchange: Exchange;
  /** CCXT unified symbol, e.g. 'BTC/USDT:USDT'. */
  symbol: string;
  base: string;
  quote: string;
  /** Settlement currency for a swap, e.g. 'USDT'. null for spot. */
  settle: string | null;
  /** True for a perpetual swap. */
  swap: boolean;
  /** True for a linear (quote-margined) contract; false for inverse. */
  linear: boolean;
  active: boolean;
  /** 24 h turnover in quote currency, when the exchange reports it. */
  quoteVolume24h: number | null;
  /**
   * Contract size multiplier in base units (Binance lists 1000PEPE etc. as
   * contracts of 1 000 tokens). Price series are per contract either way, so
   * this is informational — returns are unaffected.
   */
  contractSize: number | null;
  /** Underlying asset class, as classified from exchange metadata. */
  assetClass: AssetClass;
  /** Exchange-supplied sector tags, e.g. ['Layer-1', 'Crypto']. */
  tags: string[];
  /** When the instrument started trading, when the exchange reports it. */
  listedAt: Date | null;
}

/** Rule describing which instruments a universe contains. */
export interface UniverseSpec {
  exchange: Exchange;
  /** Settlement/quote currency to keep. Default 'USDT'. */
  quote?: string;
  /** Minimum 24 h turnover in quote currency. Default 0 (no filter). */
  minQuoteVolume24h?: number;
  /** Keep at most this many instruments, highest turnover first. */
  maxSymbols?: number;
  /** Base assets to drop on top of the built-in exclusions. */
  excludeBases?: string[];
  /** Use exactly these symbols and skip discovery entirely. */
  symbols?: string[];
  /**
   * Keep only these asset classes. Default `['crypto', 'unknown']`: crypto
   * perps, plus instruments on exchanges that do not classify their markets,
   * which would otherwise all be dropped.
   */
  assetClasses?: AssetClass[];
  /**
   * Also include instruments the exchange has delisted, read from its public
   * data archive (Binance only).
   *
   * Off by default because it is slower and the extra symbols have no live
   * metadata. On for any backtest that is meant to be believed: see
   * `binance-archive.ts` for why a survivors-only universe flatters a
   * cross-sectional strategy.
   */
  includeDelisted?: boolean;
}

/** One instrument in a universe loaded out of TimescaleDB. */
export interface StoredSeries {
  exchange: Exchange;
  symbol: string;
  timeframe: Timeframe;
  barCount: number;
  firstBar: Date;
  lastBar: Date;
}

// ─── Exclusions ──────────────────────────────────────────────────────────────

/**
 * Bases whose perp is a stablecoin or FX pair against the quote currency.
 * Their returns are ~0 with ~0 vol, which makes any beta estimate meaningless
 * (a near-zero denominator in the vol ratio) and hands a cross-sectional rank
 * the degenerate extremes.
 */
const STABLE_BASES = new Set([
  "USDC", "USDT", "BUSD", "FDUSD", "TUSD", "DAI", "USDP", "USDD", "PYUSD",
  "EUR", "EURI", "GBP", "AUD", "JPY", "TRY", "BRL", "ARS", "XUSD", "USD1",
]);

/**
 * Leveraged / index tokens. Their price is a derivative of another token's
 * price with embedded rebalancing, so their "beta" is a leverage factor rather
 * than a risk exposure and does not belong in a beta sort.
 */
const LEVERAGED_SUFFIX = /(\d+L|\d+S|UP|DOWN|BULL|BEAR|HALF|HEDGE)$/;

/**
 * Whether a base asset should be kept out of a universe.
 *
 * Exported for testing: this rule silently removes instruments, so it is worth
 * pinning down that it drops what it means to and nothing else.
 */
export function isExcludedBase(base: string, extra: Set<string> = new Set()): boolean {
  if (extra.has(base)) return true;
  if (STABLE_BASES.has(base)) return true;
  // Guard against a legitimate base being caught: only strip the leveraged
  // pattern when the stem that remains is itself a plausible ticker.
  const m = base.match(LEVERAGED_SUFFIX);
  if (m && base.length - m[0].length >= 3) return true;
  return false;
}

// ─── Discovery (exchange-facing) ─────────────────────────────────────────────

/**
 * Ask the exchange for every instrument matching the spec, ordered by 24 h
 * turnover (highest first). Instruments with no reported turnover sort last
 * but are kept — a delisted-but-still-listed market can still have history.
 */
export async function discoverUniverse(spec: UniverseSpec): Promise<MarketInfo[]> {
  const provider = getProvider(spec.exchange);
  if (typeof provider.fetchMarkets !== "function") {
    throw new Error(
      `${spec.exchange} cannot enumerate its markets; pass an explicit symbol list instead.`,
    );
  }

  const quote = spec.quote ?? "USDT";
  const extra = new Set((spec.excludeBases ?? []).map((b) => b.toUpperCase()));
  const classes = new Set<AssetClass>(spec.assetClasses ?? ["crypto", "unknown"]);
  const all = await provider.fetchMarkets();

  if (spec.symbols && spec.symbols.length > 0) {
    const wanted = new Set(spec.symbols);
    return all.filter((m) => wanted.has(m.symbol));
  }

  const filtered = all
    .filter(
      (m) =>
        m.swap &&
        m.linear &&
        m.active &&
        m.quote === quote &&
        (m.settle === null || m.settle === quote) &&
        classes.has(m.assetClass) &&
        !isExcludedBase(m.base.toUpperCase(), extra) &&
        (m.quoteVolume24h ?? 0) >= (spec.minQuoteVolume24h ?? 0),
    )
    .sort((a, b) => (b.quoteVolume24h ?? 0) - (a.quoteVolume24h ?? 0));

  const live = spec.maxSymbols != null ? filtered.slice(0, spec.maxSymbols) : filtered;

  if (!spec.includeDelisted) return live;

  // Delisted instruments come from two places, because neither is complete:
  //
  //   1. The exchange's own market list still carries recently delisted perps
  //      with `active: false` — and with their metadata intact, so their asset
  //      class is known rather than assumed.
  //   2. Older ones have dropped out of it entirely and survive only in the
  //      public data archive, where all that remains is the symbol name.
  //
  // Both are appended after the live set (which is turnover-ordered) and
  // marked inactive, so a caller can always tell which part of its universe no
  // longer trades.
  const isCandidate = (m: MarketInfo) =>
    m.swap &&
    m.linear &&
    !m.active &&
    m.quote === quote &&
    (m.settle === null || m.settle === quote) &&
    classes.has(m.assetClass) &&
    !isExcludedBase(m.base.toUpperCase(), extra);

  const fromExchange = all.filter(isCandidate).map(
    (m): MarketInfo => ({ ...m, tags: [...m.tags, "delisted"] }),
  );

  const known = new Set([...all.map((m) => m.symbol)]);
  const fromArchive = (await discoverArchivedSymbols(spec.exchange))
    .filter((d) => !known.has(d.unified))
    .filter((d) => d.quote === quote)
    .filter((d) => !isExcludedBase(d.base.toUpperCase(), extra))
    .map(
      (d): MarketInfo => ({
        exchange: spec.exchange,
        symbol: d.unified,
        base: d.base,
        quote: d.quote,
        settle: d.quote,
        swap: true,
        linear: true,
        active: false,
        quoteVolume24h: null,
        contractSize: null,
        // Nothing but the name survived, so no claim is made about what this
        // was. Callers keeping 'unknown' (the default) get these; callers that
        // insist on 'crypto' exclude them.
        assetClass: "unknown",
        tags: ["delisted", "archive-only"],
        listedAt: null,
      }),
    )
    .filter((m) => classes.has(m.assetClass));

  return [...live, ...fromExchange, ...fromArchive];
}

/** Historical symbol set for an exchange that publishes one. */
async function discoverArchivedSymbols(exchange: Exchange) {
  if (exchange !== "binance") return [];
  const { listBinanceFuturesSymbols } = await import("./providers/binance-archive");
  return listBinanceFuturesSymbols();
}

// ─── Stored universe (database-facing) ───────────────────────────────────────

export interface StoredUniverseQuery {
  exchange: Exchange;
  timeframe: Timeframe;
  /** Only series with at least this many stored bars. Default 1. */
  minBars?: number;
  /** Only series whose history starts at or before this instant. */
  startsBy?: Date;
  /** Only series whose history runs to at least this instant. */
  endsAfter?: Date;
  /** Restrict to these symbols (still subject to the other filters). */
  symbols?: string[];
  /** Drop stablecoin / leveraged bases. Default true. */
  excludeDegenerate?: boolean;
}

/**
 * List the series actually present in TimescaleDB for an (exchange, timeframe),
 * newest-coverage first. This is the input a cross-market backtest should use:
 * it describes the data that exists, including instruments the exchange has
 * since delisted.
 */
export async function loadStoredUniverse(
  query: StoredUniverseQuery,
): Promise<StoredSeries[]> {
  const repo = getTimescaleRepo();
  const coverage = await repo.getCandleCoverage();
  const minBars = query.minBars ?? 1;
  const wanted = query.symbols ? new Set(query.symbols) : null;
  const excludeDegenerate = query.excludeDegenerate ?? true;

  return coverage
    .filter((c) => c.exchange === query.exchange && c.timeframe === query.timeframe)
    .filter((c) => (wanted ? wanted.has(c.symbol) : true))
    .filter((c) => c.barCount >= minBars)
    .filter((c) => (query.startsBy ? c.oldestBar <= query.startsBy : true))
    .filter((c) => (query.endsAfter ? c.newestBar >= query.endsAfter : true))
    .filter((c) =>
      excludeDegenerate ? !isExcludedBase(baseOf(c.symbol), new Set()) : true,
    )
    .map(
      (c): StoredSeries => ({
        exchange: c.exchange as Exchange,
        symbol: c.symbol,
        timeframe: c.timeframe as Timeframe,
        barCount: c.barCount,
        firstBar: c.oldestBar,
        lastBar: c.newestBar,
      }),
    )
    .sort((a, b) => b.barCount - a.barCount);
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** 'BTC/USDT:USDT' → 'BTC'. */
export function baseOf(symbol: string): string {
  return symbol.split("/")[0].toUpperCase();
}

/** Expected bar count for a window, used for coverage percentages. */
export function expectedBars(
  startTime: Date,
  endTime: Date,
  timeframe: Timeframe,
): number {
  return Math.max(
    0,
    Math.floor((endTime.getTime() - startTime.getTime()) / TIMEFRAME_MS[timeframe]),
  );
}
