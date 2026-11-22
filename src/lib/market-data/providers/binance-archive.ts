/**
 * Binance public data archive — the list of every USDT-margined futures
 * symbol that has ever traded, delisted ones included.
 *
 * Why this exists: `exchangeInfo` (and therefore ccxt's `loadMarkets`) returns
 * only what is listed *today*. A universe built from it and then backfilled
 * contains nothing that was delisted, which makes every historical
 * cross-sectional backtest a study of the instruments that survived. In crypto
 * that is not a minor correction — hundreds of perps have been delisted since
 * 2020, and they are not a random sample: they are disproportionately the ones
 * that collapsed. A beta sort that never sees them is shorting a universe with
 * the worst outcomes quietly removed.
 *
 * The archive's object listing at data.binance.vision has a directory per
 * symbol, so listing those prefixes gives the historical symbol set. The
 * klines REST endpoint still serves data for delisted symbols once you know
 * the name, so this list is enough to backfill them through the normal path.
 *
 * This is a public S3-style listing; no credentials, nothing about the user is
 * sent. Responses are treated as data: only names matching
 * /^[A-Z0-9]+$/ are accepted, so nothing from the response is ever used as a
 * path or a command.
 */

const LISTING_ENDPOINT = "https://s3-ap-northeast-1.amazonaws.com/data.binance.vision";
const KLINES_PREFIX = "data/futures/um/daily/klines/";

/** Quote currencies Binance has settled USD-M futures in. */
const KNOWN_QUOTES = ["USDT", "USDC", "BUSD", "FDUSD", "USD1"] as const;

export interface ArchiveSymbol {
  /** Raw Binance symbol, e.g. 'FTTUSDT'. */
  raw: string;
  /** CCXT unified form, e.g. 'FTT/USDT:USDT'. */
  unified: string;
  base: string;
  quote: string;
}

/**
 * List every futures symbol directory in the archive.
 *
 * Pages through the listing with the v1 `marker` parameter until
 * `IsTruncated` is false. Symbols with an underscore (dated delivery futures
 * like BTCUSDT_250328) are skipped: they are not perpetuals.
 */
export async function listBinanceFuturesSymbols(
  options: { maxPages?: number; fetchImpl?: typeof fetch } = {},
): Promise<ArchiveSymbol[]> {
  const maxPages = options.maxPages ?? 50;
  const doFetch = options.fetchImpl ?? fetch;

  const out: ArchiveSymbol[] = [];
  const seen = new Set<string>();
  let marker: string | null = null;

  for (let page = 0; page < maxPages; page++) {
    const url = new URL(LISTING_ENDPOINT);
    url.searchParams.set("delimiter", "/");
    url.searchParams.set("prefix", KLINES_PREFIX);
    if (marker) url.searchParams.set("marker", marker);

    const res = await doFetch(url.toString());
    if (!res.ok) {
      throw new Error(
        `Binance archive listing failed: HTTP ${res.status} ${res.statusText}`,
      );
    }
    const xml = await res.text();

    const prefixes = [...xml.matchAll(/<Prefix>([^<]*)<\/Prefix>/g)]
      .map((m) => m[1])
      .filter((p) => p.startsWith(KLINES_PREFIX) && p.length > KLINES_PREFIX.length);

    let lastName: string | null = null;
    for (const prefix of prefixes) {
      const name = prefix.slice(KLINES_PREFIX.length).replace(/\/$/, "");
      lastName = prefix;
      if (!/^[A-Z0-9]+$/.test(name)) continue; // dated futures, odd entries
      if (seen.has(name)) continue;

      const parsed = toUnified(name);
      if (!parsed) continue;

      seen.add(name);
      out.push(parsed);
    }

    const truncated = /<IsTruncated>true<\/IsTruncated>/.test(xml);
    if (!truncated) break;

    const nextMarker = xml.match(/<NextMarker>([^<]*)<\/NextMarker>/)?.[1] ?? lastName;
    if (!nextMarker || nextMarker === marker) break;
    marker = nextMarker;
  }

  return out.sort((a, b) => a.raw.localeCompare(b.raw));
}

/** 'FTTUSDT' → { base: 'FTT', quote: 'USDT', unified: 'FTT/USDT:USDT' }. */
export function toUnified(raw: string): ArchiveSymbol | null {
  for (const quote of KNOWN_QUOTES) {
    if (!raw.endsWith(quote) || raw.length <= quote.length) continue;
    const base = raw.slice(0, raw.length - quote.length);
    if (base.length === 0) continue;
    return { raw, unified: `${base}/${quote}:${quote}`, base, quote };
  }
  return null;
}

/** 'FTT/USDT:USDT' → 'FTTUSDT'. */
export function toRawSymbol(unified: string): string {
  const [pair] = unified.split(":");
  return pair.replace("/", "");
}
