"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useUITranslation } from "@/lib/i18n/I18nProvider";
import { INSTRUMENT_MAP, TIMEFRAMES, instrumentForSymbol } from "@/lib/market-data/types";


const ALL_STORED = "__all__";
const EXAMPLES: Array<{ text: string; markets?: string[]; timeframe?: string }> = [
  { text: "RSI mean reversion on BTC: long when RSI(14) drops below 30, close above 70, 3% stop." },
  {
    text: "Every 7 days go long the 3 strongest markets over 30 days, equal weight.",
    markets: ["BTC/USDT:USDT", "ETH/USDT:USDT", "SOL/USDT:USDT"],
    timeframe: "1d",
  },
  { text: "Funding carry on BTC: short when funding is above 0.03% per 8h, close when it normalises." },
];

/** "BTC/USDT:USDT" → "BTC". */
function base(symbol: string) {
  return symbol === ALL_STORED ? "All stored" : symbol.split("/")[0];
}

/** Instrument ID for a Binance ccxt symbol ("PEPE/USDT:USDT" → "PEPE-PERP"); the server checks the listing. */
function instrumentFor(symbol: string): string | null {
  return instrumentForSymbol("binance", symbol);
}

function toSymbol(market: string | undefined): string {
  if (!market) return "BTC/USDT:USDT";
  if (market in INSTRUMENT_MAP) return INSTRUMENT_MAP[market].symbol;
  return market;
}

function nameFromPrompt(prompt: string) {
  const words = prompt.replace(/[^\p{L}\p{N}%().\s-]/gu, " ").trim().split(/\s+/).slice(0, 6).join(" ");
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "";
}

