"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useLang, useUITranslation } from "@/lib/i18n/I18nProvider";
import type { EnrichedStrategy } from "@/lib/portfolio/types";
import { fmtPct, fmtNum, fmtInt } from "@/lib/format";
import { Sparkline } from "./Sparkline";
import { stageOf, STAGE_STYLE, scopeOf, marketsOf, returnOf, oosFlagStyle } from "./stage";

function relTime(iso: string, locale: string) {
  const d = (Date.now() - new Date(iso).getTime()) / 86_400_000;
  if (d < 1) return "today";
  if (d < 2) return "yesterday";
  if (d < 7) return `${Math.floor(d)}d ago`;
  return new Date(iso).toLocaleDateString(locale, { month: "short", day: "numeric" });
}

export function StagePillFor({ s }: { s: EnrichedStrategy }) {
  const tr = useUITranslation();
  const stage = stageOf(s);
  const st = STAGE_STYLE[stage];
  return (
    <span className="inline-flex items-center gap-[5px] rounded-[10px] px-2 py-0.5 text-[11.5px]" style={{ background: st.bg, color: st.fg }}>
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: st.fg }} />
      {tr(stage)}
    </span>
  );
}

/**
 * Strategy table shared by the portfolio home and the strategies list. Every
 * row shows the in-sample → out-of-sample Sharpe with the overfit flag, so a
 * flattering blended number is never the only thing on screen.
 */
export function StrategyTable({
  rows,
  compact = false,
  action,
}: {
  rows: EnrichedStrategy[];
  compact?: boolean;
  action?: (s: EnrichedStrategy) => ReactNode;
}) {
  const { lang } = useLang();
  const tr = useUITranslation();
  const head = compact
    ? ["Strategy", "Stage", "Markets · TF", "Return", "Sharpe IS → OOS", "Max DD", "Trades", "Trend"]
    : ["Strategy", "Scope", "Stage", "Markets · TF", "Return", "Sharpe IS → OOS", "Max DD", "Win", "Edited", ""];
  const right = new Set(["Return", "Sharpe IS → OOS", "Max DD", "Trades", "Win"]);
  return (
    <>
    {/* Phones: one tappable row per strategy, like a markets list. */}
    <ul className="flex flex-col md:hidden">
      {rows.map((s) => {
        const ret = returnOf(s);
        const flag = s.oos ? oosFlagStyle(s.oos.level) : null;
        return (
          <li key={s.id} className="border-b border-line-hair last:border-0">
            <Link href={`/strategies/${s.id}`} className="flex items-center gap-3 px-4 py-3 text-ink-1">
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="truncate text-[14px]">{s.name}</span>
                <span className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-ink-3">
                  <StagePillFor s={s} />
                  <span className="truncate">{marketsOf(s, tr)}</span>
                </span>
              </span>
              <span className="flex shrink-0 flex-col items-end gap-1">
                <span className="text-[14px]" style={{ color: ret == null ? "var(--text-3)" : ret >= 0 ? "var(--green)" : "var(--red)" }}>{fmtPct(ret)}</span>
                {s.oos?.isSharpe != null && s.oos.oosSharpe != null ? (
                  <span className="rounded px-1.5 py-px text-[11px]" style={flag && s.oos.level !== "ok" ? { background: flag.bg, color: flag.fg } : { color: "var(--text-3)" }}>
                    {fmtNum(s.oos.isSharpe)} → {fmtNum(s.oos.oosSharpe)}
                  </span>
                ) : (
                  <span className="text-[11px] text-ink-3">{s.sharpe != null ? `Sharpe ${fmtNum(s.sharpe)}` : tr("No run")}</span>
                )}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
    <div className="hidden overflow-x-auto md:block">
      <table className="w-full min-w-[980px] border-collapse text-[12.5px]">
        <thead>
          <tr className="text-left text-[12px] text-ink-3">
            {head.map((h, i) => (
              <th key={i} className={`border-b border-line-hair py-[9px] font-normal ${i === 0 ? "pl-4 pr-3" : "px-3"} ${right.has(h) ? "text-right" : ""}`}>
                {h === "Sharpe IS → OOS" ? <span className="hl-tip" title={tr("Latest backtest Sharpe, in-sample vs held-out out-of-sample")}>{tr(h)}</span> : tr(h)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => {
            const ret = returnOf(s);
            const flag = s.oos ? oosFlagStyle(s.oos.level) : null;
            const sharpe =
              s.oos?.isSharpe != null && s.oos.oosSharpe != null
                ? `${fmtNum(s.oos.isSharpe)} → ${fmtNum(s.oos.oosSharpe)}`
                : s.sharpe != null
                  ? fmtNum(s.sharpe)
                  : "—";
            return (
              <tr key={s.id} className="hl-row border-b border-line-hair last:border-0">
                <td className="py-2.5 pl-4 pr-3">
                  <Link href={`/strategies/${s.id}`} className="text-ink-1 hover:text-accent-ink">{s.name}</Link>
                  {compact && <div className="text-[11.5px] text-ink-3">{tr(scopeOf(s))}</div>}
                </td>
                {!compact && <td className="whitespace-nowrap px-3 py-2.5 text-ink-2">{tr(scopeOf(s))}</td>}
                <td className="px-3 py-2.5"><StagePillFor s={s} /></td>
                <td className="whitespace-nowrap px-3 py-2.5 text-ink-2">{marketsOf(s, tr)}</td>
                <td className="px-3 py-2.5 text-right" style={{ color: ret == null ? undefined : ret >= 0 ? "var(--green)" : "var(--red)" }}>{fmtPct(ret)}</td>
                <td className="whitespace-nowrap px-3 py-2.5 text-right">
                  {sharpe}
                  {flag && s.oos && s.oos.level !== "ok" && (
                    <span className="ml-1.5 rounded px-1.5 py-px text-[11.5px]" style={{ background: flag.bg, color: flag.fg }}>{tr(s.oos.stat)}</span>
                  )}
                </td>
                <td className="px-3 py-2.5 text-right" style={{ color: s.status === "draft" ? "var(--text-3)" : "var(--red)" }}>{s.status === "draft" ? "—" : fmtPct(-Math.abs(s.maxDd))}</td>
                {compact ? (
                  <>
                    <td className="px-3 py-2.5 text-right">{fmtInt(s.trades)}</td>
                    <td className="px-3 py-2.5"><Sparkline data={s.spark} positive={(ret ?? 0) >= 0} width={90} height={22} /></td>
                  </>
                ) : (
                  <>
                    <td className="px-3 py-2.5 text-right">{s.status === "draft" ? "—" : `${s.winRate}%`}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-ink-2">{tr(relTime(s.updatedAt, lang))}</td>
                    <td className="whitespace-nowrap py-2.5 pl-3 pr-4 text-right">{action?.(s)}</td>
                  </>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
    </>
  );
}
