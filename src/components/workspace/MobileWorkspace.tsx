"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { useUITranslation } from "@/lib/i18n/I18nProvider";
import { OPEN_AI_EVENT } from "@/lib/useIsMobile";
import { StagePill } from "./ui";
import { MarketPicker, prefetchMarkets } from "./MarketPicker";
import { verdictFor, VERDICT_STYLE, type SplitLike } from "./overfit";
import type { Stat, Stage } from "./StatBar";

export type MobileTab = { id: string; label: string; content: ReactNode; scroll?: boolean };

/** Compact overfit pill with an expandable reason, the phone version of OverfitChip. */
function useOverfitPill({ split, unavailable }: { split: SplitLike | null; unavailable: string | null }) {
  const tr = useUITranslation();
  const [open, setOpen] = useState(false);
  const v = verdictFor(split, unavailable);
  const s = VERDICT_STYLE[v.level];
  return { open, pill: (
    <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex h-[30px] shrink-0 items-center gap-1.5 rounded-full px-3 text-[12px]" style={{ background: s.bg, color: s.fg }}>
      <span aria-hidden="true">{s.icon}</span>
      {tr(v.stat)}
      <span className="opacity-80">{tr(open ? "Hide" : "Why")}</span>
    </button>
  ), body: open ? (
    <div className="mx-4 mb-2.5 rounded-lg px-3 py-2.5 text-[12px] leading-[1.5] text-ink-2" style={{ background: s.bg }}>
      {tr(v.title)}. {tr(v.body)}
    </div>
  ) : null };
}

function Sheet({ title, onClose, children, full = false }: { title: string; onClose: () => void; children: ReactNode; full?: boolean }) {
  const tr = useUITranslation();
  return (
    <div className="fixed inset-0 z-50 md:hidden">
      <button type="button" aria-label={tr("Close")} onClick={onClose} className="absolute inset-0 bg-[rgba(19,23,34,0.42)]" />
      <div role="dialog" aria-modal="true" aria-label={title} className={`qb-sheet ${full ? "top-[max(12px,env(safe-area-inset-top))]" : ""}`}>
        <span aria-hidden="true" className="mx-auto mt-2 h-1 w-9 shrink-0 rounded-full bg-line-strong" />
        <div className="flex shrink-0 items-center justify-between px-4 pb-2 pt-2.5">
          <h2 className="text-[17px] font-medium">{title}</h2>
          <button type="button" onClick={onClose} className="h-10 px-1 text-[14px] text-accent-ink">{tr("Done")}</button>
        </div>
        {children}
      </div>
    </div>
  );
}

/**
 * Phone layout of a strategy, modelled on a mobile trading app's market
 * screen: name and stage on top, the headline number with the overfit pill,
 * a swipeable stat strip, section tabs, and a fixed action bar. The AI
 * builder is one tap away (floating button or the tab bar's ✦) and stays
 * mounted, so a chat survives closing and reopening it.
 */