export function NewStrategyDialog({ initialMarket, onClose }: { initialMarket?: string; onClose: () => void }) {
  const tr = useUITranslation();
  const router = useRouter();
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const [prompt, setPrompt] = useState("");
  const [markets, setMarkets] = useState<string[]>(() => [toSymbol(initialMarket)]);
  const [timeframe, setTimeframe] = useState("1h");
  const [name, setName] = useState("");
  const [picking, setPicking] = useState(false);
  const [filter, setFilter] = useState("");
  const [available, setAvailable] = useState<string[] | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    promptRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, submitting]);

  useEffect(() => {
    if (!picking || available) return;
    const qs = new URLSearchParams({ exchange: "binance", timeframe, minBars: "120" });
    // Stored markets (needed for portfolios) plus every listed Binance perpetual.
    Promise.all([
      fetch(`/api/cross-market/universe?${qs}`).then((r) => (r.ok ? r.json() : { series: [] })).catch(() => ({ series: [] })),
      fetch("/api/markets/binance-futures").then((r) => (r.ok ? r.json() : { markets: [] })).catch(() => ({ markets: [] })),
    ]).then(([u, f]: [{ series?: Array<{ symbol: string }> }, { markets?: Array<{ symbol: string; tradable: boolean }> }]) =>
      setAvailable([...new Set([
        ...(f.markets ?? []).filter((m) => m.tradable).map((m) => m.symbol),
        ...(u.series ?? []).map((s) => s.symbol),
      ])]));
  }, [picking, available, timeframe]);

  const allStored = markets.includes(ALL_STORED);
  const isPortfolio = allStored || markets.length > 1;
  const singleInstrument = !isPortfolio && markets[0] ? instrumentFor(markets[0]) : null;
  const singleUnsupported = !isPortfolio && markets.length === 1 && !singleInstrument;

  const scopeNote = allStored
    ? tr("All stored markets → portfolio. Survivors only: delisted symbols are excluded.")
    : isPortfolio
      ? tr("{count} markets → portfolio: ranked, weighted and rebalanced together.", { count: markets.length })
      : singleUnsupported
        ? tr("Single-market strategies trade Binance USD-M perpetuals. Pick one, or add another market to make a portfolio.")
        : tr("One market. Add more to make it a portfolio.");

  const suggestions = useMemo(() => {
    const q = filter.trim().toUpperCase();
    const pool = available ?? Object.values(INSTRUMENT_MAP).filter((m) => m.exchange === "binance").map((m) => m.symbol);
    return pool.filter((s) => !markets.includes(s) && (!q || s.toUpperCase().startsWith(q))).slice(0, 40);
  }, [available, filter, markets]);

  const create = async (withAi: boolean) => {
    if (submitting) return;
    if (markets.length === 0) {
      setError(tr("Pick at least one market."));
      return;
    }
    if (singleUnsupported) {
      setError(scopeNote);
      return;
    }
    if (withAi && !prompt.trim()) {
      setError(tr("Describe the idea, or start blank instead."));
      promptRef.current?.focus();
      return;
    }
    setSubmitting(true);
    setError(null);
    const finalName = name.trim() || nameFromPrompt(prompt) || tr("Untitled strategy");
    const body = isPortfolio
      ? {
          name: finalName,
          language: "cross_market",
          crossMarketKind: "equal-weight",
          params: {},
          universe: { exchange: "binance", timeframe, ...(allStored ? {} : { symbols: markets }) },
        }
      : { name: finalName, nodes: [], edges: [], timeframe, instrument: singleInstrument };
    try {
      const res = await fetch("/api/strategies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({...body,...(withAi && {builderPrompt:prompt.trim()})}),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? tr("Could not create the strategy."));
        setSubmitting(false);
        return;
      }
      onClose();
      router.push(`/strategies/${data.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : tr("Network error"));
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[80] overflow-y-auto bg-[rgba(4,6,12,0.42)]" onMouseDown={(e) => e.target === e.currentTarget && !submitting && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby="ns-title" className="absolute inset-x-0 bottom-0 max-h-[92dvh] overflow-y-auto rounded-t-2xl bg-surface pb-[env(safe-area-inset-bottom)] shadow-[0_16px_48px_rgba(0,0,0,0.22)] md:relative md:inset-auto md:mx-auto md:mb-10 md:mt-16 md:max-h-none md:w-[calc(100%-32px)] md:max-w-[680px] md:overflow-hidden md:rounded-[14px] md:pb-0">
        <div className="flex items-center justify-between px-4 pt-4 md:px-[22px] md:pt-[18px]">
          <h1 id="ns-title" className="text-[18px] font-medium">{tr("New strategy")}</h1>
          <button type="button" aria-label={tr("Close")} onClick={onClose} className="flex h-10 w-10 items-center justify-center rounded-md text-ink-2 hover:bg-surface-alt md:h-[30px] md:w-[30px]">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
          </button>
        </div>

        <div className="flex flex-col gap-4 px-4 pb-4 pt-3 md:px-[22px] md:pb-[22px] md:pt-4">
          <label className="flex flex-col gap-1.5 text-[12px] text-ink-2">
            <span className="flex items-center gap-1.5 text-[13px] text-ink-1"><span className="text-accent-line">✦</span>{tr("Describe your idea")}</span>
            <textarea
              ref={promptRef}
              rows={5}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void create(true);
              }}
              placeholder={tr(isPortfolio ? "Every 7 days go long the 3 strongest markets over 30 days, equal weight." : "Go long when RSI(14) drops below 30, close above 70, with a 3% stop.")}
              className="resize-none rounded-[10px] border-[1.5px] border-accent-border bg-surface px-3 py-[11px] text-[13.5px] leading-[1.5] text-ink-1 outline-none focus:border-accent-line"
            />
            <span className="text-ink-3">{tr("The AI drafts the rules; you review them before anything is saved. Switch to Graph or Python any time in the workspace.")}</span>
          </label>

          <div className="qb-no-scrollbar -mx-4 flex gap-1.5 overflow-x-auto px-4 md:mx-0 md:flex-wrap md:px-0">
            {EXAMPLES.map((ex) => (
              <button
                key={ex.text}
                type="button"
                onClick={() => {
                  setPrompt(tr(ex.text));
                  if (ex.markets) setMarkets(ex.markets);
                  else if (markets.length !== 1 || allStored) setMarkets(["BTC/USDT:USDT"]);
                  if (ex.timeframe) setTimeframe(ex.timeframe);
                }}
                className="shrink-0 rounded-[14px] border border-line bg-surface-alt px-3 py-[7px] text-[12px] text-ink-2 hover:border-line-strong md:px-2.5 md:py-[5px]"
              >
                {tr(ex.text.split(":")[0].split(",")[0])}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap gap-3">
            <div className="relative flex min-w-[240px] flex-[2] flex-col gap-1.5 text-[12px] text-ink-2">
              {tr("Markets")}
              <div className="flex min-h-[36px] flex-wrap gap-1.5 rounded-lg border border-line-strong p-1.5">
                {markets.map((m) => (
                  <span key={m} className="inline-flex items-center gap-1 rounded-md bg-accent-bg px-2 py-[3px] text-[11.5px] text-[#145f56]">
                    {tr(base(m))}
                    <button type="button" aria-label={tr("Remove {market}", { market: base(m) })} onClick={() => setMarkets((xs) => xs.filter((x) => x !== m))} className="text-[#145f56]/70 hover:text-[#145f56]">×</button>
                  </span>
                ))}
                <button
                  type="button"
                  onClick={() => setPicking((v) => !v)}
                  aria-expanded={picking}
                  className="rounded-md border border-dashed border-line-strong bg-surface px-2 py-[3px] text-[11.5px] text-ink-2"
                >
                  {markets.length > 1 || allStored ? tr("+ Add · or use all stored") : tr("+ Add markets")}
                </button>
              </div>
              <span style={{ color: isPortfolio || singleUnsupported ? "var(--sage-ink)" : "var(--text-3)" }}>{scopeNote}</span>
              {picking && (
                <div className="absolute left-0 top-[64px] z-10 w-[min(300px,calc(100vw-32px))] rounded-lg border border-line bg-surface p-2 shadow-[0_8px_24px_rgba(4,6,12,0.12)]">
                  <input autoFocus value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={tr("Filter BTC, ETH…")} className="hl-input mb-1.5 h-8 w-full text-[12.5px]" />
                  <button type="button" onClick={() => { setMarkets([ALL_STORED]); setPicking(false); }} className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-[12.5px] hover:bg-surface-alt">
                    {tr("All stored markets")}<span className="text-ink-3">{tr("portfolio")}</span>
                  </button>
                  <div className="max-h-[220px] overflow-y-auto">
                    {available === null && <div className="px-2 py-1.5 text-[12px] text-ink-3">{tr("Loading markets…")}</div>}
                    {suggestions.map((s) => (
                      <button
                        key={s}
                        type="button"
                        onClick={() => { setMarkets((xs) => [...xs.filter((x) => x !== ALL_STORED), s]); setFilter(""); }}
                        className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-[12.5px] hover:bg-surface-alt"
                      >
                        {base(s)}<span className="text-ink-3">{instrumentFor(s) ? tr("single or portfolio") : tr("portfolio only")}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
            <label className="flex min-w-[120px] flex-1 flex-col gap-1.5 text-[12px] text-ink-2">
              {tr("Timeframe")}
              <select value={timeframe} onChange={(e) => { setTimeframe(e.target.value); setAvailable(null); }} className="hl-input text-[13px]">
                {TIMEFRAMES.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </label>
          </div>

          <label className="flex flex-col gap-1.5 text-[12px] text-ink-2">
            <span>{tr("Name")} <span className="text-ink-3">{tr("optional · the AI suggests one")}</span></span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder={nameFromPrompt(prompt) || tr("Untitled strategy")} className="hl-input text-[13px]" />
          </label>

          {error && <div role="alert" className="rounded-lg bg-loss-bg px-3 py-2 text-[12px] text-loss-ink">{tr(error)}</div>}
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-line bg-surface-alt px-4 py-3 md:px-[22px] md:py-3.5">
          <button type="button" onClick={() => void create(false)} disabled={submitting} className="text-[12.5px] text-accent-ink hover:underline disabled:opacity-50">{tr("Start blank instead")}</button>
          <span className="ml-auto" />
          <button type="button" onClick={onClose} disabled={submitting} className="hl-btn-outline hidden h-[34px] px-3.5 md:block">{tr("Cancel")}</button>
          <button type="button" onClick={() => void create(true)} disabled={submitting} className="hl-btn-primary h-11 flex-1 px-4 text-[14px] md:h-[34px] md:flex-none md:text-[12.5px]">
            {submitting ? tr("Creating…") : `✦ ${tr("Draft with AI")}`}
          </button>
        </div>
      </div>
    </div>
  );
}
