"use client";

import { useUITranslation } from "@/lib/i18n/I18nProvider";
import type { NodeProps } from "@xyflow/react";
import { useEffect } from "react";
import { useReactFlow, useUpdateNodeInternals } from "@xyflow/react";
import { BaseNode } from "./BaseNode";

const SIDES = ["long", "short"] as const;

export function OpenPositionNode(props: NodeProps) {
  const tr = useUITranslation();
  const { id, data } = props;
  const side = (SIDES as readonly string[]).includes(data?.side as string)
    ? (data.side as string)
    : "long";
  const qty = typeof data?.qty === "number" ? data.qty : "";
  const plan = data.stagedExit as { riskCash?:number; riskPct?:number; firstFraction:number; moveToBreakeven:boolean } | undefined;
  const riskKey = plan?.riskCash != null ? "riskCash" : plan?.riskPct != null ? "riskPct" : null;
  const { setNodes, setEdges } = useReactFlow();

  const update = (updates: Record<string, unknown>) => {
    setNodes((nds) =>
      nds.map((n) =>
        n.id === id
          ? { ...n, data: { ...n.data, ...updates } }
          : n
      )
    );
  };

  const allocation = data.allocationUnit === "percent" || data.allocationUnit === "fraction";
  const updateHandles = useUpdateNodeInternals();
  useEffect(() => { updateHandles(id); }, [id, allocation, !!plan, updateHandles]);
  const ports = plan ? ["trigger", "stop", "first", "final"] : ["trigger"];
  if (allocation) ports.push("allocation");
  const portLabels: Record<string, string> = { trigger: "Trigger", stop: "Stop price", first: "First target", final: "Final target", allocation: "Sizing indicator" };

  return (
    <BaseNode
      {...props}
      title={tr("Open Position")}
      inputHandles={ports.map((port, i) => ({ id: port, title: tr(portLabels[port]), top: (100 * (i + 1) / (ports.length + 1)) + "%" }))}
      outputHandle={false}
    >
      <div className="space-y-1">
        <div className="flex gap-1">
          {SIDES.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => update({ side: s })}
              className={side === s ? "node-chip-active" : "node-chip"}
            >
              {tr(s)}
            </button>
          ))}
        </div>
        {!riskKey && <select aria-label={tr("Position sizing")} className="node-input"
          value={data.qtyType === "stopRisk" ? "stopRisk" : allocation ? data.allocationUnit as string : data.equityFraction != null ? "percentFixed" : data.qtyType === "fixed" ? "fixed" : "fullEquity"}
          onChange={e => {
            const mode = e.target.value;
            const connected = mode === "fraction" || mode === "percent";
            if (!connected) setEdges(edges => edges.filter(edge => !(edge.target === id && edge.targetHandle === "allocation")));
            update({ qtyType: mode === "fixed" || mode === "stopRisk" ? mode : "fullEquity", riskBudgetPct: mode === "stopRisk" ? 1 : undefined, qty: mode === "fixed" ? (qty || 0.01) : undefined,
              allocationUnit: connected ? mode : undefined, equityFraction: mode === "percentFixed" ? 0.5 : undefined });
          }}>
          <option value="stopRisk">{tr("Size by stop distance")}</option>
          <option value="fullEquity">{tr("Full equity")}</option>
          <option value="fixed">{tr("Fixed quantity")}</option>
          <option value="percentFixed">{tr("Equity percentage")}</option>
          <option value="percent">{tr("Indicator (0–100)")}</option>
          <option value="fraction">{tr("Indicator (0–1)")}</option>
        </select>}
        {data.qtyType === "stopRisk" && <label className="node-label">{tr("Equity risk (%)")}
          <input type="number" min="0" max="100" step="any" value={Number(data.riskBudgetPct)}
            onChange={e => update({riskBudgetPct:Number(e.target.value)})} className="node-input w-20" /></label>}
        {data.equityFraction != null && <input type="number" aria-label={tr("Equity percentage")} min="0" max="100" step="any"
          value={Number(data.equityFraction) * 100} onChange={e => update({ equityFraction: Number(e.target.value) / 100 })} className="node-input w-20" />}
        {(riskKey || data.qtyType === "fixed") && <div className="flex items-center gap-1.5">
          <label className="node-label">{tr(riskKey === "riskCash" ? "Risk amount" : riskKey === "riskPct" ? "Equity risk (%)" : "qty")}</label>
          <input
            type="number"
            step="any"
            placeholder={tr("Full equity")}
            aria-label={tr(riskKey ? "Risk amount" : "Fixed quantity (blank for full equity)")}
            min={0}
            value={riskKey && plan ? plan[riskKey] : qty}
            onChange={(e) => update(riskKey ? { stagedExit: { ...plan, [riskKey]: Number(e.target.value) } } : e.target.value === "" ? { qtyType: "fullEquity", qty: undefined } : { qtyType: "fixed", qty: Number(e.target.value) })}
            className="node-input w-20"
          />
        </div>}
      </div>
    </BaseNode>
  );
}
