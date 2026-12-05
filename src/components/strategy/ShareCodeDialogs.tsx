"use client";

/**
 * Share a strategy as a portable code, and import one. The code holds the
 * strategy's definition and custom indicators only: no results, runs or
 * sessions. See src/lib/strategy/share-code.ts.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useUITranslation } from "@/lib/i18n/I18nProvider";

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const tr = useUITranslation();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[90] flex items-start justify-center bg-[rgba(4,6,12,0.32)] px-3 pt-[12vh]" onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} onMouseDown={(e) => e.stopPropagation()}
        className="w-full max-w-[560px] rounded-xl border border-line bg-surface shadow-[0_16px_40px_rgba(4,6,12,0.16)]">
        <div className="flex h-14 items-center justify-between pl-5 pr-3">
          <h2 className="text-[17px] font-medium text-ink-1">{title}</h2>
          <button type="button" onClick={onClose} aria-label={tr("Close")} className="grid h-8 w-8 place-items-center rounded text-ink-2 hover:text-ink-1">
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
          </button>
        </div>
        <div className="px-5 pb-5">{children}</div>
      </div>
    </div>
  );
}

const codeBox = "block h-32 w-full resize-none rounded-md border border-line bg-surface-alt p-2.5 font-code text-[11.5px] leading-[1.45] text-ink-1 outline-none focus:border-[var(--accent-line)]";

export function ShareCodeDialog({ strategyId, onClose }: { strategyId: string; onClose: () => void }) {
  const tr = useUITranslation();
  const [data, setData] = useState<{ code: string; customIndicators: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    fetch(`/api/strategies/${strategyId}/share`)
      .then(async (r) => { const d = await r.json(); if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`); setData(d); })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [strategyId]);

  const copy = async () => {
    if (!data) return;
    try { await navigator.clipboard.writeText(data.code); } catch { box.current?.select(); document.execCommand("copy"); }
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <Modal title={tr("Share strategy")} onClose={onClose}>
      <p className="mb-3 text-[12.5px] leading-[1.5] text-ink-2">
        {tr("Anyone can import this code to get their own copy of the strategy: its rules, market, timeframe, account rules and backtest setup.")}
        {data && data.customIndicators > 0 && <> {tr("It includes {n} custom indicators.", { n: data.customIndicators })}</>}
        {" "}{tr("Results, trades and paper or live sessions are not included.")}
      </p>
      {error ? <p role="alert" className="text-[12.5px] text-loss">{tr(error)}</p> : (
        <textarea ref={box} readOnly value={data?.code ?? tr("Creating code…")} aria-label={tr("Share code")} onFocus={(e) => e.currentTarget.select()} className={codeBox} />
      )}
      <div className="mt-3 flex items-center justify-between gap-3">
        <span className="text-[12px] text-ink-3">{data ? tr("{n} characters", { n: data.code.length.toLocaleString() }) : ""}</span>
        <button type="button" disabled={!data} onClick={() => void copy()} className="hl-btn-primary h-8 px-4 text-[12.5px] disabled:opacity-50">{copied ? tr("Copied") : tr("Copy code")}</button>
      </div>
    </Modal>
  );
}

export function ImportCodeDialog({ onClose }: { onClose: () => void }) {
  const tr = useUITranslation();
  const router = useRouter();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!code.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await fetch("/api/strategies/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
      router.push(`/strategies/${d.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <Modal title={tr("Import strategy")} onClose={onClose}>
      <p className="mb-3 text-[12.5px] leading-[1.5] text-ink-2">{tr("Paste a share code. It becomes a new strategy that hasn't been backtested yet.")}</p>
      <textarea autoFocus value={code} onChange={(e) => { setCode(e.target.value); setError(null); }} placeholder="QB1.…" aria-label={tr("Share code")} spellCheck={false} className={codeBox} />
      <p className="mt-2 text-[12px] leading-[1.45] text-ink-3">{tr("Custom indicators and Python strategies run their code when you backtest. Import codes only from people you trust, and read the code first.")}</p>
      {error && <p role="alert" className="mt-2 text-[12.5px] text-loss">{tr(error)}</p>}
      <div className="mt-3 flex justify-end gap-2">
        <button type="button" onClick={onClose} className="h-8 px-3 text-[12.5px] text-ink-2 hover:text-ink-1">{tr("Cancel")}</button>
        <button type="button" disabled={!code.trim() || busy} onClick={() => void submit()} className="hl-btn-primary h-8 px-4 text-[12.5px] disabled:opacity-50">{busy ? tr("Importing…") : tr("Import")}</button>
      </div>
    </Modal>
  );
}
