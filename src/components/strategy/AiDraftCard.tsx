"use client";

import { useUITranslation } from "@/lib/i18n/I18nProvider";
import { useState } from "react";
import type { StrategyDraft, MissingRequirement } from "@/types/ai-builder";

type AiDraftCardProps = {
  draft: StrategyDraft;
};

export function AiDraftCard({ draft }: AiDraftCardProps) {
  const tr = useUITranslation();
  const [expanded, setExpanded] = useState(true);

  const hasAnyData =
    draft.symbol ||
    draft.timeframe ||
    draft.direction ||
    draft.entryConditions.length > 0 ||
    draft.exitConditions.length > 0 ||
    draft.riskRules;

  if (!hasAnyData) return null;

  const requiredMissing = draft.missingFields.filter((f) => f.priority === "required");

  return (
    <div className="mx-3 mb-2 mt-1 overflow-hidden rounded-lg border border-line bg-surface-alt text-xs">
      {/* Card header */}
      <button
        type="button"
        onClick={() => setExpanded((e) => !e)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-surface"
      >
        <span className="flex-1 font-semibold text-ink-1">{tr("Strategy Draft")}</span>

        {requiredMissing.length > 0 ? (
          <span className="rounded-full bg-warn-bg px-2 py-0.5 text-[10px] font-semibold text-warn">
            {requiredMissing.length} {tr("missing")}
          </span>
        ) : (
          <span className="rounded-full bg-[var(--green-bg,#dcfce7)] px-2 py-0.5 text-[10px] font-semibold text-[var(--green,#16a34a)]">
            {tr("Complete")}
          </span>
        )}

        <svg
          width="11"
          height="11"
          viewBox="0 0 11 11"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="shrink-0 text-ink-3 transition-transform"
          style={{ transform: expanded ? "none" : "rotate(-90deg)" }}
        >
          <path d="M2 4l3.5 3.5L9 4" />
        </svg>
      </button>

      {expanded && (
        <div className="border-t border-line px-3 pb-3 pt-2 space-y-2.5">
          {/* Market */}
          <Section label={tr("Market")}>
            <Row
              label={tr("Symbol")}
              value={draft.symbol}
              missing={!draft.symbol}
            />
            <Row
              label={tr("Timeframe")}
              value={draft.timeframe}
              missing={!draft.timeframe}
            />
            <Row
              label={tr("Direction")}
              value={draft.direction && tr(draft.direction)}
              missing={!draft.direction}
            />
          </Section>

          {/* Entry */}
          {(draft.entryConditions.length > 0 || draft.confirmationConditions.length > 0) && (
            <Section label={tr("Entry")}>
              {draft.entryConditions.map((c, i) => (
                <ConditionRow key={c.description || `entry-${i}`} label={tr("Entry")} text={c.description} />
              ))}
              {draft.confirmationConditions.map((c, i) => (
                <ConditionRow key={c.description || `confirm-${i}`} label={tr("Confirm")} text={c.description} />
              ))}
            </Section>
          )}

          {/* Exit */}
          {(draft.exitConditions.length > 0 || draft.riskRules) && (
            <Section label={tr("Exit")}>
              {draft.exitConditions.map((c, i) => (
                <ConditionRow key={c.description || `exit-${i}`} label={tr("Exit")} text={c.description} />
              ))}
              {draft.riskRules?.stopLoss && (
                <ConditionRow label={tr("Stop")} text={formatStopLoss(draft.riskRules.stopLoss, tr)} />
              )}
              {draft.riskRules?.takeProfit && (
                <ConditionRow label={tr("Target")} text={formatTakeProfit(draft.riskRules.takeProfit, tr)} />
              )}
              {draft.riskRules?.positionSizePct != null && (
                <ConditionRow label={tr("Size")} text={tr("{value}% of equity", { value: draft.riskRules.positionSizePct })} />
              )}
            </Section>
          )}

          {/* Filters */}
          {draft.filters.length > 0 && (
            <Section label={tr("Filters")}>
              {draft.filters.map((f, i) => (
                <ConditionRow key={f.description || `filter-${i}`} label={f.type} text={f.description} />
              ))}
            </Section>
          )}

          {/* Assumptions */}
          {draft.assumptions.length > 0 && (
            <Section label={tr("Assumptions")}>
              {draft.assumptions.map((a) => (
                <div key={a} className="text-[11px] text-ink-2">
                  <span className="text-ink-3">•</span> {a}
                </div>
              ))}
            </Section>
          )}

          {/* Warnings */}
          {draft.warnings.length > 0 && (
            <Section label={tr("Warnings")}>
              {draft.warnings.map((w) => (
                <div key={w} className="text-[11px] text-warn">
                  <span>⚠</span> {w}
                </div>
              ))}
            </Section>
          )}

          {/* Missing required fields */}
          {requiredMissing.length > 0 && (
            <Section label={tr("Still needed")}>
              {requiredMissing.map((f) => (
                <MissingRow key={f.field} field={f} />
              ))}
            </Section>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

function Section({ label, children }: { label: string; children: React.ReactNode }) {
  const tr = useUITranslation();
  return (
    <div>
      <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-ink-3">
        {tr(label)}
      </div>
      <div className="space-y-0.5">{children}</div>
    </div>
  );
}

function Row({
  label,
  value,
  missing,
}: {
  label: string;
  value: string | undefined;
  missing?: boolean;
}) {
  const tr = useUITranslation();
  return (
    <div className="flex items-baseline gap-1.5">
      <span className="w-16 shrink-0 text-[10px] text-ink-3">{tr(label)}</span>
      <span className={`text-[11px] ${missing ? "text-ink-3 italic" : "font-medium text-ink-1"}`}>
        {value ?? "—"}
      </span>
    </div>
  );
}

function ConditionRow({ label, text }: { label: string; text: string }) {
  const tr = useUITranslation();
  return (
    <div className="flex items-start gap-1.5">
      <span className="mt-px shrink-0 rounded bg-surface px-1 py-px text-[9px] font-semibold uppercase text-ink-3">
        {tr(label)}
      </span>
      <span className="text-[11px] leading-snug text-ink-1">{tr(text)}</span>
    </div>
  );
}

function MissingRow({ field }: { field: MissingRequirement }) {
  return (
    <div className="flex items-start gap-1.5">
      <span className="mt-px h-1.5 w-1.5 shrink-0 rounded-full bg-warn" />
      <span className="text-[11px] leading-snug text-ink-2">{field.question}</span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

function formatStopLoss(sl: NonNullable<StrategyDraft["riskRules"]>["stopLoss"], tr: ReturnType<typeof useUITranslation>): string {
  if (!sl) return "";
  if (sl.type === "pct") return tr("{value}% below entry", { value: sl.value ?? "?" });
  if (sl.type === "candle_low") return "Below signal candle low";
  if (sl.type === "atr") return `${sl.value ?? "?"}× ATR`;
  return "Stop loss";
}

function formatTakeProfit(tp: NonNullable<StrategyDraft["riskRules"]>["takeProfit"], tr: ReturnType<typeof useUITranslation>): string {
  if (!tp) return "";
  if (tp.type === "pct") return tr("{value}% above entry", { value: tp.value ?? "?" });
  if (tp.type === "rr_ratio") return tr("{value}R target", { value: tp.value ?? "?" });
  if (tp.type === "atr") return `${tp.value ?? "?"}× ATR`;
  return "Take profit";
}
