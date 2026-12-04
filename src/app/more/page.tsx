"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { useLang, useUITranslation } from "@/lib/i18n/I18nProvider";
import type { Lang } from "@/lib/i18n/dictionaries";
import type { FeedStatus } from "@/lib/market-data/live/types";

const LANGS: Array<{ id: Lang; label: string }> = [
  { id: "en", label: "English" },
  { id: "fr", label: "Français" },
  { id: "zh", label: "中文" },
];

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col">
      <h2 className="px-4 pb-1 pt-4 text-[12px] font-normal text-ink-3">{title}</h2>
      <div className="flex flex-col bg-surface">{children}</div>
    </section>
  );
}

const ROW = "flex min-h-[50px] items-center justify-between gap-3 border-b border-line-hair px-4 text-[14px] text-ink-1 last:border-0";

/** Phone "More" tab: the settings and secondary pages the desktop keeps in its top and status bars. */
export default function MorePage() {
  const tr = useUITranslation();
  const { lang, setLang } = useLang();
  const [feeds, setFeeds] = useState<FeedStatus[] | null>(null);
  const [online, setOnline] = useState<boolean | null>(null);
  const [live, setLive] = useState<{ enabled: boolean; mainnetAllowed: boolean } | null>(null);

  useEffect(() => {
    fetch("/api/market-data/live?only=feeds", { cache: "no-store" })
      .then(async (r) => {
        setOnline(r.ok);
        const b = await r.json().catch(() => ({}));
        setFeeds(Array.isArray(b.feeds) ? b.feeds : []);
      })
      .catch(() => setOnline(false));
    fetch("/api/live/status")
      .then((r) => (r.ok ? r.json() : null))
      .then(setLive)
      .catch(() => setLive(null));
  }, []);

  const feed = (x: string) => feeds?.find((f) => f.exchange === x)?.connected;
  const dot = (ok: boolean | null | undefined) => (
    <span aria-hidden="true" className="inline-block h-[7px] w-[7px] rounded-full" style={{ background: ok ? "var(--green-mark)" : ok === false ? "var(--red-mark)" : "var(--text-4)" }} />
  );

  return (
    <main className="flex flex-col pb-6">
      <Group title={tr("Data")}>
        <Link href="/markets?tab=coverage" className={ROW}>{tr("Data coverage")}<span className="text-ink-3">›</span></Link>
        <div className={ROW}>
          {tr("Live market feed")}
          <span className="flex items-center gap-3 text-[13px] text-ink-2">
            <span className="flex items-center gap-1.5">{dot(feed("binance"))}Binance</span>
            <span className="flex items-center gap-1.5">{dot(feed("hyperliquid"))}Hyperliquid</span>
          </span>
        </div>
      </Group>
      <Group title={tr("Live trading")}>
        <div className={ROW}>
          {tr("Status")}
          <span className="text-[13px] text-ink-2">
            {live == null ? "—" : live.enabled ? tr(live.mainnetAllowed ? "Enabled · testnet and mainnet" : "Enabled · testnet only") : tr("Off on this server")}
          </span>
        </div>
        <div className="px-4 py-2.5 text-[12px] leading-[1.5] text-ink-3">{tr("Exchange accounts and the operator token are set from a strategy's Live panel.")}</div>
      </Group>
      <Group title={tr("Language")}>
        <div role="radiogroup" aria-label={tr("Language")} className="flex flex-col">
          {LANGS.map((l) => (
            <button key={l.id} type="button" role="radio" aria-checked={lang === l.id} onClick={() => setLang(l.id)} className={ROW}>
              {l.label}
              {lang === l.id && <span aria-hidden="true" className="text-accent-ink">✓</span>}
            </button>
          ))}
        </div>
      </Group>
      <Group title={tr("Strategies")}>
        <Link href="/strategies?view=deleted" className={ROW}>{tr("Recently deleted")}<span className="text-ink-3">›</span></Link>
      </Group>
      <div className="flex items-center gap-2 px-4 pt-5 text-[12px] text-ink-3">
        {dot(online)}
        {online === false ? tr("Offline") : tr("Online")}
      </div>
    </main>
  );
}
