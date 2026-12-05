"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useUITranslation } from "@/lib/i18n/I18nProvider";
import type { EnrichedStrategy } from "@/lib/portfolio/types";
import { StrategyTable } from "@/components/portfolio/StrategyTable";
import { stageOf, scopeOf, returnOf, type Stage } from "@/components/portfolio/stage";
import { useNewStrategy } from "@/components/new-strategy/NewStrategyProvider";
import Link from "next/link";
import { ImportCodeDialog } from "@/components/strategy/ShareCodeDialogs";

type StageTab = "All" | Stage;
type SortKey = "edited" | "return" | "sharpe" | "drawdown";

export default function StrategiesPage() {
  const tr = useUITranslation();
  const { openNewStrategy } = useNewStrategy();
  const [strategies, setStrategies] = useState<EnrichedStrategy[] | null>(null);
  const [trashed, setTrashed] = useState<EnrichedStrategy[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<StageTab>("All");
  const [scope, setScope] = useState<"all" | "Single market" | "Portfolio">("all");
  const [sort, setSort] = useState<SortKey>("edited");
  const [showTrash, setShowTrash] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  const loadAll = useCallback(async () => {
    const [live, deleted] = await Promise.all([
      fetch("/api/strategies").then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.statusText)))),
      fetch("/api/strategies?deleted=1").then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.statusText)))),
    ]);
    setStrategies(Array.isArray(live) ? live : []);
    setTrashed(Array.isArray(deleted) ? deleted : []);
  }, []);

  useEffect(() => {
    loadAll().catch((e) => setError(e instanceof Error ? e.message : "Failed to load"));
    // Deep links: ?create=1[&instrument=BTC-PERP] opens the dialog, ?stage=Paper filters.
    const params = new URLSearchParams(window.location.search);
    if (params.get("create") === "1") openNewStrategy({ market: params.get("instrument") ?? undefined });
    const stage = params.get("stage");
    if (stage === "Draft" || stage === "Backtested" || stage === "Paper" || stage === "Live") setTab(stage);
    if (params.get("view") === "deleted") setShowTrash(true);
  }, [loadAll, openNewStrategy]);

  useEffect(() => {
    if (!confirmId || busyId) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setConfirmId(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirmId, busyId]);

  const act = async (id: string, url: string, method: string) => {
    if (busyId) return;
    setBusyId(id);
    setError(null);
    try {
      const res = await fetch(url, { method });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        setError(d.error ?? `Request failed (${res.status})`);
        return;
      }
      setConfirmId(null);
      await loadAll();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Network error");
    } finally {
      setBusyId(null);
    }
  };

  const all = useMemo(() => strategies ?? [], [strategies]);
  const counts: Record<StageTab, number> = { All: all.length, Draft: 0, Backtested: 0, Paper: 0, Live: 0 };
  for (const s of all) counts[stageOf(s)] += 1;

  const rows = useMemo(() => {
    const filtered = all.filter((s) => (tab === "All" || stageOf(s) === tab) && (scope === "all" || scopeOf(s) === scope));
    const val = (s: EnrichedStrategy) =>
      sort === "return" ? returnOf(s) ?? -Infinity : sort === "sharpe" ? s.oos?.oosSharpe ?? s.sharpe ?? -Infinity : sort === "drawdown" ? -(s.maxDd || 0) : new Date(s.updatedAt).getTime();
    return [...filtered].sort((a, b) => val(b) - val(a));
  }, [all, tab, scope, sort]);

  const rowAction = (s: EnrichedStrategy) =>
    confirmId === s.id ? (
      <span className="inline-flex items-center gap-1.5">
        <span className="text-[12px] text-ink-2">{tr("Delete?")}</span>
        <button type="button" disabled={busyId === s.id} onClick={() => void act(s.id, `/api/strategies/${s.id}`, "DELETE")} className="h-7 rounded-md bg-loss-mark px-2.5 text-[12px] text-white disabled:opacity-50">{tr(busyId === s.id ? "Deleting…" : "Delete")}</button>
        <button type="button" onClick={() => setConfirmId(null)} className="hl-btn-secondary h-7 px-2.5 text-[12px]">{tr("Cancel")}</button>
      </span>
    ) : (
      <span className="inline-flex items-center gap-1.5">
        <Link href={`/strategies/${s.id}`} className="hl-btn-outline inline-flex h-7 items-center px-2.5 text-[12px]">{tr(s.status === "draft" ? "Run backtest" : "Open")}</Link>
        <button type="button" aria-label={tr("Delete {name}", { name: s.name })} onClick={() => setConfirmId(s.id)} className="flex h-7 w-7 items-center justify-center rounded-md text-ink-3 hover:bg-loss-bg hover:text-loss">
          <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true"><path d="M2 3.5h10M5.5 3.5V2.5h3v1M3.5 3.5l.6 8h5.8l.6-8" /></svg>
        </button>
      </span>
    );

  return (
    <main className="desk-page flex flex-col gap-4">
      <div className="hidden flex-wrap items-end justify-between gap-3 md:flex">
        <div>
          <h1 className="desk-title">{tr("Strategies")}</h1>
          <p className="mt-1 text-[12.5px] text-ink-2">{tr("Every strategy moves through the same stages: Draft → Backtested → Paper → Live.")}</p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => setImporting(true)} className="h-8 rounded-md border border-line px-3 text-[12.5px] text-ink-1 hover:bg-surface-alt">{tr("Import code")}</button>
          <button type="button" onClick={() => openNewStrategy()} className="desk-button">{tr("New strategy")}</button>
        </div>
      </div>
      {importing && <ImportCodeDialog onClose={() => setImporting(false)} />}

      {showTrash ? (
        <>
          <div className="flex items-center gap-3">
            <button type="button" onClick={() => setShowTrash(false)} className="text-[12.5px] text-accent-ink">← {tr("All strategies")}</button>
            <span className="text-[13px]">{tr("Recently deleted")}</span>
          </div>
          <section className="overflow-hidden rounded-lg bg-surface">
            {(trashed ?? []).length === 0 && <p className="p-10 text-center text-ink-3">{tr("Nothing in Recently deleted.")}</p>}
            {(trashed ?? []).map((s) => (
              <div key={s.id} className="hl-row flex flex-wrap items-center justify-between gap-3 border-b border-line-hair px-4 py-3 last:border-0">
                <div className="min-w-0">
                  <div className="text-[13px]">{s.name}</div>
                  <div className="text-[12px] text-ink-3">{tr("Deleted {d}", { d: s.deletedAt ? new Date(s.deletedAt).toLocaleDateString() : "—" })}</div>
                </div>
                {confirmId === s.id ? (
                  <span className="flex items-center gap-1.5 text-[12px]">
                    <span className="text-ink-2">{tr("Delete forever? Runs and sessions go too.")}</span>
                    <button type="button" disabled={busyId === s.id} onClick={() => void act(s.id, `/api/strategies/${s.id}?permanent=1`, "DELETE")} className="h-7 rounded-md bg-loss-mark px-2.5 text-white disabled:opacity-50">{tr("Delete forever")}</button>
                    <button type="button" onClick={() => setConfirmId(null)} className="hl-btn-secondary h-7 px-2.5 text-[12px]">{tr("Cancel")}</button>
                  </span>
                ) : (
                  <span className="flex gap-1.5">
                    <button type="button" disabled={busyId === s.id} onClick={() => void act(s.id, `/api/strategies/${s.id}/restore`, "POST")} className="hl-btn-primary h-7 px-3 text-[12px]">{tr("Restore")}</button>
                    <button type="button" onClick={() => setConfirmId(s.id)} className="hl-btn-secondary h-7 px-3 text-[12px]">{tr("Delete forever")}</button>
                  </span>
                )}
              </div>
            ))}
          </section>
        </>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <div role="tablist" aria-label={tr("Stage")} className="qb-no-scrollbar flex max-w-full gap-0.5 overflow-x-auto rounded-lg bg-secondary p-[3px]">
              {(["All", "Draft", "Backtested", "Paper", "Live"] as const).map((s) => (
                <button key={s} type="button" role="tab" aria-selected={tab === s} onClick={() => setTab(s)} className="desk-range flex items-center gap-1.5 text-[12.5px]">
                  {tr(s)}<span className="text-[11px] text-ink-3">{counts[s]}</span>
                </button>
              ))}
            </div>
            <label className="hidden items-center gap-1.5 text-[12px] text-ink-2 md:flex">
              {tr("Scope")}
              <select value={scope} onChange={(e) => setScope(e.target.value as typeof scope)} className="hl-input h-[30px] text-[12.5px]">
                <option value="all">{tr("All")}</option>
                <option value="Single market">{tr("Single market")}</option>
                <option value="Portfolio">{tr("Multi-market portfolio")}</option>
              </select>
            </label>
            <label className="flex items-center gap-1.5 text-[12px] text-ink-2 md:ml-auto">
              {tr("Sort")}
              <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)} className="hl-input h-[30px] text-[12.5px]">
                <option value="edited">{tr("Last edited")}</option>
                <option value="return">{tr("Return")}</option>
                <option value="sharpe">{tr("Out-of-sample Sharpe")}</option>
                <option value="drawdown">{tr("Smallest drawdown")}</option>
              </select>
            </label>
          </div>

          {error && <div role="alert" className="rounded-lg bg-loss-bg px-3 py-2 text-[12.5px] text-loss-ink">{tr(error)}</div>}

          <section aria-label={tr("Strategy list")} className="overflow-hidden rounded-lg bg-surface">
            {strategies == null ? (
              <p className="p-10 text-center text-ink-3">{tr("Loading…")}</p>
            ) : rows.length === 0 ? (
              <div className="flex flex-col items-center gap-3 p-10 text-center text-ink-3">
                {tr(all.length === 0 ? "No strategies yet." : "No strategies at this stage yet.")}
                {all.length === 0 && <button type="button" onClick={() => openNewStrategy()} className="desk-button">{tr("New strategy")}</button>}
              </div>
            ) : (
              <StrategyTable rows={rows} action={rowAction} />
            )}
          </section>
          <button type="button" onClick={() => setShowTrash(true)} className="self-start text-[12px] text-ink-2 hover:text-ink-1">
            {tr("Recently deleted ({n})", { n: trashed?.length ?? 0 })}
          </button>
        </>
      )}
    </main>
  );
}
