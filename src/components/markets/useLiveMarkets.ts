"use client";
import { useEffect, useMemo, useState } from "react";
import { QUOTE_STALE_MS, type LiveRow, type LiveSnapshot } from "@/lib/market-data/live/types";

/** Prices refresh this often, without sparklines or collector series status. */
const QUOTES_MS = 5_000;
/** Sparklines and series status change at most once a minute on the server. */
const FULL_MS = 60_000;

type QuotesSnapshot = Omit<LiveSnapshot, "series" | "rows"> & { rows: Omit<LiveRow, "spark">[] };

export function useLiveMarkets() {
  const [full, setFull] = useState<LiveSnapshot | null>(null);
  const [quotes, setQuotes] = useState<QuotesSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    let stopped = false;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const controllers = new Set<AbortController>();
    const poll = (url: string, every: number, apply: (body: never) => void) => {
      const tick = async () => {
        const controller = new AbortController();
        controllers.add(controller);
        const timeout = setTimeout(() => controller.abort(), 10000);
        try {
          const res = await fetch(url, { signal: controller.signal, cache: "no-store" });
          const body = await res.json();
          if (!res.ok) throw new Error(body.error ?? "Market data unavailable");
          if (!stopped) {
            apply(body as never);
            setError(null);
          }
        } catch (e) {
          if (!stopped) setError(e instanceof Error ? e.message : "Market data unavailable");
        } finally {
          clearTimeout(timeout);
          controllers.delete(controller);
          if (!stopped) {
            setNow(Date.now());
            timers.push(setTimeout(tick, every));
          }
        }
      };
      void tick();
    };
    poll("/api/market-data/live", FULL_MS, (body: LiveSnapshot) => setFull(body));
    // The first full snapshot already carries quotes; start the fast poll one interval later.
    timers.push(setTimeout(() => poll("/api/market-data/live?only=quotes", QUOTES_MS, (body: QuotesSnapshot) => setQuotes(body)), QUOTES_MS));
    return () => {
      stopped = true;
      timers.forEach(clearTimeout);
      controllers.forEach((c) => c.abort());
    };
  }, []);

  // Newest prices, with the sparkline from the last full snapshot.
  const data = useMemo<LiveSnapshot | null>(() => {
    if (!full) return null;
    if (!quotes || quotes.now < full.now) return full;
    const sparks = new Map(full.rows.map((r) => [`${r.exchange}:${r.symbol}`, r.spark]));
    return {
      ...full,
      now: quotes.now,
      feeds: quotes.feeds,
      marketCount: quotes.marketCount,
      rows: quotes.rows.map((r) => ({ ...r, spark: sparks.get(`${r.exchange}:${r.symbol}`) ?? [] })),
    };
  }, [full, quotes]);

  return {
    data,
    error,
    loading: !data && !error,
    rows: (data?.rows ?? []).map((r) => ({
      ...r,
      stale: !!error || now - r.observedAt > QUOTE_STALE_MS,
    })),
    now,
  };
}
export function price(n: number) {
  return n.toLocaleString("en-US", { maximumFractionDigits: n >= 1 ? 2 : 6 });
}
export function signed(n: number | null) {
  return n === null ? "—" : `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
}
export function volume(n: number | null, locale = "en-US") {
  return n === null
    ? "—"
    : new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 2 }).format(n);
}
