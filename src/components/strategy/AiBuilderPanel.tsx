"use client";

import { useLang, useUITranslation } from "@/lib/i18n/I18nProvider";
import { useEffect, useRef, useState } from "react";
import type { StrategyGraph } from "@/lib/strategy/graphTypes";
import type {
  AIBuilderConversation,
  AIBuilderMessage,
} from "@/types/ai-builder";
import {
  EMPTY_DRAFT,
  mergeDraftUpdate,
  normalizeDraft,
  isDraftReady,
  requiredMissingCount,
} from "@/lib/ai/ai-builder-state";
import { graphToStrategyDraft } from "@/lib/ai/graph-to-draft";

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

type AiBuilderPanelProps = {
  strategyId?: string;
  open: boolean;
  onClose: () => void;
  onPython: (code:string)=>void;
  onDraft: (graph: StrategyGraph) => void;
  onError: (message: string) => void;
  canvasGraph?: StrategyGraph;
  /** First prompt to send automatically (from the New strategy dialog). */
  seedPrompt?: string | null;
  onSeedConsumed?: () => void;
  /** A generated graph waiting for the user's decision. */
  pendingDraft?: StrategyGraph | null;
  applyingDraft?: boolean;
  onApplyDraft?: () => void;
  onDiscardDraft?: () => void;
  placeholder?: string;
};

// ---------------------------------------------------------------------------
// Welcome message — static UI element, never sent to the LLM
// ---------------------------------------------------------------------------

const WELCOME: AIBuilderMessage = {
  id: "welcome",
  role: "assistant",
  content:
    "Hi! I'm your strategy-building assistant.\n\nTell me what trading idea you have in mind — even a rough one — and I'll guide you through defining it step by step.",
  timestamp: 0,
  quickReplies: ["BTC breakout strategy", "RSI mean reversion on ETH", "I'll describe it myself"],
};

// ---------------------------------------------------------------------------
// Initial conversation state
// ---------------------------------------------------------------------------

