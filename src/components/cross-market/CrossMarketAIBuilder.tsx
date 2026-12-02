"use client";
import { useLang, useUITranslation } from "@/lib/i18n/I18nProvider";
import { useEffect, useRef, useState } from "react";
import { customPortfolioSchema, type CustomPortfolio } from "@/lib/strategy/cross-market/custom";

export function CrossMarketAIBuilder({
  context,
  disabled,
  onApply,
  seedPrompt,
  onSeedConsumed,
}: {
  context: unknown;
  disabled: boolean;
  onApply: (draft: CustomPortfolio) => void;
  seedPrompt?: string | null;
  onSeedConsumed?: () => void;
}) {
  const tr = useUITranslation();
  const { lang } = useLang();
  const [messages, setMessages] = useState<{ role: "user" | "assistant"; content: string }[]>([]);
  const [input, setInput] = useState("");
  const [preview, setPreview] = useState("");
  const parsedPreview = customPortfolioSchema.safeParse(
    (() => {
      try {
        return JSON.parse(preview);
      } catch {
        return null;
      }
    })(),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function send(text = input) {
    if (!text.trim() || busy || disabled) return;
    const next = [...messages, { role: "user" as const, content: text.trim() }];
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/ai/builder/message", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lang,
          mode: "cross_market",
          messages: next,
          currentDraft: { configuration: context, proposedRules: preview || undefined },
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "AI request failed");
      setMessages([...next, { role: "assistant", content: data.message }]);
      setInput("");
      setPreview(
        data.portfolioDraft
          ? JSON.stringify(customPortfolioSchema.parse(data.portfolioDraft), null, 2)
          : "",
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "AI request failed");
    } finally {
      setBusy(false);
    }
  }
  const seeded = useRef(false);
  useEffect(() => {
    if (!seedPrompt || seeded.current || disabled) return;
    seeded.current = true;
    onSeedConsumed?.();
    void send(seedPrompt);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seedPrompt, disabled]);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5">
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto" aria-live="polite">
        {messages.length === 0 && (
          <div className="text-[12.5px] leading-[1.55] text-ink-2">
            {tr("Describe how to rank, filter and allocate your selected markets. Preview the rules, then apply and save.")}
          </div>
        )}
        {messages.map((m, i) =>
          m.role === "user" ? (
            <div key={i} className="max-w-[86%] self-end whitespace-pre-wrap rounded-lg bg-secondary px-[11px] py-[9px] text-[12.5px] leading-[1.5]">{m.content}</div>
          ) : (
            <div key={i} className="max-w-[94%] whitespace-pre-wrap text-[12.5px] leading-[1.55] text-ink-2">{m.content}</div>
          ),
        )}
        {busy && <div className="text-[12px] text-ink-3">{tr("Generating…")}</div>}
        {parsedPreview.success && (
          <div className="flex flex-col gap-1.5 rounded-lg border border-accent-border bg-[#f3fcfa] px-3 py-2.5 text-[12.5px] leading-[1.5]">
            <div className="flex justify-between text-[12px]"><span className="text-accent-ink">{tr("Proposed change")}</span><span className="text-ink-3">{tr("portfolio rules")}</span></div>
            <span>
              {tr("Every")} {parsedPreview.data.rebalanceEvery} {tr("bars: rank by")}{" "}
              {parsedPreview.data.ranking.window}{tr("-bar")}{" "}
              {tr(parsedPreview.data.ranking.metric.replaceAll("_", " "))} (
              {tr(parsedPreview.data.ranking.order)} {tr("first). Long")} {parsedPreview.data.longCount}{tr(", short")}{" "}
              {parsedPreview.data.shortCount}; {tr(parsedPreview.data.sizing.replaceAll("_", " "))} {tr("sizing,")}{" "}
              {parsedPreview.data.maxGrossLeverage}{tr("× gross exposure,")}{" "}
              {Math.round(parsedPreview.data.maxWeightPerAsset * 100)}{tr("% cap per market.")}{" "}
              {parsedPreview.data.filters.length} {tr("filters. Insufficient eligible markets → cash.")}
            </span>
            <details className="text-[12px] text-ink-3">
              <summary className="cursor-pointer">{tr("Editable portfolio rules")}</summary>
              <textarea
                aria-label={tr("AI portfolio draft")}
                className="hl-code mt-2 h-56 w-full rounded-lg border border-line-strong p-2 text-[11.5px] text-ink-1"
                value={preview}
                disabled={disabled || busy}
                onChange={(e) => setPreview(e.target.value)}
              />
            </details>
          </div>
        )}
        {error && <p role="alert" className="rounded-lg bg-loss-bg px-3 py-2 text-[12px] text-loss-ink">{tr(error)}</p>}
      </div>
      {preview && (
        <div className="grid shrink-0 grid-cols-2 gap-2">
          <button
            type="button"
            disabled={disabled || busy}
            className="hl-btn-primary h-9"
            onClick={() => {
              try {
                onApply(customPortfolioSchema.parse(JSON.parse(preview)));
                setPreview("");
                setError("");
              } catch {
                setError("Invalid portfolio rules. Check the fields and limits before applying.");
              }
            }}
          >
            {tr("Apply")}
          </button>
          <button type="button" disabled={busy} onClick={() => setPreview("")} className="hl-btn-secondary h-9">{tr("Discard")}</button>
        </div>
      )}
      <label className="flex shrink-0 flex-col gap-1.5 text-[12px] text-ink-3">
        {tr("Ask the AI builder")}
        <textarea
          aria-label={tr("Describe multi-market strategy")}
          className="min-h-[72px] resize-none rounded-lg border border-line-strong bg-surface p-2.5 text-[12.5px] text-ink-1 outline-none placeholder:text-ink-3 focus:border-accent-line"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
          disabled={disabled || busy}
          placeholder={tr("Describe a ranking, filter or weighting rule")}
        />
      </label>
      {disabled && <div className="text-[12px] text-ink-3">{tr("Stop the paper session or wait for the run to finish to edit rules.")}</div>}
    </div>
  );
}
