"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { GlobalNav } from "@/components/nav/GlobalNav";
import { TIMEFRAMES, INSTRUMENT_MAP } from "@/lib/market-data/types";
import type { EnrichedStrategy } from "@/lib/portfolio/types";
import { fmtSigned, fmtPct } from "@/components/portfolio/format";
import { useT } from "@/lib/i18n/I18nProvider";

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const m = Math.floor(diff / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d ago`;
  return new Date(iso).toLocaleDateString();
}

function StrategyIcon() {
  return (
    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[9px] border border-line bg-surface-alt">
      <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
        <rect x="1" y="11" width="3.5" height="8" rx="1" fill="var(--text-3)" opacity=".5" />
        <rect x="6.5" y="7" width="3.5" height="12" rx="1" fill="var(--text-3)" opacity=".7" />
        <rect x="12" y="2" width="3.5" height="17" rx="1" fill="var(--text-3)" />
      </svg>
    </div>
  );
}

/**
 * Trash affordance overlaid on a card. Hidden until the card is hovered or the
 * button itself is focused, so the list stays calm but stays keyboard-reachable.
 * A sibling of the card button, never a child — nested buttons are invalid HTML
 * and the click would bubble into "open this strategy".
 */
function DeleteIconButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="absolute right-3 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-ink-3 opacity-0 transition hover:bg-loss-bg hover:text-loss focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-loss group-hover:opacity-100"
    >
      <svg
        width="14"
        height="14"
        viewBox="0 0 14 14"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M2 3.5h10M5.5 3.5V2.5a1 1 0 0 1 1-1h1a1 1 0 0 1 1 1v1M3.5 3.5l.55 8.05a1 1 0 0 0 1 .95h3.9a1 1 0 0 0 1-.95L10.5 3.5M5.75 6v4M8.25 6v4" />
      </svg>
    </button>
  );
}

/**
 * Replaces the card in place while the user confirms. Deliberately not a modal:
 * the row stays where it was, so it is obvious which strategy is about to go.
 */
function DeleteConfirmCard({
  name,
  busy,
  t,
  onCancel,
  onConfirm,
}: {
  name: string;
  busy: boolean;
  t: (key: string) => string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div
      role="alertdialog"
      aria-label={t("strategies.delete.confirmTitle")}
      className="flex flex-wrap items-center justify-between gap-3 rounded-[11px] border-[1.5px] border-loss/50 bg-loss-bg p-[14px_16px] shadow-card"
    >
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-semibold text-ink-1">
          {t("strategies.delete.confirmTitle")}
        </div>
        <div className="mt-0.5 truncate text-[12px] font-semibold text-loss">{name}</div>
        <div className="mt-0.5 text-[11px] text-ink-2">{t("strategies.delete.confirmBody")}</div>
      </div>
      <div className="flex shrink-0 gap-2">
        <button
          type="button"
          autoFocus
          onClick={onCancel}
          disabled={busy}
          className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-xs font-semibold text-ink-2 transition hover:bg-surface-alt disabled:cursor-not-allowed disabled:opacity-50"
        >
          {t("strategies.create.cancel")}
        </button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={busy}
          className="rounded-md bg-loss px-3.5 py-1.5 text-xs font-semibold text-white transition hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy ? t("strategies.delete.deleting") : t("strategies.delete")}
        </button>
      </div>
    </div>
  );
}

/** Card for a launched strategy — solid border, green dot, shows live metrics. */
function LaunchedCard({
  s,
  onClick,
  onDelete,
  deleteLabel,
}: {
  s: EnrichedStrategy;
  onClick: () => void;
  onDelete: () => void;
  deleteLabel: string;
}) {
  const pnlPos = (s.pnlAbs ?? 0) >= 0;
  return (
    <div className="group relative">
      <button
        type="button"
        onClick={onClick}
        className="flex items-center justify-between w-full text-left border-[1.5px] border-[var(--green)] rounded-[11px] p-[14px_16px] shadow-card hover:shadow-card-hover hover:border-accent-border transition-all bg-surface"
      >
        <StrategyIcon />
        <div className="min-w-0 flex-1 ml-3">
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-[var(--green)] animate-soft-pulse shrink-0" />
            <span className="text-[13px] font-semibold text-ink-1">{s.name}</span>
            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-[var(--green)]/10 text-[var(--green)]">
              live
            </span>
          </div>
          <div className="text-[11px] text-ink-3 mt-0.5">
            {s.instrument} · {s.timeframe} · {s.nodes} nodes · {timeAgo(s.updatedAt)}
          </div>
          {(s.pnlAbs != null || s.roi != null) && (
            <div className="mt-1 flex gap-3 text-[11px] font-mono">
              {s.pnlAbs != null && (
                <span className={pnlPos ? "text-profit" : "text-loss"}>{fmtSigned(s.pnlAbs)}</span>
              )}
              {s.roi != null && (
                <span className={pnlPos ? "text-profit" : "text-loss"}>{fmtPct(s.roi)} ROI</span>
              )}
            </div>
          )}
        </div>
        <span className="shrink-0 text-ink-3 text-[15px] ml-3 transition-opacity group-hover:opacity-0">
          ›
        </span>
      </button>
      <DeleteIconButton label={deleteLabel} onClick={onDelete} />
    </div>
  );
}

/** Card for a testing/draft strategy — dashed border, source badge. */
function TestingCard({
  s,
  onClick,
  onDelete,
  deleteLabel,
}: {
  s: EnrichedStrategy;
  onClick: () => void;
  onDelete: () => void;
  deleteLabel: string;
}) {
  const badge = s.status === "draft" ? "draft" : (s.source ?? "testing");
  return (
    <div className="group relative">
      <button
        type="button"
        onClick={onClick}
        className="flex items-center justify-between w-full text-left border-[1.5px] border-dashed border-line-strong rounded-[11px] p-[14px_16px] shadow-card hover:shadow-card-hover hover:border-accent-border transition-all bg-surface"
      >
        <StrategyIcon />
        <div className="min-w-0 flex-1 ml-3">
          <div className="flex items-center gap-2">
            <span className="text-[13px] font-semibold text-ink-1">{s.name}</span>
            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-surface-alt text-ink-2">
              {badge}
            </span>
          </div>
          <div className="text-[11px] text-ink-3 mt-0.5">
            {s.instrument} · {s.timeframe} · {s.nodes} nodes · {timeAgo(s.updatedAt)}
          </div>
        </div>
        <span className="shrink-0 text-ink-3 text-[15px] ml-3 transition-opacity group-hover:opacity-0">
          ›
        </span>
      </button>
      <DeleteIconButton label={deleteLabel} onClick={onDelete} />
    </div>
  );
}

export default function StrategiesPage() {
  const t = useT();
  const router = useRouter();
  const [strategies, setStrategies] = useState<EnrichedStrategy[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [newTimeframe, setNewTimeframe] = useState<string>("1h");
  const [newInstrument, setNewInstrument] = useState("BTC-PERP");
  const [submitting, setSubmitting] = useState(false);
  const [activeTab, setActiveTab] = useState<"launched" | "testing">("testing");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Auto-open create form when ?create=1 is in URL; pre-fill instrument if provided
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("create") === "1") {
      setCreating(true);
    }
    const instrParam = params.get("instrument");
    if (instrParam && instrParam in INSTRUMENT_MAP) {
      setNewInstrument(instrParam);
    }
  }, []);

  // Initial fetch
  useEffect(() => {
    let cancel = false;
    fetch("/api/strategies")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.statusText))))
      .then((data) => {
        if (!cancel) setStrategies(Array.isArray(data) ? data : []);
      })
      .catch((e) => {
        if (!cancel) setError(e instanceof Error ? e.message : "Failed to load");
      });
    return () => {
      cancel = true;
    };
  }, []);

  // Escape backs out of a pending confirm — but not mid-request, where the
  // delete is already on its way to the server.
  useEffect(() => {
    if (confirmDeleteId == null || deletingId != null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setConfirmDeleteId(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirmDeleteId, deletingId]);

  const handleDelete = async (id: string) => {
    if (deletingId != null) return;
    setDeletingId(id);
    setError(null);
    try {
      const res = await fetch(`/api/strategies/${id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error ?? `Failed to delete (${res.status})`);
        return;
      }
      // Drop it locally rather than refetching — the server has already
      // cascaded its runs, trades and paper sessions away.
      setStrategies((prev) => (prev ?? []).filter((s) => s.id !== id));
      setConfirmDeleteId(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Network error");
    } finally {
      setDeletingId(null);
    }
  };

  const resetCreateForm = () => {
    setCreating(false);
    setNewName("");
    setNewTimeframe("1h");
    setNewInstrument("BTC-PERP");
  };

  const submit = async () => {
    if (!newName.trim() || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/strategies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: newName.trim(),
          nodes: [],
          edges: [],
          timeframe: newTimeframe,
          instrument: newInstrument,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Failed to create");
        setSubmitting(false);
        return;
      }
      resetCreateForm();
      router.push(`/strategies/${data.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Network error");
      setSubmitting(false);
    }
  };

  // Real classification
  const launched = (strategies ?? []).filter((s) => s.status === "launched");
  const testing = (strategies ?? []).filter((s) => s.status === "testing" || s.status === "draft");

  return (
    <>
      <GlobalNav active="strategies" />
      <main className="min-h-screen bg-[var(--bg)] py-10">
        <div className="mx-auto w-full max-w-[760px] px-6">
          {/* Heading */}
          <div className="mb-5 flex items-end justify-between">
            <div>
              <h1 className="text-[22px] font-extrabold tracking-tight text-ink-1">
                {t("strategies.title")}
              </h1>
              <p className="mt-0.5 text-xs text-ink-2">
                {strategies == null
                  ? t("portfolio.loading")
                  : `${strategies.length} ${strategies.length === 1 ? "strategy" : "strategies"} · sorted by recent`}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setCreating(true)}
              className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3.5 py-1.5 text-xs font-semibold text-white shadow-[0_1px_4px_rgba(124,58,237,0.25)] transition hover:brightness-95"
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 14 14"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              >
                <path d="M7 2v10M2 7h10" />
              </svg>
              {t("strategies.newStrategy")}
            </button>
          </div>

          {/* Create form */}
          {creating && (
            <div className="mb-4 animate-fade-in rounded-[11px] border-[1.5px] border-accent-border bg-surface p-4 shadow-[0_4px_16px_rgba(124,58,237,0.08)]">
              <div className="mb-2.5 text-xs font-semibold text-ink-1">
                {t("strategies.create.title")}
              </div>
              <div className="flex gap-2 flex-wrap">
                <input
                  autoFocus
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") submit();
                    if (e.key === "Escape") resetCreateForm();
                  }}
                  placeholder={t("strategies.create.placeholder")}
                  disabled={submitting}
                  className="flex-1 min-w-[140px] rounded-md border-[1.5px] border-line-strong bg-surface-alt px-2.5 py-1.5 text-xs text-ink-1 outline-none transition-colors focus:border-accent"
                />
                <select
                  value={newTimeframe}
                  onChange={(e) => setNewTimeframe(e.target.value)}
                  disabled={submitting}
                  className="rounded-md border border-line-strong bg-surface px-2 py-1.5 text-[12px] text-ink-1 outline-none transition-colors focus:border-accent"
                >
                  {TIMEFRAMES.map((tf) => (
                    <option key={tf} value={tf}>
                      {tf}
                    </option>
                  ))}
                </select>
                <select
                  value={newInstrument}
                  onChange={(e) => setNewInstrument(e.target.value)}
                  disabled={submitting}
                  className="rounded-md border border-line-strong bg-surface px-2 py-1.5 text-[12px] text-ink-1 outline-none transition-colors focus:border-accent"
                >
                  {Object.keys(INSTRUMENT_MAP).map((instr) => (
                    <option key={instr} value={instr}>
                      {instr}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={resetCreateForm}
                  className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-xs font-semibold text-ink-2 hover:bg-surface-alt"
                >
                  {t("strategies.create.cancel")}
                </button>
                <button
                  type="button"
                  onClick={submit}
                  disabled={!newName.trim() || submitting}
                  className="rounded-md bg-accent px-3.5 py-1.5 text-xs font-semibold text-white shadow-[0_1px_4px_rgba(124,58,237,0.25)] transition hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {submitting ? "Creating…" : t("strategies.create.create")}
                </button>
              </div>
            </div>
          )}

          {/* Error */}
          {error && (
            <div className="mb-2.5 rounded-md border border-loss/30 bg-loss-bg px-3 py-2 text-xs text-loss">
              {error}
            </div>
          )}

          {/* Tab bar */}
          <div className="flex border-b border-line mb-5 gap-6">
            {(
              [
                { key: "launched", label: t("strategies.launched"), count: launched.length },
                { key: "testing", label: t("strategies.testing"), count: testing.length },
              ] as const
            ).map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setActiveTab(tab.key)}
                className={`flex items-center gap-1.5 text-[13px] transition-colors ${
                  activeTab === tab.key
                    ? "border-b-2 border-accent text-ink-1 font-semibold pb-2"
                    : "text-ink-2 pb-2 hover:text-ink-1"
                }`}
              >
                {tab.label}
                <span className="px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-surface-alt text-ink-3">
                  {tab.count}
                </span>
              </button>
            ))}
          </div>

          {/* Launched tab */}
          {activeTab === "launched" && (
            <>
              {strategies !== null && launched.length === 0 ? (
                <div className="rounded-[11px] border border-line bg-surface px-6 py-10 text-center">
                  <div className="text-sm font-semibold text-ink-1 mb-1">
                    {t("strategies.emptyLaunched")}
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {launched.map((s) =>
                    confirmDeleteId === s.id ? (
                      <DeleteConfirmCard
                        key={s.id}
                        name={s.name}
                        busy={deletingId === s.id}
                        t={t}
                        onCancel={() => setConfirmDeleteId(null)}
                        onConfirm={() => handleDelete(s.id)}
                      />
                    ) : (
                      <LaunchedCard
                        key={s.id}
                        s={s}
                        onClick={() => router.push(`/strategies/${s.id}`)}
                        onDelete={() => setConfirmDeleteId(s.id)}
                        deleteLabel={t("strategies.delete.aria")}
                      />
                    ),
                  )}
                </div>
              )}
            </>
          )}

          {/* Testing tab */}
          {activeTab === "testing" && (
            <>
              {/* Empty state */}
              {strategies != null && testing.length === 0 && (
                <div className="rounded-[11px] border border-line bg-surface px-6 py-10 text-center">
                  <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-[9px] border border-accent-border bg-accent-bg text-accent">
                    <svg
                      width="18"
                      height="18"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <rect x="3" y="3" width="7" height="7" rx="1" />
                      <rect x="14" y="3" width="7" height="7" rx="1" />
                      <rect x="3" y="14" width="7" height="7" rx="1" />
                      <rect x="14" y="14" width="7" height="7" rx="1" />
                    </svg>
                  </div>
                  <div className="text-sm font-semibold text-ink-1">No strategies yet</div>
                  <div className="mt-1 text-xs text-ink-2">
                    Click <span className="font-semibold">{t("strategies.newStrategy")}</span> to
                    create your first one.
                  </div>
                </div>
              )}

              {/* Strategy cards */}
              <div className="flex flex-col gap-1.5">
                {testing.map((s) =>
                  confirmDeleteId === s.id ? (
                    <DeleteConfirmCard
                      key={s.id}
                      name={s.name}
                      busy={deletingId === s.id}
                      t={t}
                      onCancel={() => setConfirmDeleteId(null)}
                      onConfirm={() => handleDelete(s.id)}
                    />
                  ) : (
                    <TestingCard
                      key={s.id}
                      s={s}
                      onClick={() => router.push(`/strategies/${s.id}`)}
                      onDelete={() => setConfirmDeleteId(s.id)}
                      deleteLabel={t("strategies.delete.aria")}
                    />
                  ),
                )}
              </div>
            </>
          )}
        </div>
      </main>
    </>
  );
}
