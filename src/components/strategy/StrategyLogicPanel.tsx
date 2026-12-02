"use client";

import { useUITranslation } from "@/lib/i18n/I18nProvider";
import { useState } from "react";
import { StrategyGraphSchema } from "@/lib/strategy/graphTypes";

type Props = {
  graph: { nodes: unknown[]; edges: unknown[] };
  onEdit: () => void;
};

// ── GraphPreview ──────────────────────────────────────────────────────────────

const NODE_W = 152;
const NODE_H = 52;

const CATEGORY_BY_TYPE: Record<
  string,
  "data" | "indicator" | "logic" | "action-open" | "action-close"
> = {
  price: "data", volume: "data",
  rsi: "indicator", constant: "indicator", indicator: "indicator",
  compare: "logic", cross: "logic", and: "logic", or: "logic", not: "logic",
  open_position: "action-open", set_risk: "action-open",
  close_position: "action-close",
};

const COLOR = {
  data:           { bg: "var(--accent-bg)",  border: "var(--accent)"   },
  indicator:      { bg: "var(--purple-bg)",  border: "var(--purple)"   },
  logic:          { bg: "var(--surface-2)",  border: "var(--border-2)" },
  "action-open":  { bg: "var(--green-bg)",   border: "var(--green)"    },
  "action-close": { bg: "var(--red-bg)",     border: "var(--red)"      },
} as const;

const LABEL: Record<string, string> = {
  price: "Price", volume: "Volume", rsi: "RSI", constant: "Constant",
  indicator: "Indicator", compare: "Compare", cross: "Crossover",
  and: "AND", or: "OR", not: "NOT",
  open_position: "Open Position", close_position: "Close Position", set_risk: "Set Risk",
};

type PreviewNode = {
  id: string;
  type?: string;
  position?: { x?: number; y?: number };
  data?: Record<string, unknown>;
};

type PreviewEdge = {
  id?: string;
  source?: string;
  target?: string;
};

/**
 * Lightweight SVG miniature of the strategy graph. Read-only, no React Flow.
 * Nodes without a valid `position` field are silently skipped.
 */
