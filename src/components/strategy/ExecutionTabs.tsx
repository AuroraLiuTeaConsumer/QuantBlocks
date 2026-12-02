"use client";

import { useUITranslation } from "@/lib/i18n/I18nProvider";
export function ExecutionTabs({
  value,
  onChange,
  busy = false,
}: {
  value: "backtest" | "paper";
  onChange: (tab: "backtest" | "paper") => void;
  busy?: boolean;
}) {
  const tr = useUITranslation();
  return (
    <div
      role="tablist"
      aria-label={tr("Strategy execution")}
      className="flex shrink-0 gap-1 border-b border-line bg-surface px-4"
    >
      {(["backtest", "paper"] as const).map((tab) => (
        <button
          key={tab}
          type="button"
          role="tab"
          aria-selected={value === tab}
          onClick={() => onChange(tab)}
          className={`flex items-center gap-2 border-b-2 px-4 py-3 text-xs font-semibold ${value === tab ? "border-accent text-accent" : "border-transparent text-ink-3 hover:text-ink-1"}`}
        >
          {busy && tab === "paper" && <span className="h-1.5 w-1.5 rounded-full bg-profit" />}
          {tab === "backtest" ? tr("Backtest") : tr("Paper Trading")}
        </button>
      ))}
    </div>
  );
}
