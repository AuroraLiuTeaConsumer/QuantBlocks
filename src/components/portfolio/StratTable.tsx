"use client";

import { useUITranslation, useT } from "@/lib/i18n/I18nProvider";
import { useRouter } from "next/navigation";
import type { EnrichedStrategy } from "@/lib/portfolio/types";
import { Sparkline } from "./Sparkline";
import { fmtUsd, fmtSigned, fmtPct } from "./format";

type Props = {
  kind: "launched" | "testing";
  rows: EnrichedStrategy[];
};

const COL_TEMPLATE =
  "minmax(180px,1.4fr) 96px 118px 120px 76px 62px 82px 100px 24px";

const GRID_STYLE = { gridTemplateColumns: COL_TEMPLATE };

/** Convert an ISO timestamp to a human-readable relative time string. */
function timeAgo(iso: string, tr: ReturnType<typeof useUITranslation>): string {
  const diff = Date.now() - new Date(iso).getTime();
  const m = Math.floor(diff / 60_000);
  if (m < 1) return tr("just now");
  if (m < 60) return tr("{count}m ago", { count: m });
  const h = Math.floor(m / 60);
  if (h < 24) return tr("{count}h ago", { count: h });
  return tr("{count}d ago", { count: Math.floor(h / 24) });
}

function Header({ kind }: { kind: Props["kind"] }) {
  const tr = useUITranslation();
  const t = useT();

  const launchedHeaders = [
    t("col.strategy"),
    "Instrument",
    t("col.allocated"),
    t("col.livePnL"),
    t("col.roi"),
    t("col.win"),
    t("col.maxDD"),
    t("col.trend"),
    "",
  ];
  const testingHeaders = [
    t("col.strategy"),
    "Instrument",
    t("col.source"),
    t("col.estReturn"),
    t("col.sharpe"),
    t("col.win"),
    t("col.maxDD"),
    t("col.trend"),
    "",
  ];
  const headers = kind === "launched" ? launchedHeaders : testingHeaders;

  return (
    <div
      className="grid bg-surface-alt py-2 px-4 text-[10px] font-semibold uppercase tracking-wider text-ink-3"
      style={GRID_STYLE}
    >
      {headers.map((h, i) => (
        <div key={i}>{tr(h)}</div>
      ))}
    </div>
  );
}

function LaunchedRow({
  row,
  onClick,
}: {
  row: EnrichedStrategy;
  onClick: () => void;
}) {
  const tr = useUITranslation();
  const pnlPos = (row.pnlAbs ?? 0) >= 0;
  return (
    <div
      className="grid items-center border-t border-line px-4 py-2.5 hover:bg-surface-alt cursor-pointer transition-colors"
      style={GRID_STYLE}
      onClick={onClick}
    >
      {/* Col 1: Strategy name + subtitle + live dot */}
      <div className="flex items-center gap-2 min-w-0">
        <span className="w-2 h-2 rounded-full bg-[var(--green)] animate-soft-pulse shrink-0" />
        <div className="min-w-0">
          <div className="text-[13px] font-semibold text-ink-1 truncate">
            {row.name}
          </div>
          <div className="text-[11px] text-ink-3">
            {row.nodes} {tr("nodes ·")} {timeAgo(row.updatedAt, tr)}
          </div>
        </div>
      </div>
      {/* Col 2: Instrument */}
      <div className="font-mono text-[11.5px] font-semibold text-ink-1">
        {tr(row.instrument)}
      </div>
      {/* Col 3: Allocated */}
      <div className="font-mono text-[12px] text-ink-2">
        {row.allocated != null ? fmtUsd(row.allocated) : "—"}
      </div>
      {/* Col 4: Live P&L */}
      <div
        className={`font-mono text-[12px] font-semibold ${pnlPos ? "text-profit" : "text-loss"}`}
      >
        {row.pnlAbs != null ? fmtSigned(row.pnlAbs) : "—"}
      </div>
      {/* Col 5: ROI */}
      <div
        className={`font-mono text-[12px] font-semibold ${(row.roi ?? 0) >= 0 ? "text-profit" : "text-loss"}`}
      >
        {row.roi != null ? fmtPct(row.roi) : "—"}
      </div>
      {/* Col 6: Win% */}
      <div className="font-mono text-[12px] text-ink-2">{row.winRate}%</div>
      {/* Col 7: Max DD */}
      <div className="font-mono text-[12px] text-loss">{row.maxDd}%</div>
      {/* Col 8: Sparkline */}
      <div>
        <Sparkline data={row.spark} positive={pnlPos} width={80} height={28} />
      </div>
      {/* Col 9: Chevron */}
      <div className="text-ink-3 text-[15px]">›</div>
    </div>
  );
}