function createInitialConversation(): AIBuilderConversation {
  return {
    id: crypto.randomUUID(),
    status: "idle",
    intent: "unknown",
    messages: [],
    draft: { ...EMPTY_DRAFT },
  };
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function AiBuilderPanel({
  strategyId, open, onClose, onDraft, onPython, onError, canvasGraph,
  seedPrompt, onSeedConsumed, pendingDraft, applyingDraft, onApplyDraft, onDiscardDraft, placeholder,
}: AiBuilderPanelProps) {
  const tr = useUITranslation();
  const { lang } = useLang();
  const [conversation, setConversation] = useState<AIBuilderConversation>(createInitialConversation);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const importedGraph = useRef<string | null>(null);

  // Auto-scroll to latest message
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [conversation.messages.length, isLoading]);

  // Focus input when panel opens
  useEffect(() => {
    if (open) {
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [open]);

  // Revision-mode init: when the panel opens with a non-empty canvas, seed the
  // draft from the existing graph and skip straight to revision mode.
  useEffect(() => {
    if (!open) {
      return;
    }
    const revision=JSON.stringify(canvasGraph??null);
    if(revision===importedGraph.current)return;
    importedGraph.current=revision;
    if (!canvasGraph?.nodes.length){setConversation(createInitialConversation());return;}

    const importedDraft = graphToStrategyDraft(canvasGraph);
    const revisionWelcome: AIBuilderMessage = {
      id: "revision-welcome",
      role: "assistant",
      content:
        "I've loaded your current strategy from the canvas.\n\nWhat would you like to change? For example:\n• Adjust stop loss or take profit\n• Switch to a different indicator\n• Add or remove a filter\n• Explain what this strategy does",
      timestamp: Date.now(),
      quickReplies: ["Adjust stop loss", "Change entry indicator", "Add volume filter", "Explain my strategy"],
    };

    setConversation((prev) => ({
      ...prev,
      status: "revising",
      draft: importedDraft,
      messages: [revisionWelcome],
    }));
  }, [open, canvasGraph]);

  const sendMessage = async (content: string) => {
    const trimmed = content.trim();
    if (!trimmed || isLoading) return;

    const userMessage: AIBuilderMessage = {
      id: crypto.randomUUID(),
      role: "user",
      content: trimmed,
      timestamp: Date.now(),
    };

    // Capture current state synchronously before any async gap
    const messagesWithUser = [...conversation.messages, userMessage];
    const currentDraft = conversation.draft;

    setConversation((prev) => ({
      ...prev,
      status: prev.status === "idle" ? "collecting_requirements" : prev.status,
      messages: messagesWithUser,
    }));
    setInput("");
    setApiError(null);
    setIsLoading(true);

    // Reset textarea height
    if (inputRef.current) {
      inputRef.current.style.height = "auto";
    }

    try {
      const res = await fetch("/api/ai/builder/message", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lang, strategyId, messages: messagesWithUser, currentDraft, canvasContext: canvasGraph }),
      });

      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        const msg = data.error ?? `Request failed (${res.status})`;
        setApiError(msg);
        onError(msg);
        return;
      }

      const {
        message,
        quickReplies,
        draftUpdate,
        missingFields,
        conversationStatus,
      } = data;

      const assistantMessage: AIBuilderMessage = {
        id: crypto.randomUUID(),
        role: "assistant",
        content: typeof message === "string" ? message : "Something went wrong — please try again.",
        timestamp: Date.now(),
        quickReplies: Array.isArray(quickReplies) ? quickReplies : undefined,
      };

      // Merge LLM's draft update and normalize to guard against malformed arrays
      const updatedDraft = normalizeDraft(mergeDraftUpdate(currentDraft, {
        ...draftUpdate,
        missingFields: Array.isArray(missingFields) ? missingFields : currentDraft.missingFields,
      }));

      setConversation((prev) => ({
        ...prev,
        // Preserve "revising" — the server validator never emits it, so the
        // server value would always clobber the client's revision state.
        status: prev.status === "revising"
          ? "revising"
          : (conversationStatus ?? "collecting_requirements"),
        messages: [...prev.messages, assistantMessage],
        draft: updatedDraft,
      }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Network or unexpected error";
      setApiError(msg);
      onError(msg);
    } finally {
      setIsLoading(false);
    }
  };

  // Send the seed prompt once, after revision-mode init has settled.
  const seedSentRef = useRef(false);
  useEffect(() => {
    if (!open || !seedPrompt || seedSentRef.current || isLoading) return;
    seedSentRef.current = true;
    onSeedConsumed?.();
    void sendMessage(seedPrompt);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, seedPrompt]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage(input);
    }
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setInput(e.target.value);
    e.target.style.height = "auto";
    e.target.style.height = `${Math.min(e.target.scrollHeight, 120)}px`;
  };

  // Draft structural completeness is the authoritative gate — the generate-graph
  // route re-validates it server-side anyway, so enabling on isDraftReady can
  // never produce an invalid graph. The LLM's nextAction must NOT be a required
  // condition: in revision mode (draft imported complete from the canvas) and
  // whenever the LLM lags on emitting "ready_to_generate", the draft can be
  // fully complete while nextAction is still "ask_clarification" — which
  // previously left the button permanently disabled despite a ready draft.
  const canGenerate = isDraftReady(conversation.draft);

  const handleGenerateGraph = async (format:"graph"|"python") => {
    if (!canGenerate || isGenerating) return;

    setApiError(null);
    setIsGenerating(true);

    try {
      const res = await fetch("/api/ai/builder/generate-graph", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ strategyId, format, draft: conversation.draft }),
      });

      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        const msg = data.error ?? `Generate failed (${res.status})`;
        const details: string[] = Array.isArray(data.details) ? data.details : [];
        setApiError(details.length ? `${msg}: ${details.join("; ")}` : msg);
        return;
      }

      if(format==="python"){onPython(data.pythonCode);onClose();return;}
      const { graph } = data as { graph: unknown; warnings: string[] };
      if (!graph || typeof graph !== "object") {
        setApiError("Server returned an invalid graph.");
        return;
      }

      setConversation((prev) => ({ ...prev, status: "graph_generated" }));
      onDraft(graph as Parameters<typeof onDraft>[0]);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unexpected error during generation";
      setApiError(msg);
    } finally {
      setIsGenerating(false);
    }
  };

  const missingCount = requiredMissingCount(conversation.draft.missingFields);
  const lastAssistantId = [...conversation.messages].reverse().find((m) => m.role === "assistant")?.id;
  const chips = (conversation.messages.length === 0 ? WELCOME.quickReplies : conversation.messages.find((m) => m.id === lastAssistantId)?.quickReplies) ?? [];
  const draftNodes = pendingDraft?.nodes.length ?? 0;
  const draftEdges = pendingDraft?.edges.length ?? 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5" style={{ display: open ? undefined : "none" }}>
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto">
        {conversation.messages.length === 0 && <MessageBubble message={WELCOME} />}
        {conversation.messages.map((msg) => <MessageBubble key={msg.id} message={msg} />)}

        {isLoading && (
          <div className="flex items-center gap-1.5 py-1" aria-label={tr("Thinking")}>
            {[0, 150, 300].map((d) => (
              <span key={d} className="block h-1.5 w-1.5 rounded-full bg-ink-4" style={{ animation: "bounce 1s ease-in-out infinite", animationDelay: `${d}ms` }} />
            ))}
          </div>
        )}

        {pendingDraft ? (
          <div className="flex flex-col gap-1.5 rounded-lg border border-accent-border bg-[#f3fcfa] px-3 py-2.5">
            <div className="flex justify-between text-[12px]">
              <span className="text-accent-ink">{tr("Proposed change")}</span>
              <span className="text-ink-3">{tr("{n} nodes · {e} links", { n: draftNodes, e: draftEdges })}</span>
            </div>
            {graphToStrategyDraft(pendingDraft).entryConditions.slice(0, 3).map((c, i) => (
              <div key={`e${i}`} className="flex justify-between gap-2.5 text-[12.5px]"><span className="shrink-0 text-profit">+ {tr("Entry")}</span><span className="text-right">{c.description}</span></div>
            ))}
            {graphToStrategyDraft(pendingDraft).exitConditions.slice(0, 3).map((c, i) => (
              <div key={`x${i}`} className="flex justify-between gap-2.5 text-[12.5px]"><span className="shrink-0 text-profit">+ {tr("Exit")}</span><span className="text-right">{c.description}</span></div>
            ))}
          </div>
        ) : (conversation.status !== "idle" && canGenerate) ? (
          <div className="flex flex-col gap-1.5 rounded-lg border border-accent-border bg-[#f3fcfa] px-3 py-2.5">
            <div className="flex justify-between text-[12px]">
              <span className="text-accent-ink">{tr("Draft ready")}</span>
              <span className="text-ink-3">{tr("{n} entry · {m} exit rules", { n: conversation.draft.entryConditions.length, m: conversation.draft.exitConditions.length })}</span>
            </div>
            {[...conversation.draft.entryConditions.map((c) => ["Entry", c.description]), ...conversation.draft.exitConditions.map((c) => ["Exit", c.description])].slice(0, 5).map(([k, d], i) => (
              <div key={i} className="flex justify-between gap-2.5 text-[12.5px]"><span className="shrink-0 text-profit">+ {tr(k)}</span><span className="text-right">{d}</span></div>
            ))}
          </div>
        ) : conversation.status !== "idle" && missingCount > 0 ? (
          <div className="text-[12px] text-ink-3">{tr("{count} required left", { count: missingCount })}</div>
        ) : null}

        {apiError && <div className="rounded-lg bg-loss-bg px-3 py-2 text-[12px] text-loss-ink">{tr(apiError)}</div>}
        <div ref={messagesEndRef} />
      </div>

      {pendingDraft ? (
        <div className="grid shrink-0 grid-cols-2 gap-2">
          <button type="button" onClick={onApplyDraft} disabled={applyingDraft} className="hl-btn-primary h-9">{tr(applyingDraft ? "Applying…" : "Apply")}</button>
          <button type="button" onClick={onDiscardDraft} disabled={applyingDraft} className="hl-btn-secondary h-9">{tr("Discard")}</button>
        </div>
      ) : canGenerate && conversation.status !== "idle" ? (
        <div className="grid shrink-0 grid-cols-2 gap-2">
          <button type="button" onClick={() => handleGenerateGraph("graph")} disabled={isGenerating} className="hl-btn-primary h-9">{tr(isGenerating ? "Building…" : "Build as graph")}</button>
          <button type="button" onClick={() => handleGenerateGraph("python")} disabled={isGenerating} className="hl-btn-secondary h-9">{tr("Build as Python")}</button>
        </div>
      ) : null}

      <label className="flex shrink-0 flex-col gap-1.5 text-[12px] text-ink-3">
        {tr("Ask the AI builder")}
        <textarea
          ref={inputRef}
          value={input}
          onChange={handleInputChange}
          onKeyDown={handleKeyDown}
          placeholder={tr(placeholder ?? "Describe a rule, e.g. only trade when funding is negative")}
          rows={3}
          disabled={isLoading}
          className="resize-none rounded-lg border border-line-strong bg-surface p-2.5 text-[12.5px] text-ink-1 outline-none placeholder:text-ink-3 focus:border-accent-line disabled:opacity-60"
          style={{ maxHeight: 120 }}
        />
      </label>
      {chips.length > 0 && (
        <div className="flex shrink-0 flex-wrap gap-1.5">
          {chips.slice(0, 4).map((reply) => (
            <button key={reply} type="button" onClick={() => sendMessage(tr(reply))} disabled={isLoading} className="h-[26px] rounded-md bg-[var(--bg)] px-2.5 text-[12px] text-ink-2 hover:bg-secondary disabled:opacity-50">
              {tr(reply)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// MessageBubble
// ---------------------------------------------------------------------------

function MessageBubble({ message }: { message: AIBuilderMessage }) {
  const tr = useUITranslation();
  const isUser = message.role === "user";
  if (isUser) {
    return (
      <div className="max-w-[86%] self-end whitespace-pre-wrap rounded-lg bg-secondary px-[11px] py-[9px] text-[12.5px] leading-[1.5]">
        {message.content}
      </div>
    );
  }
  return <div className="max-w-[94%] whitespace-pre-wrap text-[12.5px] leading-[1.55] text-ink-2">{tr(message.content)}</div>;
}
