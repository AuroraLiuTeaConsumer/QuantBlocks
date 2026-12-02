"use client";

import { useUITranslation } from "@/lib/i18n/I18nProvider";
import type { NodeProps } from "@xyflow/react";
import { useReactFlow } from "@xyflow/react";
import { BaseNode } from "./BaseNode";

export function RsiNode(props: NodeProps) {
  const tr = useUITranslation();
  const { id, data } = props;
  const period = typeof data?.period === "number" ? data.period : 14;
  const { setNodes } = useReactFlow();

  const setPeriod = (value: number) => {
    setNodes((nds) =>
      nds.map((n) =>
        n.id === id ? { ...n, data: { ...n.data, period: value } } : n
      )
    );
  };

  return (
    <BaseNode {...props} title={tr("RSI")} outputHandle>
      <div className="flex items-center gap-1.5">
        <label className="node-label">{tr("period")}</label>
        <input
          type="number"
          min={1}
          max={100}
          value={period}
          onChange={(e) => setPeriod(Number(e.target.value) || 14)}
          className="node-input w-14"
        />
      </div>
    </BaseNode>
  );
}
