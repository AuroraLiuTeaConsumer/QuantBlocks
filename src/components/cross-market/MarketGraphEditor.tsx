"use client";
import { useFlowLabels } from "@/lib/i18n/flow-labels";
import { useUITranslation } from "@/lib/i18n/I18nProvider";
import { useEffect, useState } from "react";
import { ReactFlow, Handle, Position, Background, Controls, type NodeProps } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  inputs,
  kinds,
  orderedNodes,
  type MarketGraph,
  type MarketNode,
} from "@/lib/strategy/cross-market/graph";
import { indicatorRegistry } from "@/lib/indicators/registry";
import { indicatorDefinition } from "@/lib/indicators/custom-node";
import type { CustomIndicator } from "@/lib/indicators/custom-schema";

function Card({ data, selected }: NodeProps) {
  const tr = useUITranslation();
  const n = data as MarketNode;
  const ports = inputs(n.kind);
  return (
    <div
      className={
        "rounded-lg border bg-surface px-5 py-2 shadow-sm " +
        (selected ? "border-accent" : "border-line")
      }
    >
      <strong className="block text-xs uppercase text-accent-ink">{tr(n.kind)}</strong>
      <span>
        {[n.model, n.symbol, n.indicatorId, n.field, n.op, n.value].filter((v) => v != null).join(" · ")}
      </span>
      {ports.map((port, i) => (
        <Handle
          title={port.toUpperCase()}
          key={port}
          id={port}
          type="target"
          position={Position.Left}
          style={{ top: ports.length === 1 ? "50%" : i ? "75%" : "25%" }}
        />
      ))}
      {n.kind !== "target" && n.kind !== "portfolio" && <Handle type="source" position={Position.Right} />}
    </div>
  );
}
const nodeTypes = { marketGraph: Card };
export function MarketGraphEditor({
  graph,
  onChange,
  symbols,
  attached,
  strategyId,
  onClose,
  onDismiss,
}: {
  graph: MarketGraph;
  onChange: (g: MarketGraph) => void;
  symbols: string[];
  attached: CustomIndicator[];
  strategyId: string;
  onClose: () => Promise<void>;
  onDismiss: () => void;
}) {
  const tr = useUITranslation();
  const [invalidParameters, setInvalidParameters] = useState(false);
  const [saving, setSaving] = useState(false);
  const flowLabels = useFlowLabels();
  const [selected, select] = useState(""),
    [prompt, setPrompt] = useState(""),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState<MarketGraph>(),
    [library, setLibrary] = useState<CustomIndicator[]>([]);
  useEffect(() => {
    fetch("/api/indicators/custom")
      .then((r) => r.json())
      .then((v) => setLibrary(v.indicators ?? []))
      .catch(() => setError("Could not load the indicator library"));
  }, []);
  const n = graph.nodes.find((n) => n.id === selected);
  const custom = new Map(
    [...library, ...attached, ...(n?.customDefinition ? [n.customDefinition] : [])].map((d) => [
      "custom:" + d.id,
      d,
    ]),
  );
  const def = n && indicatorDefinition({ ...n, indicatorId: n.indicatorId ?? "" });
  function patch(p: Partial<MarketNode>) {
    onChange({ ...graph, nodes: graph.nodes.map((v) => (v.id === selected ? { ...v, ...p } : v)) });
  }
  function add(kind: MarketNode["kind"]) {
    const id = crypto.randomUUID(),
      i = graph.nodes.length;
    const node: MarketNode = { id, kind, x: (i % 4) * 210, y: Math.floor(i / 4) * 100, params: {} };
    if (kind === "market" || kind === "target") node.symbol = symbols[0];
    if (kind === "target" || kind === "constant") node.value = kind === "target" ? 0.5 : 0;
    if (kind === "indicator")
      Object.assign(node, {
        indicatorId: "sma",
        field: indicatorRegistry.get("sma")!.outputs[0].name,
      });
    if (kind === "compare") node.op = ">";
    onChange({ ...graph, nodes: [...graph.nodes, node] });
    select(id);
  }
  async function generate() {
    setError("");
    setLoading(true);
    setPreview(undefined);
    try {
      const r = await fetch("/api/ai/market-graph", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt, symbols, strategyId }),
      });
      const data = await r.json();
      if (!r.ok) throw Error(data.error);
      setPreview(data.graph);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }
  const shown = preview ?? graph;
  return (
    <div
      role="dialog"
      aria-label={tr("Multi-market graph")}
      className="fixed inset-0 z-[1000] flex flex-col bg-surface"
    >
      <header className="flex items-center justify-between border-b p-3">
        <strong>{tr("Multi-market strategy graph")}</strong>
        <button disabled={saving} onClick={onDismiss}>{tr("Back to strategy")}</button>
        <button disabled={saving || invalidParameters} onClick={async () => {
          setSaving(true);
          try { await onClose(); } catch (err) { setError((err as Error).message); }
          finally { setSaving(false); }
        }}>{tr("Done")}</button>
      </header>
      <div className="flex min-h-0 flex-1">
        <aside className="w-56 shrink-0 space-y-3 overflow-auto border-r p-3 text-xs">
          <fieldset disabled={!!preview} className="flex flex-wrap gap-2">
            {kinds.filter(k => k !== "portfolio").map((k) => (
              <button key={k} className="rounded border px-2 py-1" onClick={() => add(k)}>
                + {tr(k)}
              </button>
            ))}
          </fieldset>
          <p>{tr("Connect outputs to inputs. For two inputs, A is above B. Select a node to edit it.")}</p>
          {n && !preview && (
            <fieldset className="space-y-2 rounded border p-2">
              <legend>{tr(n.kind)}</legend>
              {n.kind === "portfolio" && <label className="block">{n.model}
                <textarea key={n.id} aria-label={tr("Portfolio model parameters")} className="field-input h-64 w-full font-code"
                  defaultValue={JSON.stringify(n.settings, null, 2)} onChange={e => {
                    try {
                      const settings = JSON.parse(e.target.value);
                      if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw Error("Expected a parameter object");
                      patch({settings}); setInvalidParameters(false); setError("");
                    } catch (err) { setInvalidParameters(true); setError((err as Error).message); }
                  }}/>
              </label>}
              {(n.kind === "market" || n.kind === "target") && (
                <select
                  aria-label={tr("Node market")}
                  value={n.symbol ?? ""}
                  onChange={(e) => patch({ symbol: e.target.value })}
                >
                  <option value="">{tr("Choose market")}</option>
                  {symbols.map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              )}
              {n.kind === "indicator" && (
                <>
                  <select
                    aria-label={tr("Indicator")}
                    value={n.indicatorId}
                    onChange={(e) => {
                      const indicatorId = e.target.value,
                        customDefinition = custom.get(indicatorId);
                      patch({
                        indicatorId,
                        customDefinition,
                        params: {},
                        field: indicatorDefinition({ indicatorId, customDefinition, params: {} })
                          ?.outputs[0].name,
                      });
                    }}
                  >
                    {indicatorRegistry.getAll().map((d) => (
                      <option key={d.id} value={d.id}>
                        {tr(d.name)}
                      </option>
                    ))}
                    {[...custom].map(([id, d]) => (
                      <option key={id} value={id}>
                        {d.name} {tr("· Python")}
                      </option>
                    ))}
                  </select>
                  <label>
                    {tr("Output")}{" "}
                    <select value={n.field} onChange={(e) => patch({ field: e.target.value })}>
                      {def?.outputs.map((o) => (
                        <option key={o.name} value={o.name}>{n.customDefinition ? o.name : tr(o.label)}</option>
                      ))}
                    </select>
                  </label>
                  {def?.parameters.map((p) => (
                    <label key={p.name} className="block">
                      {n.customDefinition ? p.label : tr(p.label)}
                      <input
                        className="field-input w-full"
                        type={typeof p.default === "number" ? "number" : "text"}
                        value={n.params[p.name] ?? p.default}
                        onChange={(e) =>
                          patch({
                            params: {
                              ...n.params,
                              [p.name]:
                                typeof p.default === "number"
                                  ? Number(e.target.value)
                                  : e.target.value,
                            },
                          })
                        }
                      />
                    </label>
                  ))}
                </>
              )}
              {n.kind === "compare" && (
                <select
                  value={n.op}
                  onChange={(e) => patch({ op: e.target.value as MarketNode["op"] })}
                >
                  {[">", "<", ">=", "<="].map((op) => (
                    <option key={op}>{op}</option>
                  ))}
                </select>
              )}
              {(n.kind === "target" || n.kind === "constant") && (
                <label>
                  {n.kind === "target" ? tr("Signed target weight") : tr("Value")}
                  <input
                    type="number"
                    step="any"
                    className="field-input w-full"
                    value={n.value}
                    onChange={(e) => patch({ value: Number(e.target.value) })}
                  />
                </label>
              )}
              <button
                onClick={() =>
                  onChange({
                    nodes: graph.nodes.filter((v) => v.id !== selected),
                    edges: graph.edges.filter((e) => e.from !== selected && e.to !== selected),
                  })
                }
              >
                {tr("Remove node")}
              </button>
            </fieldset>
          )}
          <strong className="block">{tr("AI Strategy Builder")}</strong>
          <textarea
            aria-label={tr("Describe graph")}
            placeholder={tr("Describe markets, indicators and target weights")}
            className="field-input w-full"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
          <button disabled={loading || !prompt.trim() || !symbols.length} onClick={generate}>
            {loading ? tr("Generating…") : tr("Generate graph preview")}
          </button>
          {preview && (
            <div>
              <button
                onClick={() => {
                  onChange(preview);
                  setPreview(undefined);
                }}
              >
                {tr("Apply graph")}
              </button>{" "}
              · <button onClick={() => setPreview(undefined)}>{tr("Discard preview")}</button>
            </div>
          )}
          {error && <p role="alert">{tr(error)}</p>}
          <p>
            {(() => {
              try {
                orderedNodes(shown);
                return tr("Valid graph");
              } catch (e) {
                return tr((e as Error).message);
              }
            })()}
          </p>
        </aside>
        <ReactFlow
          ariaLabelConfig={flowLabels}
          key={preview ? "preview" : "edit"}
          fitView
          nodeTypes={nodeTypes}
          nodes={shown.nodes.map((n) => ({
            id: n.id,
            type: "marketGraph",
            data: n,
            position: { x: n.x, y: n.y },
            selected: n.id === selected,
          }))}
          edges={shown.edges.map((e) => ({
            id: e.to + ":" + e.port,
            source: e.from,
            target: e.to,
            targetHandle: e.port,
            label: e.port.toUpperCase(),
          }))}
          nodesDraggable={!preview}
          nodesConnectable={!preview}
          deleteKeyCode={null}
          onNodeClick={(_, v) => select(v.id)}
          onNodesChange={(changes) => {
            if (preview) return;
            const positions = new Map(
              changes.flatMap((c) =>
                c.type === "position" && c.position ? [[c.id, c.position] as const] : [],
              ),
            );
            if (positions.size)
              onChange({
                ...graph,
                nodes: graph.nodes.map((n) => ({ ...n, ...positions.get(n.id) })),
              });
          }}
          onEdgeDoubleClick={(_, v) => {
            if (!preview)
              onChange({
                ...graph,
                edges: graph.edges.filter((e) => e.to + ":" + e.port !== v.id),
              });
          }}
          onConnect={(c) => {
            if (preview || c.source === c.target) return;
            const port = c.targetHandle === "b" ? "b" : "a";
            onChange({
              ...graph,
              edges: [
                ...graph.edges.filter((e) => e.to !== c.target || e.port !== port),
                { from: c.source, to: c.target, port },
              ],
            });
          }}
        >
          <Background />
          <Controls />
        </ReactFlow>
      </div>
    </div>
  );
}
