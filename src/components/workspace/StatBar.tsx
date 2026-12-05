"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useUITranslation } from "@/lib/i18n/I18nProvider";
import { StatCell, StagePill, Chevron } from "./ui";
import { MarketPicker, prefetchMarkets } from "./MarketPicker";

export type Stat = { label: string; value: string; tip?: string; color?: string };
export type Stage = "Draft" | "Backtested" | "Paper" | "Live";

const COIN_COLORS: Record<string, string> = { B: "#f7931a", E: "#627eea", S: "#9945ff", X: "#23292f", D: "#c2a633" };

export function StatBar({
  strategyId,
  name,
  coin,
  stage,
  stats,
  saveStatus,
  onRename,
  onDelete,
  onDuplicate,
  onShare,
  market,
}: {
  strategyId: string;
  name: string;
  coin: string;
  stage: Stage;
  stats: Stat[];
  saveStatus: "idle" | "saving" | "saved" | "error";
  onRename: (name: string) => Promise<void>;
  onDelete: () => void;
  onDuplicate?: () => void;
  onShare?: () => void;
  /** Single-market strategies: current instrument and how to switch it. */
  market?: { current: string; onChange: (instrument: string, progress: (text: string) => void) => Promise<void>; fixedQty?: number[] };
}) {
  const tr = useUITranslation();
  const router = useRouter();
  const [menu, setMenu] = useState(false);
  const [picker, setPicker] = useState(false);
  const [switching, setSwitching] = useState<string | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const changeMarket = async (instrument: string) => {
    if (!market) return;
    setSwitchError(null);
    setSwitching(tr("Switching to {m}…", { m: instrument }));
    try {
      await market.onChange(instrument, setSwitching);
      setPicker(false);
    } catch (e) {
      setSwitchError(e instanceof Error ? e.message : String(e));
    } finally {
      setSwitching(null);
    }
  };
  // The header scrolls horizontally, which clips anything positioned inside it,
  // so the menu is portalled to <body> and placed under the name button.
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const [menuAt, setMenuAt] = useState<{ left: number; top: number } | null>(null);
  useEffect(() => {
    if (!menu && !picker) return;
    const place = () => {
      const r = menuButtonRef.current?.getBoundingClientRect();
      if (r) setMenuAt({ left: Math.max(8, Math.min(r.left, window.innerWidth - 308)), top: r.bottom + 6 });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => { window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true); };
  }, [menu, picker]);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(name);
  const [others, setOthers] = useState<Array<{ id: string; name: string; instrument: string }> | null>(null);

  useEffect(() => setDraft(name), [name]);
  useEffect(() => {
    if (!menu || others) return;
    fetch("/api/strategies")
      .then((r) => (r.ok ? r.json() : []))
      .then((rows) => setOthers(Array.isArray(rows) ? rows : []))
      .catch(() => setOthers([]));
  }, [menu, others]);

  const saveColor = saveStatus === "saving" ? "var(--sage-ink)" : saveStatus === "error" ? "var(--red)" : "var(--green)";
  const coinBg = coin === "Σ" ? "#22a293" : COIN_COLORS[coin] ?? "#697270";

  return (
    <div className="hl-panel flex h-[60px] shrink-0 items-center gap-5 overflow-x-auto whitespace-nowrap px-4">
      <div className="flex shrink-0 items-center gap-2.5">
        <Link href="/strategies" aria-label={tr("Back to strategies")} className="flex text-ink-3 hover:text-ink-1">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><path d="M10 3L5 8l5 5" /></svg>
        </Link>
        <span className="flex h-[22px] w-[22px] items-center justify-center rounded-full text-[11px] font-semibold text-white" style={{ background: coinBg }}>{coin}</span>
        {renaming ? (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (draft.trim() && draft.trim() !== name) await onRename(draft.trim());
              setRenaming(false);
            }}
          >
            <input autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={() => setRenaming(false)} onKeyDown={(e) => e.key === "Escape" && setRenaming(false)} className="hl-input h-8 w-[260px] text-[16px]" aria-label={tr("Strategy name")} />
          </form>
        ) : (
          <div className="relative">
            <button
              ref={menuButtonRef}
              type="button"
              onClick={() => { setMenu((m) => !m); if (market) void prefetchMarkets().catch(() => undefined); }}
              onBlur={() => setTimeout(() => setMenu(false), 150)}
              aria-expanded={menu}
              className="flex max-w-[340px] items-center gap-1.5 text-[20px] tracking-[-0.01em] text-ink-1"
            >
              <span className="truncate">{name}</span>
              <Chevron size={14} up={menu} />
            </button>
            {menu && menuAt && createPortal(
              <div style={{ position: "fixed", left: menuAt.left, top: menuAt.top }} className="z-[70] w-[300px] rounded-lg border border-line bg-surface py-1 text-[12.5px] shadow-[0_8px_24px_rgba(4,6,12,0.12)]" onMouseDown={(e) => e.preventDefault()}>
                {market && (
                  <button type="button" onClick={() => { setMenu(false); setSwitchError(null); setPicker(true); }} className="flex w-full items-center justify-between px-3 py-2 text-left hover:bg-surface-alt">
                    <span>{tr("Change market…")}</span>
                    <span className="text-ink-3">{market.current}</span>
                  </button>
                )}
                <button type="button" onClick={() => { setMenu(false); setRenaming(true); }} className="block w-full px-3 py-2 text-left hover:bg-surface-alt">{tr("Rename…")}</button>
                {onDuplicate && <button type="button" onClick={() => { setMenu(false); onDuplicate(); }} className="block w-full px-3 py-2 text-left hover:bg-surface-alt">{tr("Duplicate")}</button>}
                {onShare && <button type="button" onClick={() => { setMenu(false); onShare(); }} className="block w-full px-3 py-2 text-left hover:bg-surface-alt">{tr("Share as code…")}</button>}
                <button type="button" onClick={() => { setMenu(false); onDelete(); }} className="block w-full px-3 py-2 text-left text-loss hover:bg-surface-alt">{tr("Delete strategy")}</button>
                <div className="my-1 border-t border-line-hair" />
                <div className="px-3 pb-1 pt-1.5 text-[12px] text-ink-3">{tr("Switch strategy")}</div>
                <div className="max-h-[260px] overflow-y-auto">
                  {(others ?? []).filter((o) => o.id !== strategyId).map((o) => (
                    <button key={o.id} type="button" onClick={() => router.push(`/strategies/${o.id}`)} className="flex w-full justify-between gap-2 px-3 py-1.5 text-left hover:bg-surface-alt">
                      <span className="truncate">{o.name}</span>
                      <span className="shrink-0 text-ink-3">{o.instrument}</span>
                    </button>
                  ))}
                  {others === null && <div className="px-3 py-1.5 text-ink-3">{tr("Loading…")}</div>}
                </div>
              </div>,
              document.body,
            )}
            {picker && market && menuAt && createPortal(
              <div className="fixed inset-0 z-[70]" onMouseDown={(e) => { if (e.target === e.currentTarget && !switching) setPicker(false); }}>
                <div style={{ position: "fixed", left: Math.max(8, Math.min(menuAt.left, window.innerWidth - 568)), top: menuAt.top }}>
                  <MarketPicker current={market.current} onPick={(i) => void changeMarket(i)} onClose={() => { if (!switching) setPicker(false); }} busy={switching} message={switchError} fixedQty={market.fixedQty} />
                </div>
              </div>,
              document.body,
            )}
          </div>
        )}
        <StagePill stage={stage} />
        {saveStatus !== "idle" && (
          <span className="flex items-center gap-1 text-[12px]" style={{ color: saveColor }}>
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: saveColor }} />
            {tr(saveStatus === "saving" ? "Saving…" : saveStatus === "error" ? "Save failed" : "Saved")}
          </span>
        )}
      </div>
      {stats.map((s) => <StatCell key={s.label} label={tr(s.label)} value={s.value} tip={s.tip ? tr(s.tip) : undefined} color={s.color} />)}
    </div>
  );
}
