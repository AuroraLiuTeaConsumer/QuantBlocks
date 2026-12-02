"use client";

import { useUITranslation } from "@/lib/i18n/I18nProvider";
import type { NodeProps } from "@xyflow/react";
import { BaseNode } from "./BaseNode";

export function NotNode(props: NodeProps) {
  const tr = useUITranslation();
  return (
    <BaseNode
      {...props}
      title={tr("NOT")}
      inputHandles={[{ id: "in" }]}
      outputHandle
    >
      <span className="node-label">{tr("¬ bool")}</span>
    </BaseNode>
  );
}
