"use client";

import { useUITranslation } from "@/lib/i18n/I18nProvider";
import type { NodeProps } from "@xyflow/react";
import { BaseNode } from "./BaseNode";

export function OrNode(props: NodeProps) {
  const tr = useUITranslation();
  return (
    <BaseNode
      {...props}
      title={tr("OR")}
      inputHandles={[{ id: "a" }, { id: "b" }]}
      outputHandle
    >
      <span className="node-label">{tr("bool | bool")}</span>
    </BaseNode>
  );
}
