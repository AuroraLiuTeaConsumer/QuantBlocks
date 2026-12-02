"use client";

import { useUITranslation } from "@/lib/i18n/I18nProvider";
import type { NodeProps } from "@xyflow/react";
import { BaseNode } from "./BaseNode";

export function ClosePositionNode(props: NodeProps) {
  const tr = useUITranslation();
  return (
    <BaseNode
      {...props}
      title={tr("Close Position")}
      inputHandles={[{ id: "trigger" }]}
      outputHandle={false}
    >
      <span className="node-label">{tr("close all")}</span>
    </BaseNode>
  );
}
