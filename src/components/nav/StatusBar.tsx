"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useUITranslation } from "@/lib/i18n/I18nProvider";
import type { FeedStatus } from "@/lib/market-data/live/types";

const POLL_MS = 15_000;

/** Bottom status bar shared by every page: API reachability and exchange feeds. */
export function StatusBar({ note }: { note?: string }) {
  const tr = useUITranslation();
  const [online, setOnline] = useState<boolean | null>(null);
  const [feeds, setFeeds] = useState<FeedStatus[]>([]);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const res = await fetch("/api/market-data/live?only=feeds", { cache: "no-store" });
        const body = await res.json().catch(() => ({}));
        if (stopped) return;
        setOnline(res.ok);
        setFeeds(Array.isArray(body.feeds) ? body.feeds : []);
      } catch {
        if (!stopped) setOnline(false);
      } finally {
        if (!stopped) timer = setTimeout(tick, POLL_MS);
      }
    };
    void tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, []);

  const feed = (exchange: "binance" | "hyperliquid") => feeds.find((f) => f.exchange === exchange);
  const dot = (ok: boolean | undefined) => (
    <span aria-hidden="true" style={{ color: ok ? "var(--green)" : ok === false ? "var(--red)" : "var(--text-4)" }}>●</span>
  );
  const onlineOk = online !== false;

  return (
    <footer className="hidden h-[30px] md:flex shrink-0 flex-wrap items-center gap-3.5 bg-surface px-2 text-[12px] text-ink-2">
      <span
        className="inline-flex h-[18px] items-center gap-1 rounded-[5px] border px-1.5 text-[10.5px]"
        style={{
          borderColor: onlineOk ? "var(--green-mark)" : "var(--red-mark)",
          color: onlineOk ? "var(--green)" : "var(--red)",
        }}
      >
        <span className="h-[5px] w-[5px] rounded-full" style={{ background: onlineOk ? "var(--green-mark)" : "var(--red-mark)" }} />
        {onlineOk ? tr("Online") : tr("Offline")}
      </span>
      <span title={feed("binance")?.error ?? undefined}>Binance {dot(feed("binance")?.connected)}</span>
      <span title={feed("hyperliquid")?.error ?? undefined}>Hyperliquid {dot(feed("hyperliquid")?.connected)}</span>
      {note && <span className="text-ink-3">{note}</span>}
      <span className="ml-auto flex gap-4">
        <Link href="/markets?tab=coverage" className="text-ink-1 hover:text-accent-ink">{tr("Data coverage")}</Link>
      </span>
    </footer>
  );
}
