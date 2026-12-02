"use client";

import { useUITranslation } from "@/lib/i18n/I18nProvider";
import { useEffect, useRef, useState } from "react";
import { CustomIndicatorsContext } from "./CustomIndicatorsContext";
import type { CustomIndicator } from "@/lib/indicators/custom-schema";
import { NodePalette } from "./NodePalette";
import { StrategyCanvas } from "./StrategyCanvas";
import type { StrategyNode, StrategyEdge } from "@/lib/strategy/graphTypes";

type Props = {
  customIndicators?: CustomIndicator[];
  onCreateIndicator?: () => void;
  strategyId: string;
  initialNodes: StrategyNode[];
  initialEdges: StrategyEdge[];
  saveRequestKey: number | undefined;
  onSaveSuccess: (graph: import("@/lib/strategy/graphTypes").StrategyGraph) => void;
  onSaveError: (message: string) => void;
  onSavingChange: (saving: boolean) => void;
  onClose: () => void;
};

/**
 * Full-screen overlay that houses the NodePalette + StrategyCanvas.
 * Opened from StrategyLogicPanel's "Edit graph" button.
 * Closing with "Done" unmounts the canvas (auto-save debounce completes beforehand).
 */
export function GraphEditorOverlay({
  customIndicators = [], onCreateIndicator,
  strategyId,
  initialNodes,
  initialEdges,
  saveRequestKey,
  onSaveSuccess,
  onSaveError,
  onSavingChange,
  onClose,
}: Props) {
  const flushRef=useRef<(()=>Promise<boolean>)|null>(null);
  const [closing,setClosing]=useState(false);
  const tr = useUITranslation();
  const [library,setLibrary] = useState<CustomIndicator[]>([]);
  useEffect(()=>{fetch("/api/indicators/custom").then(r=>r.json()).then(d=>setLibrary(d.indicators ?? [])).catch(()=>{});},[customIndicators]);
  const definitions = [...new Map([...library,...customIndicators].map(d=>[d.id,d])).values()];
  return (
    <CustomIndicatorsContext.Provider value={definitions}>
    <div className="fixed inset-0 z-[1000] bg-[var(--bg)] flex flex-col animate-fade-in">
      {/* Header */}
      <header className="h-[46px] bg-surface border-b border-line flex items-center px-4 gap-3 shrink-0">
        <span className="text-ink-2 text-[16px]">◈</span>
        <span className="text-[14px] font-bold text-ink-1">
          {tr("Edit Strategy Logic")}
        </span>
        <span className="text-[11.5px] text-ink-3 ml-1">
          {tr("Drag nodes from the palette · connect ports · ✕ or Delete removes a node · changes autosave")}
        </span>
        <div className="flex-1" />
        <button
          type="button"
          disabled={closing}
          onClick={async()=>{setClosing(true);try{if(await flushRef.current?.())onClose();}finally{setClosing(false);}}}
          className="px-3.5 py-1.5 rounded-md bg-accent text-white text-[12px] font-semibold hover:brightness-95 transition-all"
        >
          {tr("Done")}
        </button>
      </header>

      {/* Canvas body */}
      <div className="flex min-h-0 flex-1">
        <NodePalette onCreateIndicator={onCreateIndicator} />
        <StrategyCanvas
          strategyId={strategyId}
          initialNodes={initialNodes}
          initialEdges={initialEdges}
          flushRef={flushRef}
          saveRequestKey={saveRequestKey}
          onSaveSuccess={onSaveSuccess}
          onSaveError={onSaveError}
          onSavingChange={onSavingChange}
        />
      </div>
    </div>
    </CustomIndicatorsContext.Provider>
  );
}
