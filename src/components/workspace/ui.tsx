"use client";

import type { ReactNode } from "react";
import { useUITranslation } from "@/lib/i18n/I18nProvider";

/** Hyperliquid-style underline tabs (1px teal underline on the active tab). */
export function TabBar<T extends string>({
  tabs,
  value,
  onChange,
  label,
  stretch = false,
  className = "",
  children,
}: {
  tabs: Array<{ id: T; label: ReactNode; count?: ReactNode }>;
  value: T;
  onChange: (id: T) => void;
  label: string;
  stretch?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div className={`flex h-10 shrink-0 items-stretch border-b border-line-hair ${stretch ? "" : "px-1"} ${className}`}>
      <div role="tablist" aria-label={label} className={`flex items-stretch ${stretch ? "flex-1" : ""}`}>
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={value === t.id}
            onClick={() => onChange(t.id)}
            className={`hl-tab ${stretch ? "flex-1" : "px-3"}`}
          >
            {t.label}
            {t.count != null && <span className="text-ink-3"> {t.count}</span>}
          </button>
        ))}
      </div>
      {children}
    </div>
  );
}

/** Label above value, label dashed-underlined when it has a definition. */
export function StatCell({ label, value, tip, color }: { label: string; value: ReactNode; tip?: string; color?: string }) {
  return (
    <div className="flex shrink-0 flex-col gap-[3px]">
      <span className={`self-start text-[12px] text-ink-3 ${tip ? "hl-tip" : ""}`} title={tip}>
        {label}
      </span>
      <span className="text-[13px]" style={{ color: color ?? "var(--text-1)" }}>
        {value}
      </span>
    </div>
  );
}

/** "Label ........ value" row used in run info, paper stats and setup summaries. */
export function KV({ k, v, tip, color, className = "" }: { k: ReactNode; v: ReactNode; tip?: string; color?: string; className?: string }) {
  return (
    <div className={`flex justify-between gap-2.5 py-1 text-[12.5px] ${className}`}>
      <span className={`text-ink-3 ${tip ? "hl-tip" : ""}`} title={tip}>
        {k}
      </span>
      <span className="text-right" style={{ color: color ?? "var(--text-1)" }}>
        {v}
      </span>
    </div>
  );
}

export function Chevron({ up = false, size = 11 }: { up?: boolean; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d={up ? "M4 10l4-4 4 4" : "M4 6l4 4 4-4"} />
    </svg>
  );
}

export function EmptyState({ title, body, action }: { title: string; body?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-1.5 p-6 text-center text-[12.5px] leading-[1.5] text-ink-3">
      <span className="text-ink-1">{title}</span>
      {body}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function StagePill({ stage }: { stage: "Draft" | "Backtested" | "Paper" | "Live" }) {
  const tr = useUITranslation();
  const s = {
    Draft: { bg: "var(--surface-2)", fg: "var(--text-3)" },
    Backtested: { bg: "#eef1f1", fg: "var(--text-2)" },
    Paper: { bg: "var(--sage-bg)", fg: "var(--sage-ink)" },
    Live: { bg: "var(--accent)", fg: "var(--text-1)" },
  }[stage];
  return (
    <span className="inline-flex h-[22px] shrink-0 items-center gap-[5px] rounded-[5px] px-2 text-[12px]" style={{ background: s.bg, color: s.fg }}>
      <span className="h-[5px] w-[5px] rounded-full" style={{ background: s.fg }} />
      {tr(stage)}
    </span>
  );
}
