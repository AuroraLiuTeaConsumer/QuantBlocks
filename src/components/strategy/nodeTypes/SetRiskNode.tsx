"use client";

import { useUITranslation } from "@/lib/i18n/I18nProvider";
import type { NodeProps } from "@xyflow/react";
import { useReactFlow } from "@xyflow/react";
import { BaseNode } from "./BaseNode";

export function SetRiskNode(props: NodeProps) {
  const tr = useUITranslation();
  const { id, data } = props;
  const slPct = typeof data?.slPct === "number" ? data.slPct : undefined;
  const tpPct = typeof data?.tpPct === "number" ? data.tpPct : undefined;
  const { setNodes } = useReactFlow();

  const update = (updates: Record<string, unknown>) => {
    setNodes((nds) =>
      nds.map((n) =>
        n.id === id ? { ...n, data: { ...n.data, ...updates } } : n
      )
    );
  };

  return (
    <BaseNode
      {...props}
      title={tr("Set Risk")}
      inputHandles={[{ id: "trigger" }]}
      outputHandle={false}
    >
      <div className="space-y-1">
        {data?.accountPolicy===true && <p className="text-xs">{tr("Account risk controls")}</p>}
        <div className="flex items-center gap-1.5">
          <label className="node-label w-7">{tr("SL%")}</label>
          <input
            type="number"
            step="0.1"
            min={0}
            placeholder="—"
            value={slPct ?? ""}
            onChange={(e) =>
              update({
                slPct:
                  e.target.value === "" ? undefined : Number(e.target.value),
              })
            }
            className="node-input w-14"
          />
        </div>
        <div className="flex items-center gap-1.5">
          <label className="node-label w-7">{tr("TP%")}</label>
          <input
            type="number"
            step="0.1"
            min={0}
            placeholder="—"
            value={tpPct ?? ""}
            onChange={(e) =>
              update({
                tpPct:
                  e.target.value === "" ? undefined : Number(e.target.value),
              })
            }
            className="node-input w-14"
          />
        </div>
      </div>
    </BaseNode>
  );
}
