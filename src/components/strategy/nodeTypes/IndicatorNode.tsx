"use client";

import { useUITranslation } from "@/lib/i18n/I18nProvider";
import { useContext, useEffect } from "react";
import { CustomIndicatorsContext } from "../CustomIndicatorsContext";
import { indicatorDefinition, customNodeData } from "@/lib/indicators/custom-node";
import type { NodeProps } from "@xyflow/react";
import { Handle, Position, useReactFlow, useUpdateNodeInternals } from "@xyflow/react";
import { indicatorRegistry } from "@/lib/indicators/registry";
import type { IndicatorNodeConfig } from "@/lib/indicators/types";

/** Width of the indicator node in pixels — slightly wider than standard nodes to fit param labels. */
const NODE_WIDTH = 184;

export function IndicatorNode(props: NodeProps) {
  const tr = useUITranslation();
  const { id, data, selected } = props;
  const updateNodeInternals = useUpdateNodeInternals();
  const customIndicators = useContext(CustomIndicatorsContext);
  const { setNodes } = useReactFlow();

  const config = data as unknown as IndicatorNodeConfig;
  const indicatorId = config?.indicatorId ?? "sma";
  const params      = (config?.params as Record<string, number | string>) ?? {};
  const def         = indicatorDefinition(config);

  function patchData(patch: Partial<IndicatorNodeConfig>) {
    setNodes((nds) =>
      nds.map((n) =>
        n.id === id ? { ...n, data: { ...n.data, ...patch } } : n,
      ),
    );
  }

  function updateParam(name: string, value: number | string) {
    patchData({ params: { ...params, [name]: value } });
  }

  function changeIndicator(newId: string) {
    const custom = customIndicators.find(d=>`custom:${d.id}`===newId);
    if(custom) {patchData(customNodeData(custom));return;}
    const newDef = indicatorRegistry.get(newId);
    if (!newDef) return;
    const defaultParams = Object.fromEntries(
      newDef.parameters.map((p) => [p.name, p.default]),
    );
    patchData({ customDefinition: undefined, indicatorId: newId, params: defaultParams, indicatorName: newDef.name });
  }

  const outputs    = def?.outputs ?? [{ name: "value", label: "value", type: "number" as const }];
  const isSingle   = outputs.length === 1;
  const outputKey = outputs.map(o=>o.name).join(",");
  useEffect(()=>{updateNodeInternals(id);},[id,outputKey,updateNodeInternals]);


  return (
    <div
      className="rounded-[9px] border bg-surface transition-shadow"
      style={{
        width: NODE_WIDTH,
        borderColor: selected ? "var(--purple)" : "var(--border)",
        borderWidth: 1.5,
        boxShadow: selected
          ? "0 0 0 3px var(--purple-bg), 0 2px 8px rgba(0,0,0,0.1)"
          : "0 1px 3px rgba(0,0,0,0.06)",
      }}
    >
      {/* ── Header ── */}
      <div
        className="flex items-center gap-1.5 rounded-t-[8px] px-2.5 py-1.5"
        style={{
          background: "var(--purple-bg)",
          borderBottom: "1px solid var(--border)",
        }}
      >
        <span
          className="block h-1.5 w-1.5 shrink-0 rounded-full"
          style={{ background: "var(--purple)" }}
        />
        <select
          value={indicatorId}
          onChange={(e) => changeIndicator(e.target.value)}
          className="nodrag flex-1 bg-transparent text-[11px] font-semibold leading-none outline-none"
          style={{ color: "var(--purple)" }}
        >
          {config.customDefinition && !customIndicators.some(d=>`custom:${d.id}`===indicatorId) && <option value={indicatorId}>{config.customDefinition.name} {tr("(saved version)")}</option>}
          {customIndicators.map(d=><option key={`custom:${d.id}`} value={`custom:${d.id}`}>{d.name} {tr("· Python")}</option>)}
          {indicatorRegistry.getAll().map((d) => (
            <option key={d.id} value={d.id}>
              {tr(d.name)}
            </option>
          ))}
        </select>
      </div>

      {config.customDefinition && <div className="nodrag px-2.5 py-1 text-[10px] text-ink-3">{tr("Python · saved version")}
        {customIndicators.some(d=>d.id===config.customDefinition?.id && JSON.stringify(d)!==JSON.stringify(config.customDefinition)) && <button className="ml-1 text-accent-ink" onClick={()=>changeIndicator(indicatorId)}>{tr("Update from library")}</button>}
      </div>}
      {/* ── Params ── */}
      {def && def.parameters.length > 0 && (
        <div className="nodrag space-y-1 px-2.5 py-1.5 text-xs">
          {def.parameters.map((param) => (
            <div key={param.name} className="flex items-center gap-1.5">
              <label className="node-label w-10 shrink-0 text-ink-3">{config.customDefinition ? param.label : tr(param.label)}</label>
              {param.type === "select" && !config.customDefinition ? (
                <select
                  value={String(params[param.name] ?? param.default)}
                  onChange={(e) => updateParam(param.name, e.target.value)}
                  className="node-select min-w-0 flex-1"
                >
                  {param.options?.map((opt) => (
                    <option key={opt} value={opt}>
                      {tr(opt)}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type={typeof param.default === "string" ? "text" : "number"}
                  min={param.min}
                  max={param.max}
                  step={param.type === "float" ? "0.01" : "1"}
                  value={params[param.name] ?? param.default}
                  onChange={(e) => {
                    if(typeof param.default === "string") {updateParam(param.name,e.target.value);return;}
                    const raw = Number(e.target.value);
                    if (Number.isNaN(raw)) return;
                    updateParam(
                      param.name,
                      param.type === "integer" ? Math.round(raw) : raw,
                    );
                  }}
                  className="node-input min-w-0 flex-1"
                />
              )}
            </div>
          ))}
        </div>
      )}

      {/* ── Multi-output labels ── */}
      {!isSingle && (
        <div
          className="border-t border-line px-2.5 pb-1 pt-0.5"
          style={{ paddingRight: 18 }} // leave room for handles
        >
          {outputs.map((out) => (
            <div key={out.name} className="relative py-0.5 text-right text-[10px] text-ink-3">
              {config.customDefinition ? out.label : tr(out.label)}
              <Handle type="source" position={Position.Right} id={out.name} title={config.customDefinition ? out.label : tr(out.label)} style={{ right: -18, top: "50%" }} />
            </div>
          ))}
        </div>
      )}

      {/* ── Handles ── */}
      {isSingle && <Handle type="source" position={Position.Right} id="out" title={config.customDefinition ? outputs[0].label : tr(outputs[0].label)} />}
    </div>
  );
}
