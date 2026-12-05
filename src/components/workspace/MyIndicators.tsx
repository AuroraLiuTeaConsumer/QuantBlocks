"use client";

/**
 * Saved custom indicators in the Indicators dialog: rename and delete.
 * Strategies hold their own copy of each indicator (matched by its id, which
 * never changes), so a rename carries over to them and a delete only takes
 * the indicator out of the library.
 */
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { CustomIndicator } from "@/lib/indicators/custom-schema";
import type { useUITranslation } from "@/lib/i18n/I18nProvider";

type Tr = ReturnType<typeof useUITranslation>;
type Notice = { text: string; undo?: () => Promise<void> };

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, init);
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `Request failed (${r.status})`);
  return d as T;
}

export function useMyIndicators(open: boolean, tr: Tr) {
  const router = useRouter();
  const [list, setList] = useState<CustomIndicator[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const load = useCallback(async () => {
    try {
      setList((await call<{ indicators: CustomIndicator[] }>("/api/indicators/custom")).indicators);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setList((l) => l ?? []);
    }
  }, []);
  useEffect(() => {
    if (!open) return;
    setNotice(null);
    setError(null);
    void load();
  }, [open, load]);

  const rename = async (def: CustomIndicator, name: string) => {
    const r = await call<{ indicator: CustomIndicator; updatedStrategies: number }>(`/api/indicators/custom/${encodeURIComponent(def.id)}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }),
    });
    setList((l) => l?.map((d) => (d.id === def.id ? r.indicator : d)) ?? l);
    setNotice({
      text: r.updatedStrategies === 1
        ? tr("Renamed to “{name}” here and in 1 strategy.", { name: r.indicator.name })
        : r.updatedStrategies
          ? tr("Renamed to “{name}” here and in {n} strategies.", { name: r.indicator.name, n: r.updatedStrategies })
          : tr("Renamed to “{name}”.", { name: r.indicator.name }),
    });
    // The open strategy may hold a copy: reload it so a later save keeps the new name.
    if (r.updatedStrategies) router.refresh();
  };

  const remove = async (def: CustomIndicator) => {
    const r = await call<{ deleted: CustomIndicator }>(`/api/indicators/custom/${encodeURIComponent(def.id)}`, { method: "DELETE" });
    setList((l) => l?.filter((d) => d.id !== def.id) ?? l);
    setNotice({
      text: tr("Deleted “{name}”.", { name: def.name }),
      undo: async () => {
        try {
          await call("/api/indicators/custom", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(r.deleted) });
          setNotice({ text: tr("Restored “{name}”.", { name: def.name }) });
          await load();
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        }
      },
    });
  };

  const usage = (def: CustomIndicator) =>
    call<{ usedBy: Array<{ id: string; name: string }> }>(`/api/indicators/custom/${encodeURIComponent(def.id)}`).then((d) => d.usedBy);

  return { list, error, notice, rename, remove, usage };
}

export type MyIndicatorStore = ReturnType<typeof useMyIndicators>;

const iconBtn = "grid h-7 w-7 shrink-0 place-items-center rounded text-ink-3 hover:text-ink-1 disabled:opacity-40";
const inputCls = "h-7 min-w-0 flex-1 rounded-md border border-line bg-surface px-2 text-[13px] text-ink-1 outline-none focus:border-[var(--accent-line)]";

export function MyIndicatorRow({ def, store, tr }: { def: CustomIndicator; store: MyIndicatorStore; tr: Tr }) {
  const [mode, setMode] = useState<"view" | "rename" | "delete">("view");
  const [name, setName] = useState(def.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [usedBy, setUsedBy] = useState<Array<{ id: string; name: string }> | null>(null);

  const startRename = () => { setName(def.name); setError(null); setMode("rename"); };
  const startDelete = () => {
    setError(null);
    setUsedBy(null);
    setMode("delete");
    store.usage(def).then(setUsedBy).catch((e) => setError(e instanceof Error ? e.message : String(e)));
  };
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await fn(); setMode("view"); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  const trimmed = name.trim();
  const canRename = !!trimmed && trimmed.length <= 100 && trimmed !== def.name;

  if (mode === "rename") {
    return (
      <form className="flex h-11 items-center gap-2 bg-surface-alt pl-5 pr-3" onSubmit={(e) => { e.preventDefault(); if (canRename && !busy) void run(() => store.rename(def, trimmed)); }}>
        <input autoFocus onFocus={(e) => e.currentTarget.select()} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} aria-label={tr("New name for {name}", { name: def.name })}
          onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setMode("view"); } }} className={inputCls} />
        <button type="submit" disabled={!canRename || busy} className="hl-btn-primary h-7 px-3 text-[12.5px] disabled:opacity-50">{busy ? tr("Saving…") : tr("Rename")}</button>
        <button type="button" onClick={() => setMode("view")} className="h-7 px-1.5 text-[12.5px] text-ink-2 hover:text-ink-1">{tr("Cancel")}</button>
        {error && <span role="alert" className="min-w-0 truncate text-[12px] text-loss">{tr(error)}</span>}
      </form>
    );
  }

  return (
    <div>
      <div className={`group flex h-9 items-center gap-2.5 pl-5 pr-3 hover:bg-surface-alt ${mode === "delete" ? "bg-surface-alt" : ""}`}>
        <span className="flex min-w-0 flex-1 items-baseline gap-2" title={`${def.name} · ${def.id}`}>
          <span className="truncate text-[14px] text-ink-1">{def.name}</span>
          <span className="min-w-0 shrink truncate font-code text-[12px] text-ink-3">{def.id}</span>
        </span>
        <span className="hidden shrink-0 text-[12px] text-ink-3 sm:inline">{tr(def.pane === "overlay" ? "Price overlay" : "Separate pane")}</span>
        <span className="flex shrink-0 items-center sm:opacity-60 sm:group-hover:opacity-100">
          <button type="button" onClick={startRename} title={tr("Rename")} aria-label={tr("Rename {name}", { name: def.name })} className={iconBtn}><PencilIcon /></button>
          <button type="button" onClick={startDelete} title={tr("Delete")} aria-label={tr("Delete {name}", { name: def.name })} className={`${iconBtn} hover:!text-[var(--red)]`}><TrashIcon /></button>
        </span>
      </div>
      {mode === "delete" && (
        <div className="px-5 pb-3 pt-1.5 text-[12.5px] leading-[1.5] text-ink-2">
          <p className="text-ink-1">{tr("Delete “{name}” from your library?", { name: def.name })}</p>
          {usedBy === null && !error ? (
            <p className="text-ink-3">{tr("Checking which strategies use it…")}</p>
          ) : usedBy && usedBy.length > 0 ? (
            <>
              <p>{usedBy.length === 1 ? tr("Used by 1 strategy:") : tr("Used by {n} strategies:", { n: usedBy.length })}{" "}
                {usedBy.map((s, i) => (
                  <span key={s.id}>{i > 0 && ", "}<a href={`/strategies/${s.id}`} className="text-ink-1 underline decoration-line underline-offset-2 hover:decoration-ink-2">{s.name}</a></span>
                ))}
              </p>
              <p className="text-ink-3">{tr("They keep their own copy and keep working, and their backtests stay as they are. You just can't add it to other strategies any more.")}</p>
            </>
          ) : usedBy ? (
            <p className="text-ink-3">{tr("No strategy uses it.")}</p>
          ) : null}
          {error && <p role="alert" className="text-loss">{tr(error)}</p>}
          <div className="mt-2 flex items-center gap-2">
            <button type="button" disabled={busy || usedBy === null} onClick={() => void run(() => store.remove(def))}
              className="h-7 rounded-md bg-[var(--red)] px-3 text-[12.5px] text-white disabled:opacity-50">{busy ? tr("Deleting…") : tr("Delete")}</button>
            <button type="button" onClick={() => setMode("view")} className="h-7 px-1.5 text-[12.5px] text-ink-2 hover:text-ink-1">{tr("Cancel")}</button>
          </div>
        </div>
      )}
    </div>
  );
}

function PencilIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
      <path d="M10.8 2.7l2.5 2.5-8 8H2.8v-2.5l8-8z" strokeLinejoin="round" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
      <path d="M2.5 4.5h11M6.5 4.5V3h3v1.5M4 4.5l.7 9h6.6l.7-9" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}
