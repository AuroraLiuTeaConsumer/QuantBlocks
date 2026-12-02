"use client";
import { useUITranslation } from "@/lib/i18n/I18nProvider";
import { useEffect, useState } from "react";
import {
  customIndicatorSchema,
  INDICATOR_TEMPLATE,
  type CustomIndicator,
} from "@/lib/indicators/custom-schema";
import { ResearchChart } from "./ResearchChart";
const initial: CustomIndicator = {
  id: "my_sma",
  name: "My moving average",
  code: INDICATOR_TEMPLATE,
  pane: "overlay",
  outputs: ["value"],
  params: { period: 20 },
};
export function IndicatorLibrary({
  strategyId,
  attached,
  disabled,
  onChange,
  onClose,
}: {
  strategyId: string;
  attached: CustomIndicator[];
  disabled: boolean;
  onChange: (defs: CustomIndicator[]) => Promise<void>;
  onClose: () => void;
}) {
  const tr = useUITranslation();
  const [library, setLibrary] = useState<CustomIndicator[]>([]);
  const [draft, setDraft] = useState(() => ({ ...initial, name: tr(initial.name) }));
  const [params, setParams] = useState('{"period":20}');
  const [outputs, setOutputs] = useState("value");
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [python, setPython] = useState<boolean | null>(null);
  const [preview, setPreview] = useState<CustomIndicator[] | null>(null);
  useEffect(() => {
    fetch("/api/indicators/custom")
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error);
        setLibrary(d.indicators);
        setPython(d.pythonEnabled);
      })
      .catch((e) => setError(e.message));
  }, []);
  function select(d: CustomIndicator) {
    setDraft(d);
    setParams(JSON.stringify(d.params, null, 2));
    setOutputs(d.outputs.join(", "));
    setPreview(null);
  }
  function definition() {
    return customIndicatorSchema.parse({
      ...draft,
      params: JSON.parse(params),
      outputs: outputs
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean),
    });
  }
  async function task(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Action failed");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div
      className="fixed inset-0 z-[2000] overflow-auto bg-surface p-5"
      role="dialog"
      aria-modal="true"
      aria-label={tr("Custom indicator library")}
    >
      <div className="mx-auto max-w-5xl">
        <div className="mb-4 flex items-center justify-between">
          <h1 className="text-lg font-semibold">{tr("Custom indicators")}</h1>
          <button disabled={busy} onClick={onClose}>
            {tr("Close")}
          </button>
        </div>
        <p className="mb-3 text-sm text-ink-3">
          {tr("Create with Python or describe an indicator to AI. Preview it, then save and attach a version to this strategy. Drag saved indicators from the graph editor’s Custom indicators palette. Python strategies can use")}{" "}
          <code>{'indicator("id", bars)[-1]["value"]'}</code>.
        </p>
        {python === false && (
          <p className="mb-3 text-sm text-warn">
            {tr("Python execution is disabled on this server. You can author and save indicators; previews require the existing local Python opt-in.")}
          </p>
        )}
        <div className="grid gap-4 lg:grid-cols-[240px_1fr]">
          <aside>
            <h2 className="text-sm font-semibold">{tr("Library")}</h2>
            <button
              className="my-2 text-xs text-accent-ink"
              onClick={() => select({ ...initial, id: "new_indicator", name: tr("New indicator") })}
            >
              {tr("New indicator")}
            </button>
            {library.map((d) => (
              <button key={d.id} className="block py-2 text-sm" onClick={() => select(d)}>
                {d.name} · {d.id}
              </button>
            ))}
            <h2 className="mt-4 text-sm font-semibold">{tr("Attached snapshots")}</h2>
            {attached.map((d) => (
              <div className="my-2 text-xs" key={d.id}>
                <button onClick={() => select(d)}>{d.name}</button>{" "}
                <button
                  disabled={disabled || busy}
                  className="text-loss"
                  onClick={() => task(() => onChange(attached.filter((a) => a.id !== d.id)))}
                >
                  {tr("Remove")}
                </button>
              </div>
            ))}
          </aside>
          <main className="space-y-3">
            <label className="block text-xs">
              {tr("Describe your indicator")}
              <textarea
                aria-label={tr("Indicator description for AI")}
                className="field-input mt-1 min-h-20 w-full"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
              />
            </label>
            <button
              disabled={busy || !prompt.trim()}
              className="rounded border border-line px-3 py-2 text-xs"
              onClick={() =>
                task(async () => {
                  const r = await fetch("/api/ai/research", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ prompt, current: definition() }),
                  });
                  const d = await r.json();
                  if (!r.ok) throw new Error(d.error);
                  setMessage(d.message);
                  if (d.indicator) select(d.indicator);
                })
              }
            >
              {busy ? tr("Working…") : tr("Generate / revise with AI")}
            </button>
            {message && <p className="whitespace-pre-wrap text-sm">{tr(message)}</p>}
            <div className="flex flex-wrap gap-3">
              <label className="text-xs">
                {tr("ID")}
                <input
                  aria-label={tr("Indicator ID")}
                  className="field-input block"
                  value={draft.id}
                  onChange={(e) => setDraft({ ...draft, id: e.target.value })}
                />
              </label>
              <label className="text-xs">
                {tr("Name")}
                <input
                  aria-label={tr("Indicator name")}
                  className="field-input block"
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </label>
              <label className="text-xs">
                {tr("Display")}
                <select
                  aria-label={tr("Indicator pane")}
                  className="field-input block"
                  value={draft.pane}
                  onChange={(e) =>
                    setDraft({ ...draft, pane: e.target.value as CustomIndicator["pane"] })
                  }
                >
                  <option value="overlay">{tr("Price overlay")}</option>
                  <option value="separate">{tr("Separate pane")}</option>
                </select>
              </label>
            </div>
            <label className="block text-xs">
              {tr("Outputs (comma separated)")}
              <input
                aria-label={tr("Indicator outputs")}
                className="field-input block w-full"
                value={outputs}
                onChange={(e) => setOutputs(e.target.value)}
              />
            </label>
            <label className="block text-xs">
              {tr("Parameters (JSON)")}
              <textarea
                aria-label={tr("Indicator parameters")}
                className="field-input block w-full font-code"
                value={params}
                onChange={(e) => setParams(e.target.value)}
              />
            </label>
            <label className="block text-xs">
              {tr("Python · update(bar, state, params)")}
              <textarea
                aria-label={tr("Indicator Python source")}
                spellCheck={false}
                className="field-input block h-72 w-full font-code text-xs"
                value={draft.code}
                onChange={(e) => setDraft({ ...draft, code: e.target.value })}
              />
            </label>
            <p className="text-xs text-ink-3">
              {tr("Return (outputs, next_state); use None during warmup. Output names must match above. Review AI-generated source before running it.")}
            </p>
            <div className="flex gap-3">
              <button
                disabled={busy || python === false}
                className="rounded border border-line px-3 py-2 text-xs"
                onClick={() => task(async () => setPreview([definition()]))}
              >
                {tr("Run preview")}
              </button>
              <button
                disabled={busy || disabled}
                className="rounded bg-accent px-3 py-2 text-xs text-ink-1"
                onClick={() =>
                  task(async () => {
                    const def = definition();
                    const r = await fetch("/api/indicators/custom", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify(def),
                    });
                    const d = await r.json();
                    if (!r.ok) throw new Error(d.error);
                    setLibrary((v) => [def, ...v.filter((a) => a.id !== def.id)]);
                    await onChange([...attached.filter((a) => a.id !== def.id), def]);
                    setMessage("Saved to library and attached to this strategy.");
                  })
                }
              >
                {tr("Save & attach to strategy")}
              </button>
            </div>
            {error && (
              <p role="alert" className="text-sm text-loss">
                {tr(error)}
              </p>
            )}
            {preview && <ResearchChart strategyId={strategyId} indicators={preview} />}
          </main>
        </div>
      </div>
    </div>
  );
}
