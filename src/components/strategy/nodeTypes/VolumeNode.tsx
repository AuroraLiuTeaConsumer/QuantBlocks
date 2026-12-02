"use client";

import { useUITranslation } from "@/lib/i18n/I18nProvider";
import type { NodeProps } from "@xyflow/react";
import { BaseNode } from "./BaseNode";

export function VolumeNode(props: NodeProps) {
  const tr = useUITranslation();
  return (
    <BaseNode {...props} title={tr("Volume")} outputHandle>
      <span className="node-label">{tr("series")}</span>
    </BaseNode>
  );
}