function GraphPreview({ graph }: { graph: { nodes: unknown[]; edges: unknown[] } }) {
  const tr = useUITranslation();
  if (graph.nodes.length === 0) {
    return (
      <div className="flex items-center justify-center h-full">
        <span className="text-ink-3 text-[11px]">
          {tr("No nodes yet — open the editor to build your strategy.")}
        </span>
      </div>
    );
  }

  const validNodes = graph.nodes.filter((n): n is PreviewNode => {
    const node = n as PreviewNode;
    return node?.position?.x != null && node.position.y != null;
  });

  if (validNodes.length === 0) {
    return (
      <div className="flex items-center justify-center h-full">
        <span className="text-ink-3 text-[11px]">
          {tr("No nodes yet — open the editor to build your strategy.")}
        </span>
      </div>
    );
  }

  const minX = Math.min(...validNodes.map((n) => n.position!.x as number));
  const minY = Math.min(...validNodes.map((n) => n.position!.y as number));
  const maxX = Math.max(...validNodes.map((n) => n.position!.x as number)) + NODE_W;
  const maxY = Math.max(...validNodes.map((n) => n.position!.y as number)) + NODE_H;

  const viewBox = `${minX - 16} ${minY - 16} ${Math.max(1, maxX - minX + 32)} ${Math.max(1, maxY - minY + 32)}`;

  const nodeMap = new Map<string, PreviewNode>(validNodes.map((n) => [n.id, n]));

  return (
    <svg
      width="100%"
      height="100%"
      viewBox={viewBox}
      preserveAspectRatio="xMidYMid meet"
      style={{ display: "block", pointerEvents: "none" }}
    >
      {/* Edges first so nodes render on top */}
      {graph.edges.map((edge, i: number) => {
        const e = edge as PreviewEdge;
        if (!e.source || !e.target) return null;
        const src = nodeMap.get(e.source);
        const tgt = nodeMap.get(e.target);
        if (!src || !tgt) return null;
        const sx = src.position!.x! + NODE_W;
        const sy = src.position!.y! + NODE_H / 2;
        const tx = tgt.position!.x!;
        const ty = tgt.position!.y! + NODE_H / 2;
        const dx = Math.max(20, (tx - sx) * 0.5);
        return (
          <path
            key={e.id ?? i}
            d={`M ${sx},${sy} C ${sx + dx},${sy} ${tx - dx},${ty} ${tx},${ty}`}
            stroke="var(--border-2)"
            strokeWidth={1.5}
            fill="none"
            strokeLinecap="round"
          />
        );
      })}

      {/* Nodes */}
      {validNodes.map((n) => {
        const type = n.type ?? "unknown";
        const cat = CATEGORY_BY_TYPE[type] ?? "logic";
        const color = COLOR[cat];
        const label = LABEL[type] ?? type;
        const hint =
          type === "constant"
            ? n.data?.value
            : type === "rsi"
            ? `RSI ${n.data?.period}`
            : type === "open_position"
            ? n.data?.side
            : null;
        const hintText =
          typeof hint === "string" || typeof hint === "number"
            ? String(hint)
            : null;
        return (
          <g key={n.id} transform={`translate(${n.position!.x},${n.position!.y})`}>
            <rect
              width={NODE_W}
              height={NODE_H}
              rx={9}
              fill={color.bg}
              stroke={color.border}
              strokeWidth={1.5}
            />
            <circle cx={12} cy={16} r={3} fill={color.border} />
            <text
              x={22}
              y={20}
              fontSize={13}
              fontWeight={600}
              fill={color.border}
              fontFamily="inherit"
            >
              {tr(label)}
            </text>
            {hintText != null && (
              <text
                x={12}
                y={38}
                fontSize={11}
                fill="var(--text-2)"
                fontFamily="inherit"
              >
                {tr(hintText)}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

// ── Main component ─────────────────────────────────────────────────────────────

/**
 * Collapsible right-rail panel showing strategy node/edge count and validity.
 * Click "Edit graph" to open the full GraphEditorOverlay.
 */
export function StrategyLogicPanel({ graph, onEdit }: Props) {
  const tr = useUITranslation();
  const [open, setOpen] = useState(false);

  const valid = StrategyGraphSchema.safeParse(graph).success;
  const nodeCount = graph.nodes.length;
  const edgeCount = graph.edges.length;

  return (
    <div className="shrink-0 border-t border-line">
      {/* Header row */}
      <div className="flex items-center gap-2 px-4 py-2.5 h-11">
        <span className="text-ink-2 text-[14px]">◈</span>
        <span className="text-[12.5px] font-semibold text-ink-1">
          {tr("Strategy Logic")}
        </span>
        <span className="text-[11px] text-ink-3">
          {nodeCount} {tr("nodes ·")} {edgeCount} {tr("links")}
        </span>

        {/* Validity pill */}
        {valid ? (
          <span className="ml-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-profit-bg text-profit">
            {tr("✓ Valid")}
          </span>
        ) : (
          <span className="ml-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-loss-bg text-loss">
            {tr("Invalid")}
          </span>
        )}

        <div className="flex-1" />

        {/* Edit graph button */}
        <button
          type="button"
          onClick={onEdit}
          className="px-2.5 py-1 rounded-md text-[11px] font-semibold border border-line text-ink-2 hover:bg-accent hover:text-white hover:border-accent transition-all"
        >
          {tr("Edit graph")}
        </button>

        {/* Collapse chevron */}
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="text-ink-3 hover:text-ink-1 transition-colors"
          aria-label={open ? tr("Collapse") : tr("Expand")}
        >
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
            <path
              d={open ? "M3 9l4-4 4 4" : "M3 5l4 4 4-4"}
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </button>
      </div>

      {/* Read-only SVG preview */}
      {open && (
        <div className="relative h-[188px] overflow-hidden border-t border-line mx-3 mb-3 rounded-lg bg-surface-alt">
          <GraphPreview graph={graph} />
          <div className="absolute bottom-2 left-2.5 text-[10px] text-ink-3 bg-surface/80 px-1.5 py-0.5 rounded">
            {tr("Read-only preview")}
          </div>
        </div>
      )}
    </div>
  );
}
