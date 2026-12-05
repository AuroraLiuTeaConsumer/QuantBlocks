"use client";

import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { useLang, useUITranslation } from "@/lib/i18n/I18nProvider";
import type { TurnState } from "@/lib/ai/builder-workflow";
import { prepareImage, ImageInputError, type PreparedImage } from "@/lib/ai/prepare-image";
import { ChatMarkdown } from "./ChatMarkdown";

type Turn = {
  key: string;
  text: string;
  /** Media types of the images sent with the message (fetched by index). */
  images?: string[];
  reply?: string | null;
  error?: string | null;
  done: boolean;
  saved?: string;
  suggestions?: string[];
  result?: TurnState["result"];
  /** Local previews while the message is being sent. */
  previews?: string[];
};
type Conversation = { id: string; title: string; updatedAt: string; turns: number };
type Props = {
  strategyId: string;
  options: NonNullable<TurnState["options"]>;
  disabled?: boolean;
  seedPrompt?: string | null;
  onSeedConsumed?: () => void;
};

const MAX_IMAGES = 4;
/** Remembered across strategies: whether the chat opens in the large view. */
const EXPANDED_KEY = "qb:aiChat:expanded";
function remember(key: string, value: string | null) {
  try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* storage unavailable: the choice lasts for this page only */ }
}
const CLEAR_COMMAND = /^(?:\/clear|(?:please )?clear (?:this |the )?chat(?: history)?|清空(?:聊天|对话)(?:记录)?)\s*[.!。]?$/i;

