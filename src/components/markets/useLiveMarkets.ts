"use client";
import { useEffect, useState } from "react";
import { QUOTE_STALE_MS, type LiveSnapshot } from "@/lib/market-data/live/types";
export function useLiveMarkets() {
  const [data, setData] = useState<LiveSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let controller: AbortController;
    const tick = async () => {
      controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);
      try {
        const res = await fetch("/api/market-data/live", {
          signal: controller.signal,
          cache: "no-store",
        });
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? "Market data unavailable");
        if (!stopped) {
          setData(body);
          setError(null);
        }
      } catch (e) {
        if (!stopped) setError(e instanceof Error ? e.message : "Market data unavailable");
      } finally {
        clearTimeout(timeout);
        if (!stopped) {
          setNow(Date.now());
          timer = setTimeout(tick, 5000);
        }
      }
    };
    void tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
      controller?.abort();
    };
  }, []);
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
