"use client";

import { useUITranslation, useLang } from "@/lib/i18n/I18nProvider";
import { useState, useEffect, useCallback, useTransition } from "react";
import { useRouter } from "next/navigation";

const INTERVAL_MS = 30_000;

export function MarketDataRefresher() {
  const { lang } = useLang();
  const tr = useUITranslation();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [lastRefreshed, setLastRefreshed] = useState<Date | null>(null);

  const refresh = useCallback(() => {
    startTransition(() => {
      router.refresh();
    });
    setLastRefreshed(new Date());
  }, [router]);

  // Set initial timestamp and start auto-refresh interval
  useEffect(() => {
    setLastRefreshed(new Date());
    const id = setInterval(refresh, INTERVAL_MS);
    return () => clearInterval(id);
  }, [refresh]);

  return (
    <div className="flex items-center gap-3 text-[12px] text-ink-3">
      {lastRefreshed && (
        <span>
          {tr("Updated")}{" "}
          {lastRefreshed.toLocaleTimeString(lang, {
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
          })}
        </span>
      )}
      <button
        type="button"
        onClick={refresh}
        disabled={isPending}
        className="hl-btn-outline flex h-7 items-center gap-1.5 px-2.5 text-[12px] disabled:opacity-50"
      >
        <svg
          width="12"
          height="12"
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={isPending ? "animate-spin" : ""}
        >
          <path d="M10.5 6A4.5 4.5 0 1 1 6 1.5" />
          <path d="M6 1.5 8 3.5M6 1.5 8-.5" />
        </svg>
        {isPending ? tr("Refreshing…") : tr("Refresh")}
      </button>
    </div>
  );
}
