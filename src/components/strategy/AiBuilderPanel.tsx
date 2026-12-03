"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useLang, useUITranslation } from "@/lib/i18n/I18nProvider";
import type { TurnState } from "@/lib/ai/builder-workflow";

type Turn = {
  key: string;
  text: string;
  reply?: string | null;
  error?: string | null;
  done: boolean;
  saved?: string;
  suggestions?: string[];
  result?: TurnState["result"];
};
type Props = {
  strategyId: string;
  options: NonNullable<TurnState["options"]>;
  disabled?: boolean;
  seedPrompt?: string | null;
  onSeedConsumed?: () => void;
};
export function AiBuilderPanel({
  strategyId,
  options,
  disabled,
  seedPrompt,
  onSeedConsumed,
}: Props) {
  const { lang } = useLang(),
    zh = lang === "zh";
  const tr = useUITranslation();
  const router = useRouter();
  const [hasImplementation,setHasImplementation]=useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [ready, setReady] = useState(false),
    [busy, setBusy] = useState(false);
  const [watch, setWatch] = useState<string | null>(null);
  const [error, setError] = useState(""),
    [input, setInput] = useState("");
  const lock = useRef(false),
    mounted = useRef(true),
    seeded = useRef(false);
  const bottom = useRef<HTMLDivElement>(null);
  const url = "/api/strategies/" + strategyId + "/chat";
  const refresh = useCallback(async () => {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) throw Error((await res.json()).error ?? "Could not load chat");
    const data = await res.json();
    if (mounted.current) {
      setHasImplementation(!!data.hasImplementation);
      setTurns(data.turns);
      setReady(true);
    }
    return data.turns as Turn[];
  }, [url]);
  useEffect(() => {
    mounted.current = true;
    void refresh().catch((e) => setError(e.message));
    return () => {
      mounted.current = false;
    };
  }, [refresh]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "nearest" });
  }, [turns, busy]);
  // A refresh or a second tab can rejoin a turn while the first request still owns it.
  useEffect(() => {
    if (!watch && !busy) return;
    let cancelled = false;
    const startedAt = Date.now();
    const timer = setInterval(async () => {
      try {
        const res = await fetch(url, { cache: "no-store" });
        if (!res.ok || cancelled) return;
        const data = await res.json();
        if (cancelled) return;
        const rows = data.turns as Turn[];
        if (rows.length) setTurns(rows);
        if (watch) {
          const t = rows.find((row) => row.key === watch);
          if (!t || t.done || t.error || Date.now() - startedAt > 90000) {
            setWatch(null);
            if (t?.saved && (t.done || t.error)) router.refresh();
          }
        }
      } catch {
        /* The original request or next poll can still finish. */
      }
    }, 4000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [watch, busy, url, router]);
  async function clear() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const res = await fetch(url, { method: "DELETE" });
      if (!res.ok) throw Error((await res.json()).error);
      seeded.current = true;
      setWatch(null);
      onSeedConsumed?.();
      setTurns([]);
      setInput("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Chat failed");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function send(text: string, key = crypto.randomUUID() as string) {
    text = text.trim();
    if (!text || lock.current || watch || disabled || !ready) return;
    if (
      /^(?:\/clear|(?:please )?clear (?:this |the )?chat(?: history)?|清空(?:聊天|对话)(?:记录)?)\s*[.!。]?$/i.test(
        text,
      )
    )
      return clear();
    lock.current = true;
    setBusy(true);
    setError("");
    setInput("");
    setTurns((prev) =>
      prev.some((t) => t.key === key) ? prev : [...prev, { key, text, done: false }],
    );
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, text, lang, options }),
      });
      const data = await res.json();
      if (res.status === 409) {
        const rows = await refresh();
        if (rows.some((t) => t.key === key && !t.done)) {
          setWatch(key);
          return;
        }
      }
      if (!res.ok) throw Error(data.error ?? "Chat failed");
      const t = data.turn as Turn;
      if (mounted.current) setTurns((prev) => prev.map((old) => (old.key === key ? t : old)));
      if (t.saved) {
        sessionStorage.setItem("qb:builderSaved:" + strategyId, t.saved);
        router.refresh();
      }
    } catch (e) {
      if (mounted.current) {
        setError(e instanceof Error ? e.message : "Chat failed");
        // Recover a committed turn if the response was lost. Keep the same key on retry.
        await refresh()
          .then((rows) => {
            if (!rows.some((t) => t.key === key))
              setTurns([
                ...rows,
                { key, text, done: false, error: zh ? "发送失败" : "Send failed" },
              ]);
          })
          .catch(() => {});
      }
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  useEffect(() => {
    if (!ready || disabled || seeded.current) return;
    const previous = turns.at(-1);
    if (previous || seedPrompt) {
      seeded.current = true;
      onSeedConsumed?.();
      if (previous && !previous.done && !previous.error) void send(previous.text, previous.key);
      else if (!previous && seedPrompt) void send(seedPrompt, "creation");
    }
    // Initialization only. Later requests are explicit user actions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, disabled, seedPrompt, turns]);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5">
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto" aria-live="polite">
        {ready && !turns.length && (
          <p className="text-[13px] text-ink-2">
            {hasImplementation ? (zh?"已载入保存的策略。你想修改哪一条规则？":"Your saved strategy is loaded. What would you like to change?") : zh
              ? "描述交易规则。策略完成后会自动回测。"
              : "Describe your trading rules. The completed strategy will backtest automatically."}
          </p>
        )}
        {ready && !turns.length && (
          <div className="flex flex-wrap gap-1.5">
            {(hasImplementation
              ? zh ? ["解释这些规则", "加一个 3% 止损", "让它在样本外更稳健"] : ["Explain these rules", "Add a 3% stop loss", "Make it hold up out-of-sample"]
              : zh ? ["RSI(14) 低于 30 买入，高于 70 卖出", "50/200 均线交叉做趋势", "加一个 3% 止损"] : ["Buy when RSI(14) < 30, sell above 70", "Trend-follow a 50/200 SMA cross", "Add a 3% stop loss"]
            ).map((label) => (
              <button key={label} type="button" disabled={busy || disabled} onClick={() => setInput(label)} className="min-h-[32px] rounded-full border border-line bg-surface px-3 text-[12px] text-ink-2 hover:text-ink-1">
                {label}
              </button>
            ))}
          </div>
        )}
        {turns.map((t, i) => (
          <div key={t.key} className="flex flex-col gap-2 text-[13px]">
            <p className="max-w-[90%] self-end whitespace-pre-wrap rounded-lg bg-secondary p-2">
              {t.text}
            </p>
            {t.reply && <p className="whitespace-pre-wrap text-ink-2">{t.reply}</p>}
            {t.done && i === turns.length - 1 && t.suggestions?.length ? (
              <div className="flex flex-wrap gap-1">
                {t.suggestions.map((label, index) => (
                  <button
                    key={index}
                    disabled={busy || disabled}
                    className="hl-btn-secondary px-2"
                    onClick={() => void send(label)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            ) : null}
            {t.result && (
              <p className="text-accent-ink">
                {zh ? "回测完成" : "Backtest complete"} · {t.result.market} · {t.result.timeframe}
                <br />
                {t.result.startTime} – {t.result.endTime}
              </p>
            )}
            {t.error && (
              <p role="alert" className="text-loss-ink">
                {t.saved && (zh ? "策略已保存。" : "Strategy saved. ")}
                {tr(t.error)}
              </p>
            )}
            {!busy && !t.done && i === turns.length - 1 && (
              <button className="hl-btn-secondary" onClick={() => void send(t.text, t.key)}>
                {zh ? "重试" : "Retry"}
              </button>
            )}
          </div>
        ))}
        {(busy || watch) && (
          <p role="status">
            {turns.at(-1)?.saved
              ? zh
                ? "策略已保存，正在回测…"
                : "Strategy saved. Running backtest…"
              : zh
                ? "正在处理…"
                : "Working…"}
          </p>
        )}
        {error && (
          <p role="alert" className="text-loss-ink">
            {tr(error)}
          </p>
        )}
        {!ready && error && (
          <button onClick={() => void refresh().catch((e) => setError(e.message))}>
            {zh ? "重试" : "Retry"}
          </button>
        )}
        <div ref={bottom} />
      </div>
      <textarea
        aria-label={zh ? "策略消息" : "Strategy message"}
        className="hl-input min-h-[72px] resize-none p-2"
        maxLength={10000}
        placeholder={zh ? "描述规则或提出修改…" : "Describe a rule or request a change…"}
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void send(input);
          }
        }}
      />
      <div className="flex justify-between gap-2">
        <button
          className="text-xs text-ink-3"
          disabled={!ready || busy || !!watch || !turns.length}
          onClick={() => void clear()}
        >
          {zh ? "清空对话" : "Clear chat"}
        </button>
        <button
          className="hl-btn-primary h-10 px-5 md:h-auto md:px-3"
          disabled={!ready || busy || !!watch || disabled || !input.trim()}
          onClick={() => void send(input)}
        >
          {zh ? "发送" : "Send"}
        </button>
      </div>
    </div>
  );
}