export function AiBuilderPanel({ strategyId, options, disabled, seedPrompt, onSeedConsumed }: Props) {
  const { lang } = useLang(), zh = lang === "zh";
  const tr = useUITranslation();
  const router = useRouter();
  const [hasImplementation, setHasImplementation] = useState(false);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  /** The open chat; null = a new chat that starts with the next message. */
  const [chatId, setChatId] = useState<string | null>(null);
  const chatRef = useRef<string | null>(null);
  chatRef.current = chatId;
  const [turns, setTurns] = useState<Turn[]>([]);
  const [ready, setReady] = useState(false), [busy, setBusy] = useState(false);
  const [watch, setWatch] = useState<string | null>(null);
  const [error, setError] = useState(""), [input, setInput] = useState("");
  const [images, setImages] = useState<PreparedImage[]>([]);
  const [dragging, setDragging] = useState(false);
  const [expanded, setExpandedState] = useState(false);
  /** Whether the chat's place in the page is showing (it stays mounted, hidden, under other editor tabs). */
  const [anchorShown, setAnchorShown] = useState(false);
  const anchorObserver = useRef<ResizeObserver | null>(null);
  const anchor = useCallback((el: HTMLDivElement | null) => {
    anchorObserver.current?.disconnect();
    anchorObserver.current = null;
    if (!el) { setAnchorShown(false); return; }
    const check = () => setAnchorShown(el.getClientRects().length > 0);
    check();
    anchorObserver.current = new ResizeObserver(check);
    anchorObserver.current.observe(el);
  }, []);
  const overlay = expanded && anchorShown;
  const lock = useRef(false), mounted = useRef(true), seeded = useRef(false);
  const bottom = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const url = "/api/strategies/" + strategyId + "/chat";

  /** Load the chat list and one chat (undefined = the most recent; "new" = none). */
  const refresh = useCallback(async (which?: string | null) => {
    const q = which === undefined ? "" : `?conversation=${encodeURIComponent(which ?? "new")}`;
    const res = await fetch(url + q, { cache: "no-store" });
    if (!res.ok) throw Error((await res.json()).error ?? "Could not load chat");
    const data = await res.json();
    if (mounted.current) {
      setHasImplementation(!!data.hasImplementation);
      setConversations(data.conversations ?? []);
      setChatId(data.conversationId ?? null);
      setTurns(data.turns);
      setReady(true);
    }
    return data.turns as Turn[];
  }, [url]);

  useEffect(() => {
    mounted.current = true;
    void refresh().catch((e) => setError(e.message));
    return () => { mounted.current = false; };
  }, [refresh]);
  useEffect(() => { bottom.current?.scrollIntoView({ block: "nearest" }); }, [turns, busy, expanded]);
  // Grow the composer with its text, up to a limit.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, expanded ? 280 : 200) + "px";
  }, [input, expanded]);

  // Restore the remembered layout after mount (localStorage isn't available while rendering on the server).
  useEffect(() => {
    try {
      setExpandedState(localStorage.getItem(EXPANDED_KEY) === "1");
    } catch { /* storage unavailable */ }
  }, []);
  const setExpanded = useCallback((on: boolean) => {
    setExpandedState(on);
    remember(EXPANDED_KEY, on ? "1" : null);
    requestAnimationFrame(() => box.current?.focus({ preventScroll: true }));
  }, []);
  useEffect(() => {
    if (!overlay) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented) setExpanded(false); };
    document.addEventListener("keydown", esc);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", esc); document.body.style.overflow = overflow; };
  }, [overlay, setExpanded]);


  // A refresh or a second tab can rejoin a turn while the first request still owns it.
  useEffect(() => {
    if (!watch && !busy) return;
    let cancelled = false;
    const startedAt = Date.now();
    const timer = setInterval(async () => {
      const open = chatRef.current;
      if (!open) return;
      try {
        const res = await fetch(`${url}?conversation=${encodeURIComponent(open)}`, { cache: "no-store" });
        if (!res.ok || cancelled) return;
        const data = await res.json();
        if (cancelled || chatRef.current !== open) return;
        const rows = data.turns as Turn[];
        if (rows.length) setTurns((prev) => rows.map((r) => ({ ...r, previews: prev.find((p) => p.key === r.key)?.previews })));
        if (watch) {
          const t = rows.find((row) => row.key === watch);
          if (!t || t.done || t.error || Date.now() - startedAt > 90000) {
            setWatch(null);
            if (t?.saved && (t.done || t.error)) router.refresh();
          }
        }
      } catch { /* The original request or next poll can still finish. */ }
    }, 4000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [watch, busy, url, router]);

  async function openChat(id: string | null) {
    if (lock.current || id === chatId) return;
    setError("");
    setWatch(null);
    setTurns([]);
    setImages([]);
    try { await refresh(id); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }

  async function deleteChat(id: string) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`${url}?conversation=${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!res.ok) throw Error((await res.json()).error);
      seeded.current = true;
      onSeedConsumed?.();
      setWatch(null);
      await refresh(id === chatId ? undefined : chatId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Chat failed");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  async function renameChat(id: string, title: string) {
    const res = await fetch(url, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ conversationId: id, title }) });
    if (!res.ok) throw Error((await res.json()).error ?? "Rename failed");
    setConversations((list) => list.map((c) => (c.id === id ? { ...c, title } : c)));
  }

  async function addFiles(files: FileList | File[]) {
    const list = [...files].filter((f) => f.type.startsWith("image/"));
    if (!list.length) return;
    setError("");
    const room = MAX_IMAGES - images.length;
    if (room <= 0) { setError(zh ? `每条消息最多 ${MAX_IMAGES} 张图片。` : `Up to ${MAX_IMAGES} images per message.`); return; }
    if (list.length > room) setError(zh ? `每条消息最多 ${MAX_IMAGES} 张图片，多余的未添加。` : `Up to ${MAX_IMAGES} images per message; the rest were not added.`);
    for (const f of list.slice(0, room)) {
      try {
        const img = await prepareImage(f);
        if (mounted.current) setImages((prev) => (prev.length < MAX_IMAGES ? [...prev, img] : prev));
      } catch (e) {
        setError(e instanceof ImageInputError ? e.message : zh ? "无法读取图片。" : "Couldn't read the image.");
      }
    }
  }

  async function send(text: string, key = crypto.randomUUID() as string, retryImages: PreparedImage[] = []) {
    text = text.trim();
    const attach = retryImages.length ? retryImages : images;
    if (!text && attach.length) text = zh ? "请看这张图。" : "Please look at this image.";
    if (!text || lock.current || watch || disabled || !ready) return;
    if (CLEAR_COMMAND.test(text)) { if (chatId) void deleteChat(chatId); setInput(""); return; }
    lock.current = true;
    setBusy(true);
    setError("");
    setInput("");
    setImages([]);
    const previews = attach.map((i) => i.preview);
    setTurns((prev) => prev.some((t) => t.key === key) ? prev : [...prev, { key, text, done: false, previews, images: attach.map((i) => i.mediaType) }]);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, text, lang, options, ...(chatId && { conversationId: chatId }), ...(attach.length && { images: attach.map(({ mediaType, data }) => ({ mediaType, data })) }) }),
      });
      const data = await res.json();
      if (res.status === 409) {
        const rows = await refresh(chatId);
        if (rows.some((t) => t.key === key && !t.done)) { setWatch(key); return; }
      }
      if (!res.ok) throw Error(data.error ?? "Chat failed");
      const t = data.turn as Turn;
      if (mounted.current) {
        if (data.conversationId && data.conversationId !== chatRef.current) setChatId(data.conversationId);
        setTurns((prev) => prev.map((old) => (old.key === key ? { ...t, previews: old.previews } : old)));
        // The list's order and titles change as chats are used.
        void fetch(`${url}?conversation=${encodeURIComponent(data.conversationId ?? "new")}`, { cache: "no-store" })
          .then((r) => r.json()).then((d) => mounted.current && setConversations(d.conversations ?? [])).catch(() => {});
      }
      if (t.saved) {
        sessionStorage.setItem("qb:builderSaved:" + strategyId, t.saved);
        router.refresh();
      }
    } catch (e) {
      if (mounted.current) {
        setError(e instanceof Error ? e.message : "Chat failed");
        if (attach.length) setImages(attach);
        // Recover a committed turn if the response was lost. Keep the same key on retry.
        await refresh(chatRef.current).then((rows) => {
          if (!rows.some((t) => t.key === key)) setTurns([...rows, { key, text, done: false, previews, error: zh ? "发送失败" : "Send failed" }]);
        }).catch(() => {});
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
      if (previous && !previous.done && !previous.error && !previous.images?.length) void send(previous.text, previous.key);
      else if (!previous && seedPrompt) void send(seedPrompt, "creation");
    }
    // Initialization only. Later requests are explicit user actions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, disabled, seedPrompt, turns]);

  const sending = busy || !!watch;
  const canSend = ready && !sending && !disabled && (!!input.trim() || images.length > 0);
  const onPaste = (e: ClipboardEvent) => {
    const files = [...e.clipboardData.files].filter((f) => f.type.startsWith("image/"));
    if (files.length) { e.preventDefault(); void addFiles(files); }
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files.length) void addFiles(e.dataTransfer.files);
  };
  const imageUrl = (key: string, i: number) => `${url}/image?key=${encodeURIComponent(key)}&i=${i}`;

  const panel = (
    <div className={`relative flex min-h-0 flex-col gap-2 ${expanded ? "h-full" : "flex-1"} ${dragging ? "after:pointer-events-none after:absolute after:inset-0 after:rounded-xl after:border-2 after:border-dashed after:border-[var(--accent-line)] after:bg-[var(--accent-bg,rgba(25,150,112,0.06))]" : ""}`}
      onDragOver={(e) => { if ([...e.dataTransfer.types].includes("Files")) { e.preventDefault(); setDragging(true); } }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDragging(false); }}
      onDrop={onDrop}>
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1">
          <ChatSwitcher conversations={conversations} current={chatId} disabled={sending} zh={zh}
            onOpen={(id) => void openChat(id)} onNew={() => void openChat(null)} onDelete={(id) => void deleteChat(id)} onRename={renameChat} />
        </div>
        <button type="button" onClick={() => setExpanded(!expanded)} aria-pressed={expanded}
          title={expanded ? (zh ? "收起到侧栏（Esc）" : "Back to the side panel (Esc)") : (zh ? "展开对话" : "Expand chat")}
          aria-label={expanded ? (zh ? "收起对话" : "Collapse chat") : (zh ? "展开对话" : "Expand chat")}
          className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-ink-2 hover:bg-surface-alt hover:text-ink-1">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            {expanded
              ? <path d="M6.5 2.5v4h-4M9.5 13.5v-4h4M6.5 6.5L2 2M9.5 9.5L14 14" />
              : <path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5L9 7M2.5 13.5L7 9" />}
          </svg>
        </button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-0.5" aria-live="polite">
        {ready && !turns.length && (
          <div className="flex flex-col gap-2.5 pt-1">
            <p className="text-[13px] leading-[1.5] text-ink-2">
              {hasImplementation
                ? zh ? "已载入保存的策略。可以修改规则，或询问回测和模拟交易的表现。" : "Your saved strategy is loaded. Change a rule, or ask about its backtest and paper-trading results."
                : zh ? "描述交易规则。策略完成后会自动回测。" : "Describe your trading rules. The completed strategy will backtest automatically."}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {(hasImplementation
                ? zh ? ["解释这些规则", "最近一次回测为什么亏损？", "加一个 3% 止损"] : ["Explain these rules", "Why did the last backtest lose money?", "Add a 3% stop loss"]
                : zh ? ["RSI(14) 低于 30 买入，高于 70 卖出", "50/200 均线交叉做趋势", "加一个 3% 止损"] : ["Buy when RSI(14) < 30, sell above 70", "Trend-follow a 50/200 SMA cross", "Add a 3% stop loss"]
              ).map((label) => (
                <button key={label} type="button" disabled={sending || disabled} onClick={() => { setInput(label); box.current?.focus(); }}
                  className="min-h-[30px] rounded-full border border-line bg-surface px-3 text-[12px] text-ink-2 hover:border-ink-3 hover:text-ink-1">
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}
        {turns.map((t, i) => (
          <div key={t.key} className="flex flex-col gap-2 text-[13px]">
            <div className="flex max-w-[88%] flex-col items-end gap-1.5 self-end">
              {(t.previews?.length || t.images?.length) ? (
                <div className="flex flex-wrap justify-end gap-1.5">
                  {(t.previews?.length ? t.previews : (t.images ?? []).map((_, j) => imageUrl(t.key, j))).map((src, j) => (
                    <a key={j} href={t.previews?.length ? undefined : src} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-lg border border-line-hair">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={src} alt={zh ? `图片 ${j + 1}` : `Image ${j + 1}`} className="h-20 w-auto max-w-[160px] object-cover" />
                    </a>
                  ))}
                </div>
              ) : null}
              <p className="whitespace-pre-wrap rounded-2xl rounded-br-md bg-surface-alt px-3 py-2 leading-[1.5] text-ink-1">{t.text}</p>
            </div>
            {t.reply && <div className="text-ink-2 [&_strong]:text-ink-1"><ChatMarkdown text={t.reply} /></div>}
            {t.done && i === turns.length - 1 && t.suggestions?.length ? (
              <div className="flex flex-wrap gap-1.5">
                {t.suggestions.map((label, index) => (
                  <button key={index} type="button" disabled={sending || disabled} onClick={() => void send(label)}
                    className="min-h-[30px] rounded-full border border-line bg-surface px-3 text-left text-[12px] text-ink-2 hover:border-ink-3 hover:text-ink-1">
                    {label}
                  </button>
                ))}
              </div>
            ) : null}
            {t.result && (
              <p className="flex items-start gap-1.5 text-[12.5px] text-accent-ink">
                <svg width="13" height="13" viewBox="0 0 16 16" className="mt-[2px] shrink-0" aria-hidden="true"><path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
                <span>{zh ? "回测完成" : "Backtest complete"} · {t.result.market} · {t.result.timeframe}<br /><span className="text-ink-3">{t.result.startTime?.slice(0, 10)} – {t.result.endTime?.slice(0, 10)}</span>
                  {(t.result.requestedStartTime || t.result.requestedEndTime) && (
                    <span className="mt-0.5 block text-ink-2">
                      {[
                        t.result.requestedStartTime && (zh
                          ? `所选起始日为 ${t.result.requestedStartTime.slice(0, 10)}，但该市场的数据从 ${t.result.startTime?.slice(0, 10)} 开始。`
                          : `Requested from ${t.result.requestedStartTime.slice(0, 10)}; the market's data starts ${t.result.startTime?.slice(0, 10)}.`),
                        t.result.requestedEndTime && (zh
                          ? `所选结束日为 ${t.result.requestedEndTime.slice(0, 10)}，但数据只到 ${t.result.endTime?.slice(0, 10)}。`
                          : `Requested to ${t.result.requestedEndTime.slice(0, 10)}; data ends ${t.result.endTime?.slice(0, 10)}.`),
                      ].filter(Boolean).join(" ")}
                    </span>
                  )}
                </span>
              </p>
            )}
            {t.error && (
              <p role="alert" className="text-[12.5px] text-loss-ink">
                {t.saved && (zh ? "策略已保存。" : "Strategy saved. ")}
                {tr(t.error)}
              </p>
            )}
            {!sending && !t.done && i === turns.length - 1 && !t.images?.length && (
              <button type="button" className="self-start text-[12.5px] text-accent-ink hover:underline" onClick={() => void send(t.text, t.key)}>
                {zh ? "重试" : "Retry"}
              </button>
            )}
          </div>
        ))}
        {sending && (
          <p role="status" className="flex items-center gap-2 text-[12.5px] text-ink-3">
            <span className="inline-flex gap-0.5" aria-hidden="true">
              {[0, 1, 2].map((d) => <i key={d} className="h-1 w-1 animate-pulse rounded-full bg-current" style={{ animationDelay: `${d * 160}ms` }} />)}
            </span>
            {turns.at(-1)?.saved ? (zh ? "策略已保存，正在回测…" : "Strategy saved. Running backtest…") : (zh ? "正在思考…" : "Thinking…")}
          </p>
        )}
        {error && <p role="alert" className="text-[12.5px] text-loss-ink">{tr(error)}</p>}
        {!ready && error && <button type="button" onClick={() => void refresh().catch((e) => setError(e.message))}>{zh ? "重试" : "Retry"}</button>}
        <div ref={bottom} />
      </div>

      {/* One box: a soft neutral border that darkens a little on focus; the textarea draws no ring of its own. */}
      <div className="shrink-0 rounded-2xl border border-line-strong bg-surface shadow-[0_1px_3px_rgba(4,6,12,0.05)] transition-[border-color,box-shadow] focus-within:border-[var(--text-4)] focus-within:shadow-[0_2px_8px_rgba(4,6,12,0.07)]">
        {images.length > 0 && (
          <div className="flex flex-wrap gap-2 px-3 pt-3">
            {images.map((img, i) => (
              <div key={i} className="group relative">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={img.preview} alt={img.name} title={img.name} className="h-14 w-14 rounded-lg border border-line-hair object-cover" />
                <button type="button" onClick={() => setImages((prev) => prev.filter((_, j) => j !== i))} aria-label={zh ? `移除 ${img.name}` : `Remove ${img.name}`}
                  className="absolute -right-1.5 -top-1.5 grid h-5 w-5 place-items-center rounded-full border border-line bg-surface text-ink-2 shadow-sm hover:text-ink-1">
                  <svg width="8" height="8" viewBox="0 0 10 10" aria-hidden="true"><path d="M1.5 1.5l7 7M8.5 1.5l-7 7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
                </button>
              </div>
            ))}
          </div>
        )}
        <textarea
          ref={box}
          rows={1}
          aria-label={zh ? "策略消息" : "Strategy message"}
          className={`block ${expanded ? "max-h-[280px]" : "max-h-[200px]"} min-h-[38px] w-full resize-none border-0 bg-transparent px-3.5 pb-0.5 pt-2.5 text-[13.5px] leading-[1.5] text-ink-1 shadow-none outline-none ring-0 placeholder:text-ink-3 focus:outline-none focus-visible:outline-none`}
          maxLength={10000}
          placeholder={zh ? "描述规则、提出修改，或询问结果…" : "Describe a rule, request a change, or ask about results…"}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onPaste={onPaste}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(input); }
          }}
        />
        <div className="flex items-center justify-between px-1.5 pb-1.5">
          <input ref={file} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden
            onChange={(e) => { if (e.target.files) void addFiles(e.target.files); e.target.value = ""; }} />
          <button type="button" onClick={() => file.current?.click()} disabled={images.length >= MAX_IMAGES}
            title={zh ? "添加图片（也可以粘贴或拖入）" : "Add images (or paste / drop them)"} aria-label={zh ? "添加图片" : "Add images"}
            className="grid h-7 w-7 place-items-center rounded-full text-ink-2 hover:bg-surface-alt hover:text-ink-1 disabled:opacity-40">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
              <path d="M13.5 7.6l-5.3 5.3a3.2 3.2 0 01-4.6-4.5L9 3a2.1 2.1 0 013 3l-5.3 5.3a1.1 1.1 0 01-1.6-1.5L10 4.9" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <button type="button" onClick={() => void send(input)} disabled={!canSend} aria-label={zh ? "发送" : "Send"}
            className="grid h-7 w-7 place-items-center rounded-full bg-accent text-ink-1 transition-opacity hover:opacity-90 disabled:bg-surface-alt disabled:text-ink-3">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M8 13V3M3.5 7.5L8 3l4.5 4.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </button>
        </div>
      </div>
    </div>
  );

  if (!expanded) return panel;
  return (
    <>
      <div ref={anchor} className="flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-line px-4 py-8 text-center text-[12.5px] text-ink-3">
        <span>{zh ? "对话已在大窗口中打开。" : "The chat is open in the large view."}</span>
        <button type="button" onClick={() => setExpanded(false)} className="text-accent-ink hover:underline">{zh ? "在侧栏显示" : "Show it here"}</button>
      </div>
      {overlay && createPortal(
        <div className="fixed inset-0 z-[60] flex justify-end bg-[rgba(4,6,12,0.28)]" onMouseDown={(e) => { if (e.target === e.currentTarget) setExpanded(false); }}>
          <div role="dialog" aria-modal="true" aria-label={zh ? "AI 对话" : "AI chat"}
            className="flex h-full w-full flex-col border-line bg-surface pb-[max(12px,env(safe-area-inset-bottom))] pt-[env(safe-area-inset-top)] shadow-[0_0_40px_rgba(4,6,12,0.18)] md:w-[min(880px,94vw)] md:border-l">
            <div className="mx-auto flex min-h-0 w-full max-w-[780px] flex-1 flex-col px-4 pt-3">{panel}</div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

/** The open chat's title with a menu of the strategy's chats: switch, start, rename, delete. */
function ChatSwitcher({ conversations, current, disabled, zh, onOpen, onNew, onDelete, onRename }: {
  conversations: Conversation[];
  current: string | null;
  disabled: boolean;
  zh: boolean;
  onOpen: (id: string) => void;
  onNew: () => void;
  onDelete: (id: string) => void;
  onRename: (id: string, title: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [confirm, setConfirm] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) { setOpen(false); setEditing(null); setConfirm(null); } };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); setOpen(false); setEditing(null); setConfirm(null); } };
    document.addEventListener("mousedown", close);
    // Capture, so Escape closes this menu before it would close the expanded chat.
    document.addEventListener("keydown", esc, true);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc, true); };
  }, [open]);
  const title = conversations.find((c) => c.id === current)?.title ?? (zh ? "新对话" : "New chat");
  const when = (iso: string) => {
    const d = new Date(iso), now = new Date();
    return d.toDateString() === now.toDateString() ? d.toLocaleTimeString(zh ? "zh-CN" : undefined, { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString(zh ? "zh-CN" : undefined, { month: "short", day: "numeric" });
  };
  const save = async (id: string) => {
    const t = draft.trim();
    if (!t) return;
    try { await onRename(id, t); setEditing(null); setErr(null); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  };
  return (
    <div ref={ref} className="relative flex items-center gap-1">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="menu" title={title}
        className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-[12.5px] text-ink-1 hover:bg-surface-alt">
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" className="shrink-0 text-ink-3" aria-hidden="true"><path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" strokeLinejoin="round" /></svg>
        <span className="truncate">{title}</span>
        <svg width="9" height="9" viewBox="0 0 10 10" className={`shrink-0 text-ink-3 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden="true"><path d="M2 3.5l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" /></svg>
        {conversations.length > 1 && <span className="ml-auto shrink-0 text-[11px] tabular-nums text-ink-3">{conversations.length}</span>}
      </button>
      <button type="button" onClick={onNew} disabled={disabled || current === null} title={zh ? "新对话" : "New chat"} aria-label={zh ? "新对话" : "New chat"}
        className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-ink-2 hover:bg-surface-alt hover:text-ink-1 disabled:opacity-40">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><path d="M11.5 2.5l2 2-6.5 6.5H5v-2z M8 13.5h5.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open && (
        <div role="menu" className="absolute left-0 right-0 top-full z-30 mt-1 max-h-[320px] overflow-y-auto rounded-xl border border-line bg-surface py-1 text-[12.5px] shadow-[0_10px_28px_rgba(4,6,12,0.14)]">
          <button type="button" role="menuitem" disabled={disabled} onClick={() => { setOpen(false); onNew(); }} className="flex w-full items-center gap-2 px-3 py-2 text-left text-accent-ink hover:bg-surface-alt disabled:opacity-50">
            <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true"><path d="M6 1.5v9M1.5 6h9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
            {zh ? "新对话" : "New chat"}
          </button>
          {conversations.length > 0 && <div className="my-1 border-t border-line-hair" />}
          {conversations.map((c) => editing === c.id ? (
            <form key={c.id} className="flex items-center gap-1.5 px-2 py-1" onSubmit={(e) => { e.preventDefault(); void save(c.id); }}>
              <input autoFocus value={draft} maxLength={80} onFocus={(e) => e.currentTarget.select()} onChange={(e) => setDraft(e.target.value)} aria-label={zh ? "对话名称" : "Chat name"}
                className="h-7 min-w-0 flex-1 rounded-md border border-line bg-surface px-2 text-[12.5px] outline-none focus:border-[var(--accent-line)]" />
              <button type="submit" className="h-7 px-1.5 text-accent-ink">{zh ? "保存" : "Save"}</button>
            </form>
          ) : confirm === c.id ? (
            <div key={c.id} className="flex items-center gap-2 bg-surface-alt px-3 py-2">
              <span className="min-w-0 flex-1 truncate text-ink-2">{zh ? `删除“${c.title}”？` : `Delete “${c.title}”?`}</span>
              <button type="button" onClick={() => { setConfirm(null); setOpen(false); onDelete(c.id); }} className="text-loss">{zh ? "删除" : "Delete"}</button>
              <button type="button" onClick={() => setConfirm(null)} className="text-ink-2">{zh ? "取消" : "Cancel"}</button>
            </div>
          ) : (
            <div key={c.id} className={`group flex items-center gap-1 pl-3 pr-1.5 hover:bg-surface-alt ${c.id === current ? "bg-surface-alt" : ""}`}>
              <button type="button" role="menuitem" disabled={disabled && c.id !== current} onClick={() => { setOpen(false); onOpen(c.id); }} className="flex min-w-0 flex-1 items-baseline gap-2 py-2 text-left">
                <span className={`truncate ${c.id === current ? "text-ink-1" : "text-ink-2"}`}>{c.title}</span>
                <span className="ml-auto shrink-0 text-[11px] tabular-nums text-ink-3">{when(c.updatedAt)}</span>
              </button>
              <button type="button" onClick={() => { setDraft(c.title); setEditing(c.id); setErr(null); }} title={zh ? "重命名" : "Rename"} aria-label={zh ? `重命名 ${c.title}` : `Rename ${c.title}`}
                className="grid h-6 w-6 shrink-0 place-items-center rounded text-ink-3 opacity-0 hover:text-ink-1 group-hover:opacity-100 focus-visible:opacity-100">
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true"><path d="M10.8 2.7l2.5 2.5-8 8H2.8v-2.5l8-8z" strokeLinejoin="round" /></svg>
              </button>
              <button type="button" disabled={disabled} onClick={() => setConfirm(c.id)} title={zh ? "删除" : "Delete"} aria-label={zh ? `删除 ${c.title}` : `Delete ${c.title}`}
                className="grid h-6 w-6 shrink-0 place-items-center rounded text-ink-3 opacity-0 hover:text-[var(--red)] group-hover:opacity-100 focus-visible:opacity-100">
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true"><path d="M2.5 4.5h11M6.5 4.5V3h3v1.5M4 4.5l.7 9h6.6l.7-9" strokeLinejoin="round" strokeLinecap="round" /></svg>
              </button>
            </div>
          ))}
          {err && <p role="alert" className="px-3 py-1.5 text-loss">{err}</p>}
        </div>
      )}
    </div>
  );
}
