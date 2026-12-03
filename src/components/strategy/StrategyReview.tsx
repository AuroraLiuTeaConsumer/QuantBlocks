"use client";
import { useEffect, useState } from "react";
import { useLang } from "@/lib/i18n/I18nProvider";
import type { Finding } from "@/lib/ai/strategy-review";

export function StrategyReview({ id, revision }: { id: string; revision: number }) {
  const { lang } = useLang(),
    zh = lang === "zh";
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<{
    findings: Finding[];
    aiStatus: string;
    empty: boolean;
  } | null>(null);
  const [status, setStatus] = useState("loading");
  useEffect(() => {
    const controller = new AbortController();
    setStatus("loading");
    setResult(null);
    const timer = setTimeout(async () => {
      try {
        const res = await fetch("/api/strategies/" + id + "/review", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ lang, ai: revision > 0 || attempt > 0 }),
          signal: controller.signal,
        });
        if (!res.ok) throw Error();
        const data = await res.json();
        if (!controller.signal.aborted) {
          setResult(data);
          setStatus("done");
        }
      } catch {
        if (!controller.signal.aborted) setStatus("failed");
      }
    }, 650);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [id, revision, lang, attempt]);
  if (result?.empty) return null;
  return (
    <details className="hl-panel shrink-0 px-3 py-2 text-[12px] text-ink-2">
      <summary className="cursor-pointer">
        {zh ? "策略代码检查" : "Strategy code review"} ·{" "}
        {status === "loading"
          ? zh
            ? "检查中…"
            : "Checking…"
          : status === "failed"
            ? zh
              ? "检查未完成"
              : "Check unavailable"
            : result?.findings.length
              ? zh
                ? `${result.findings.length} 项待核对`
                : `${result.findings.length} to review`
              : zh
                ? "静态规则未发现问题"
                : "No static findings"}
      </summary>
      <div className="max-h-48 overflow-y-auto py-2">
        {result?.findings.map((f, i) => (
          <p className="my-1" key={i}>
            <strong>
              {f.origin === "ai"
                ? "AI"
                : f.origin === "data"
                  ? zh
                    ? "数据核对"
                    : "Data check"
                  : zh
                    ? "静态规则"
                    : "Static rule"}
            </strong>{" "}
            ·{" "}
            <code>
              {f.location}
              {f.line ? `:${f.line}` : ""}
            </code>{" "}
            — {f.message}
            {f.excerpt && <code className="block break-all text-ink-3">{f.excerpt}</code>}
          </p>
        ))}
        <p>
          {result?.aiStatus === "completed"
            ? zh
              ? "AI 复核已完成。"
              : "AI review complete."
            : result?.aiStatus === "too_large"
              ? zh
                ? "策略超出 AI 检查容量，仅显示静态检查。"
                : "Strategy exceeds AI input limit; static findings shown."
              : result?.aiStatus === "unavailable"
                ? zh
                  ? "AI 暂不可用，已保留静态检查。"
                  : "AI unavailable; static findings shown."
                : zh
                  ? "保存策略逻辑后自动运行 AI 复核。"
                  : "Saving strategy logic starts an AI review."}
        </p>
        <button
          type="button"
          disabled={status === "loading"}
          className="text-accent-ink underline"
          onClick={() => retry((n) => n + 1)}
        >
          {zh ? "重新检查" : "Run review"}
        </button>
      </div>
    </details>
  );
}
