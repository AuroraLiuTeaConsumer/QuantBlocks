"use client";
import { useLang, useUITranslation } from "@/lib/i18n/I18nProvider";
import { useState } from "react";
import { customPortfolioSchema, type CustomPortfolio } from "@/lib/strategy/cross-market/custom";

export function CrossMarketAIBuilder({
  context,
  disabled,
  onApply,
}: {
  context: unknown;
  disabled: boolean;
  onApply: (draft: CustomPortfolio) => void;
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
  async function send() {
    if (!input.trim() || busy || disabled) return;
    const next = [...messages, { role: "user" as const, content: input.trim() }];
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
  return (
    <section className="mb-4 rounded-lg border border-line bg-surface p-4">
      <h2 className="text-sm font-semibold text-ink-1">{tr("AI Strategy Builder")}</h2>
      <p className="mt-2 text-xs text-ink-3">
        {tr("Describe how to rank, filter and allocate your selected markets. Preview the rules, then apply and save.")}
      </p>
      <div className="my-3 max-h-72 space-y-3 overflow-y-auto" aria-live="polite">
        {messages.map((m, i) => (
          <p key={i} className="whitespace-pre-wrap text-xs text-ink-2">
            <strong>{m.role === "user" ? tr("You") : "AI"}: </strong>
            {m.content}
          </p>
        ))}
      </div>
      <textarea
        aria-label={tr("Describe multi-market strategy")}
        className="field-input min-h-24 w-full"
        value={input}
        onChange={(e) => setInput(e.target.value)}
        disabled={disabled || busy}
        placeholder="每 7 根日线买入过去 30 天涨幅最高的 3 个市场，仅选择价格高于 60 日均线的币种，等权持仓。"
      />
      <button
        type="button"
        className="mt-2 rounded border border-line px-3 py-2 text-xs"
        disabled={disabled || busy || !input.trim() || messages.length >= 48}
        onClick={send}
      >
        {busy ? tr("Generating…") : tr("Send to AI")}
      </button>
      {parsedPreview.success && (
        <p className="mt-3 text-xs leading-relaxed text-ink-2">
          {tr("Every")} {parsedPreview.data.rebalanceEvery} {tr("bars: rank by")}{" "}
          {parsedPreview.data.ranking.window}{tr("-bar")}{" "}
          {tr(parsedPreview.data.ranking.metric.replaceAll("_", " "))} (
          {tr(parsedPreview.data.ranking.order)} {tr("first). Long")} {parsedPreview.data.longCount}{tr(", short")}{" "}
          {parsedPreview.data.shortCount}; {tr(parsedPreview.data.sizing.replaceAll("_", " "))} {tr("sizing,")}{" "}
          {parsedPreview.data.maxGrossLeverage}{tr("× gross exposure,")}{" "}
          {Math.round(parsedPreview.data.maxWeightPerAsset * 100)}{tr("% cap per market.")}{" "}
          {parsedPreview.data.filters.length} {tr("filters. Insufficient eligible markets → cash.")}
        </p>
      )}
      {preview && (
        <>
          <label className="mt-3 block text-xs text-ink-3">
            {tr("Editable portfolio rules")}
            <textarea
              aria-label={tr("AI portfolio draft")}
              className="field-input mt-2 h-64 w-full font-mono text-xs"
              value={preview}
              disabled={disabled || busy}
              onChange={(e) => setPreview(e.target.value)}
            />
          </label>
          <button
            type="button"
            disabled={disabled || busy}
            className="mt-2 rounded border border-line px-3 py-2 text-xs"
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
            {tr("Apply draft to strategy")}
          </button>
        </>
      )}
      {error && (
        <p role="alert" className="mt-2 text-xs text-loss">
          {tr(error)}
        </p>
      )}
    </section>
  );
}