function TestingRow({
  row,
  onClick,
}: {
  row: EnrichedStrategy;
  onClick: () => void;
}) {
  const tr = useUITranslation();
  const estPos = (row.estReturn ?? 0) >= 0;
  const dotColor = row.source === "paper" ? "var(--amber)" : "var(--text-3)";
  return (
    <div
      className="grid items-center border-t border-line px-4 py-2.5 hover:bg-surface-alt cursor-pointer transition-colors"
      style={GRID_STYLE}
      onClick={onClick}
    >
      {/* Col 1: Strategy name + subtitle + status dot */}
      <div className="flex items-center gap-2 min-w-0">
        <span
          className="w-2 h-2 rounded-full shrink-0"
          style={{ background: dotColor }}
        />
        <div className="min-w-0">
          <div className="text-[13px] font-semibold text-ink-1 truncate">
            {row.name}
          </div>
          <div className="text-[11px] text-ink-3">
            {row.nodes} {tr("nodes ·")} {timeAgo(row.updatedAt, tr)}
          </div>
        </div>
      </div>
      {/* Col 2: Instrument */}
      <div className="font-mono text-[11.5px] font-semibold text-ink-1">
        {tr(row.instrument)}
      </div>
      {/* Col 3: Source badge */}
      <div>
        {row.source === "paper" ? (
          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-warn-bg text-warn">
            {tr("paper")}
          </span>
        ) : row.source === "backtest" ? (
          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-surface-alt text-ink-2">
            {tr("backtest")}
          </span>
        ) : (
          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-surface-alt text-ink-3">
            {tr("draft")}
          </span>
        )}
      </div>
      {/* Col 4: Est. Return */}
      <div
        className={`font-mono text-[12px] font-semibold ${estPos ? "text-profit" : "text-loss"}`}
      >
        {row.estReturn != null ? fmtPct(row.estReturn) : "—"}
      </div>
      {/* Col 5: Sharpe */}
      <div className="font-mono text-[12px] text-ink-2">
        {row.sharpe != null ? row.sharpe.toFixed(1) : "—"}
      </div>
      {/* Col 6: Win% */}
      <div className="font-mono text-[12px] text-ink-2">{row.winRate}%</div>
      {/* Col 7: Max DD */}
      <div className="font-mono text-[12px] text-loss">{row.maxDd}%</div>
      {/* Col 8: Sparkline */}
      <div>
        <Sparkline data={row.spark} positive={estPos} width={80} height={28} />
      </div>
      {/* Col 9: Chevron */}
      <div className="text-ink-3 text-[15px]">›</div>
    </div>
  );
}

/** Strategy table — shows either launched (live P&L) or testing (est. return) rows. */
export function StratTable({ kind, rows }: Props) {
  const tr = useUITranslation();
  const router = useRouter();

  if (rows.length === 0) {
    return (
      <div className="py-10 text-center">
        <Header kind={kind} />
        <div className="py-8 text-[12px] text-ink-3">{tr("No strategies yet.")}</div>
      </div>
    );
  }

  return (
    <div>
      <Header kind={kind} />
      {rows.map((row) =>
        kind === "launched" ? (
          <LaunchedRow
            key={row.id}
            row={row}
            onClick={() => router.push("/strategies/" + row.id)}
          />
        ) : (
          <TestingRow
            key={row.id}
            row={row}
            onClick={() => router.push("/strategies/" + row.id)}
          />
        ),
      )}
    </div>
  );
}