export function MobileWorkspace(props: {
  name: string;
  subtitle: string;
  stage: Stage;
  saveStatus: "idle" | "saving" | "saved" | "error";
  onRename: (name: string) => Promise<void>;
  market?: { current: string; onChange: (instrument: string, progress: (text: string) => void) => Promise<void>; fixedQty?: number[] };
  onDelete: () => void;
  onDuplicate?: () => void;
  onShare?: () => void;
  headline: { label: string; value: string; color?: string } | null;
  overfit: { split: SplitLike | null; unavailable: string | null } | null;
  stats: Stat[];
  tabs: MobileTab[];
  tab: string;
  onTab: (id: string) => void;
  banners?: ReactNode;
  ai: ReactNode;
  aiSubtitle?: string;
  settings: Array<{ id: string; label: string; content: ReactNode }>;
  settingsTab: string | null;
  onSettingsTab: (id: string | null) => void;
  actions: ReactNode;
}) {
  const tr = useUITranslation();
  const [picker, setPicker] = useState(false);
  const [switching, setSwitching] = useState<string | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const changeMarket = async (instrument: string) => {
    if (!props.market) return;
    setSwitchError(null);
    setSwitching(tr("Switching to {m}…", { m: instrument }));
    try {
      await props.market.onChange(instrument, setSwitching);
      setPicker(false);
    } catch (e) {
      setSwitchError(e instanceof Error ? e.message : String(e));
    } finally {
      setSwitching(null);
    }
  };
  const [aiOpen, setAiOpen] = useState(false);
  const [menu, setMenu] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const overfit = useOverfitPill(props.overfit ?? { split: null, unavailable: null });

  useEffect(() => {
    const open = () => setAiOpen(true);
    window.addEventListener(OPEN_AI_EVENT, open);
    return () => window.removeEventListener(OPEN_AI_EVENT, open);
  }, []);

  const current = props.tabs.find((t) => t.id === props.tab) ?? props.tabs[0];
  const settingsCurrent = props.settings.find((s) => s.id === props.settingsTab);
  const saveColor = props.saveStatus === "error" ? "var(--red)" : props.saveStatus === "saving" ? "var(--sage-ink)" : "var(--green)";

  return (
    <div className="relative flex h-[calc(100dvh-56px-env(safe-area-inset-bottom))] flex-col overflow-hidden bg-surface pt-[env(safe-area-inset-top)]">
      <div className="flex shrink-0 items-center gap-1.5 pb-1.5 pl-1 pr-3 pt-2">
        <Link href="/strategies" aria-label={tr("Back to strategies")} className="flex h-11 w-11 shrink-0 items-center justify-center text-ink-1">
          <svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M10 3L5 8l5 5" /></svg>
        </Link>
        <button type="button" onClick={() => { setMenu(true); if (props.market) void prefetchMarkets().catch(() => undefined); }} className="flex min-w-0 flex-1 flex-col items-start gap-0.5 text-left">
          <span className="flex max-w-full items-center gap-1.5 text-[17px] font-medium">
            <span className="truncate">{props.name}</span>
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="var(--text-3)" strokeWidth="1.5" aria-hidden="true" className="shrink-0"><path d="M2 3.5l3 3 3-3" /></svg>
          </span>
          <span className="max-w-full truncate text-[12px] text-ink-3">
            {props.subtitle}
            {props.saveStatus !== "idle" && <span style={{ color: saveColor }}> · {tr(props.saveStatus === "saving" ? "Saving…" : props.saveStatus === "error" ? "Save failed" : "Saved")}</span>}
          </span>
        </button>
        <StagePill stage={props.stage} />
      </div>

      <div className="flex shrink-0 items-end justify-between gap-3 px-4 pb-2.5 pt-0.5">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-[12px] text-ink-3">{tr(props.headline?.label ?? "Not run yet")}</span>
          <span className="text-[26px] font-medium leading-tight" style={{ color: props.headline?.color }}>{props.headline?.value ?? "—"}</span>
        </div>
        {props.overfit && overfit.pill}
      </div>
      {props.overfit && overfit.body}

      {props.stats.length > 0 && (
        <div className="qb-no-scrollbar flex shrink-0 gap-5 overflow-x-auto whitespace-nowrap border-y border-line-hair px-4 py-2 text-[12px]">
          {props.stats.map((s) => (
            <span key={s.label} className="flex shrink-0 flex-col gap-0.5">
              <span className="text-ink-3">{tr(s.label)}</span>
              <span className="text-[13px]" style={{ color: s.color }}>{s.value}</span>
            </span>
          ))}
        </div>
      )}
      {props.banners}

      <div role="tablist" aria-label={tr("Strategy view")} className="qb-no-scrollbar flex shrink-0 gap-[22px] overflow-x-auto border-b border-line-hair px-4">
        {props.tabs.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={current.id === t.id} onClick={() => props.onTab(t.id)} className="hl-tab h-10 shrink-0 text-[13.5px]">
            {tr(t.label)}
          </button>
        ))}
      </div>

      {/* Every tab stays mounted (hidden when inactive) so paper sessions,
          charts and scroll positions survive switching tabs. */}
      {props.tabs.map((t) => (
        <div key={t.id} className={t.id === current.id ? `relative flex min-h-0 flex-1 flex-col ${t.scroll === false ? "" : "overflow-y-auto"}` : "hidden"}>
          {t.content}
        </div>
      ))}

      <button
        type="button"
        onClick={() => setAiOpen(true)}
        className="absolute bottom-[76px] right-3.5 z-20 flex h-10 items-center gap-1.5 rounded-full bg-ink-1 px-3.5 text-[13px] text-white shadow-[0_6px_18px_rgba(4,6,12,0.22)]"
      >
        <span className="text-accent" aria-hidden="true">✦</span> {tr("Ask AI")}
      </button>

      <div className="flex shrink-0 gap-2 border-t border-line-hair bg-surface px-3 py-2.5">{props.actions}</div>

      {/* AI builder: full-screen sheet, kept mounted so the chat is not lost. */}
      <div className={aiOpen ? "fixed inset-0 z-50 flex flex-col bg-surface pt-[env(safe-area-inset-top)] md:hidden" : "hidden"} role="dialog" aria-modal="true" aria-label={tr("AI builder")}>
        <div className="flex shrink-0 items-center gap-2.5 border-b border-line-hair px-4 py-2.5">
          <span aria-hidden="true" className="flex h-8 w-8 items-center justify-center rounded-full bg-accent-bg text-accent-ink">✦</span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="text-[15px] font-medium">{tr("AI builder")}</span>
            <span className="truncate text-[12px] text-ink-3">{props.aiSubtitle ?? tr("Editing · {name}", { name: props.name })}</span>
          </span>
          <button type="button" onClick={() => setAiOpen(false)} className="h-10 px-1 text-[14px] text-accent-ink">{tr("Done")}</button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-3 pb-[max(12px,env(safe-area-inset-bottom))]">{props.ai}</div>
      </div>

      {settingsCurrent && (
        <Sheet title={tr("Strategy settings")} onClose={() => props.onSettingsTab(null)} full>
          <div role="tablist" aria-label={tr("Settings")} className="mx-4 flex shrink-0 rounded-[9px] bg-surface-alt p-[3px]">
            {props.settings.map((s) => (
              <button
                key={s.id}
                type="button"
                role="tab"
                aria-selected={s.id === settingsCurrent.id}
                onClick={() => props.onSettingsTab(s.id)}
                className={`h-[34px] flex-1 rounded-[7px] text-[13px] ${s.id === settingsCurrent.id ? "bg-surface shadow-[0_1px_2px_rgba(4,6,12,0.08)]" : "text-ink-2"}`}
              >
                {tr(s.label)}
              </button>
            ))}
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pb-4 pt-3">{settingsCurrent.content}</div>
        </Sheet>
      )}

      {picker && props.market && (
        <div className="fixed inset-0 z-[70] flex items-end justify-center bg-[rgba(4,6,12,0.32)] p-2 sm:items-center" onMouseDown={(e) => { if (e.target === e.currentTarget && !switching) setPicker(false); }}>
          <MarketPicker current={props.market.current} onPick={(i) => void changeMarket(i)} onClose={() => { if (!switching) setPicker(false); }} busy={switching} message={switchError} fixedQty={props.market.fixedQty} />
        </div>
      )}

      {menu && (
        <Sheet title={props.name} onClose={() => { setMenu(false); setRenaming(null); }}>
          <div className="flex flex-col px-4 pb-4">
            {renaming !== null ? (
              <form
                className="flex flex-col gap-3"
                onSubmit={async (e) => {
                  e.preventDefault();
                  const v = renaming.trim();
                  if (v && v !== props.name) await props.onRename(v);
                  setRenaming(null);
                  setMenu(false);
                }}
              >
                <label className="flex flex-col gap-1.5 text-[12px] text-ink-3">
                  {tr("Strategy name")}
                  <input autoFocus value={renaming} onChange={(e) => setRenaming(e.target.value)} className="hl-input h-11" />
                </label>
                <button type="submit" className="hl-btn-primary h-11">{tr("Save")}</button>
              </form>
            ) : (
              <>
                <button type="button" onClick={() => setRenaming(props.name)} className="flex min-h-[50px] items-center border-b border-line-hair text-left text-[14px]">{tr("Rename…")}</button>
                {props.market && (
                  <button type="button" onClick={() => { setMenu(false); setSwitchError(null); setPicker(true); }} className="flex min-h-[50px] items-center justify-between border-b border-line-hair text-left text-[14px]">
                    {tr("Change market…")}<span className="text-[12.5px] text-ink-3">{props.market.current}</span>
                  </button>
                )}
                <button type="button" onClick={() => { setMenu(false); props.onSettingsTab(props.settings[0]?.id ?? null); }} className="flex min-h-[50px] items-center border-b border-line-hair text-left text-[14px]">{tr("Strategy settings")}</button>
                <Link href="/strategies" className="flex min-h-[50px] items-center border-b border-line-hair text-[14px] text-ink-1">{tr("Switch strategy")}</Link>
                {props.onDuplicate && <button type="button" onClick={() => { setMenu(false); props.onDuplicate?.(); }} className="flex min-h-[50px] items-center border-b border-line-hair text-left text-[14px]">{tr("Duplicate")}</button>}
                {props.onShare && <button type="button" onClick={() => { setMenu(false); props.onShare?.(); }} className="flex min-h-[50px] items-center border-b border-line-hair text-left text-[14px]">{tr("Share as code…")}</button>}
                <button type="button" onClick={() => { setMenu(false); props.onDelete(); }} className="flex min-h-[50px] items-center text-left text-[14px] text-loss">{tr("Delete strategy")}</button>
              </>
            )}
          </div>
        </Sheet>
      )}
    </div>
  );
}
