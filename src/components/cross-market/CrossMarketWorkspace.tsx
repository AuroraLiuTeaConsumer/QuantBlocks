"use client";

import { useUITranslation } from "@/lib/i18n/I18nProvider";
import dynamic from "next/dynamic";
import { portfolioSource } from "@/lib/strategy/cross-market/python-source";
const MarketGraphEditor = dynamic(() => import("./MarketGraphEditor").then(module => module.MarketGraphEditor), { ssr: false });
import type { MarketGraph } from "@/lib/strategy/cross-market/graph";
import { ResearchChart } from "../strategy/ResearchChart";
import { PORTFOLIO_PYTHON_TEMPLATE, type CustomIndicator } from "@/lib/indicators/custom-schema";
import { AiBuilderPanel } from "../strategy/AiBuilderPanel";
import { DEFAULT_CUSTOM_PORTFOLIO, type CustomPortfolio } from "@/lib/strategy/cross-market/custom";
import { useCallback, useEffect, useMemo, useState, useRef, type ReactNode } from "react";
import type { Stat, Stage } from "@/components/workspace/StatBar";
import { TabBar, KV, EmptyState } from "@/components/workspace/ui";
import { Segmented, Field as RailField, type RailPanel } from "@/components/workspace/EditorRail";
import { EquitySplitChart } from "@/components/workspace/EquitySplitChart";
import { OverfitChip, SplitTable } from "@/components/workspace/ResultsDock";
import { splitFromEquity, verdictFor, VERDICT_STYLE } from "@/components/workspace/overfit";
import { useElementSize } from "@/components/workspace/useElementSize";
import { MobileWorkspace } from "@/components/workspace/MobileWorkspace";
import { useIsMobile } from "@/lib/useIsMobile";
import { MarketSelector } from "../strategy/MarketSelector";
import { CrossMarketPaperPanel } from "./CrossMarketPaperPanel";
import { CrossMarketEquityChart } from "./CrossMarketEquityChart";

// ─── Types mirroring the API payloads ────────────────────────────────────────

type StrategyDefinition = {
  kind: string;
  label: string;
  description: string;
  defaults: Record<string, unknown>;
};

type UniverseSeries = {
  symbol: string;
  barCount: number;
  firstBar: string;
  lastBar: string;
};

type UniverseResponse = {
  exchange: string;
  timeframe: string;
  count: number;
  oldestBar: string | null;
  newestBar: string | null;
  series: UniverseSeries[];
};

type RebalanceRow = {
  time: string;
  index: number;
  equityBefore: number;
  turnover: number;
  feesPaid: number;
  skipped: string[];
  positionCount: number;
  targetWeights?: Record<string, number>;
  diagnostics?: Record<string, unknown>;
};

type AttributionRow = {
  symbol: string;
  realizedPnl: number;
  feesPaid: number;
  fundingPaid: number;
  tradedNotional: number;
  episodes: number;
  barsLong: number;
  barsShort: number;
};

type CrossMarketLog = {
  strategyKind: string;
  params: Record<string, unknown>;
  universe: {
    exchange: string;
    timeframe: string;
    requested: number;
    included: number;
    symbols: string[];
    excludedCount: number;
    excludedSample: Array<{ symbol: string; reason: string }>;
  };
  panel: {
    barCount: number;
    firstBar: string;
    lastBar: string;
    meanBreadth: number;
    fundingSymbols: number;
    fundingEvents: number;
  };
  scoredFrom: string;
  scoredTo: string;
  barCount: number;
  exposure: {
    meanGrossLeverage: number;
    maxGrossLeverage: number;
    meanNetExposure: number;
    meanPositionCount: number;
  };
  costs: { feesPaid: number; fundingPaid: number; meanTurnover: number };
  rebalances: RebalanceRow[];
  attribution: AttributionRow[];
  attributionTruncated: boolean;
  benchmarkCurve: Array<{ time: string; value: number }>;
  warnings: string[];
};

type RunRecord = {
  id: string;
  status: string;
  startTime: string | null;
  endTime: string | null;
  metrics: Record<string, number | null> | null;
  log: {
    requestedStartTime?: string;
    requestedEndTime?: string;
    initialCapital?: number;
    feeBps?: number;
    slippageBps?: number;
    includeFunding?: boolean;
    equityCurve?: Array<{ time: string; equity: number }>;
    dataSourceLabel?: string;
    error?: string;
    crossMarket?: CrossMarketLog;
  } | null;
};

export type ExistingStrategy = {
  id: string;
  name: string;
  crossMarketKind: string | null;
  params: unknown;
  universe: unknown;
  latestBacktest?: unknown;
  customIndicators?: CustomIndicator[];
};

// ─── Form state ──────────────────────────────────────────────────────────────

type FormState = {
  name: string;
  kind: string;
  exchange: string;
  timeframe: string;
  from: string;
  to: string;
  minBars: number;
  minCoverage: number;
  maxSymbols: string;
  symbols?: string[];
  initialCapital: number;
  feeBps: number;
  slippageBps: number;
  includeFunding: boolean;
  rebalanceEvery: number;
  volWindow: number;
  corrWindow: number;
  corrOverlap: number;
  shrinkage: number;
  minObservations: number;
  minUniverseSize: number;
  minDollarVolume: number;
  maxGrossLeverage: number;
  maxWeightPerAsset: number;
  minLegBeta: number;
};

const TIMEFRAMES = ["1m", "3m", "5m", "15m", "30m", "1h", "4h", "1d"] as const;

function todayISO(offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  return d.toISOString().slice(0, 10);
}

const INITIAL_FORM: FormState = {
  name: "Betting Against Beta (crypto perps)",
  kind: "betting-against-beta",
  exchange: "binance",
  timeframe: "1d",
  from: "2020-01-01",
  to: todayISO(),
  minBars: 120,
  minCoverage: 0.9,
  maxSymbols: "",
  initialCapital: 100_000,
  feeBps: 5,
  slippageBps: 10,
  includeFunding: true,
  rebalanceEvery: 20,
  volWindow: 365,
  corrWindow: 365,
  corrOverlap: 3,
  shrinkage: 0.6,
  minObservations: 120,
  minUniverseSize: 20,
  minDollarVolume: 1_000_000,
  maxGrossLeverage: 4,
  maxWeightPerAsset: 0.15,
  minLegBeta: 0.25,
};

// ─── Formatters ──────────────────────────────────────────────────────────────

const pct = (v: unknown, digits = 2) =>
  typeof v === "number" && Number.isFinite(v) ? `${v.toFixed(digits)}%` : "—";
const signedPct = (v: unknown, digits = 2) =>
  typeof v === "number" && Number.isFinite(v)
    ? `${v >= 0 ? "+" : ""}${v.toFixed(digits)}%`
    : "—";
const num = (v: unknown, digits = 2) =>
  typeof v === "number" && Number.isFinite(v) ? v.toFixed(digits) : "—";
const usd = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v)
    ? `$${Math.round(v).toLocaleString()}`
    : "—";
const ticker = (symbol: string) => symbol.split("/")[0];

// ─── Component ───────────────────────────────────────────────────────────────

function initialForm(strategy: ExistingStrategy): FormState {
  const p = (strategy.params ?? {}) as Record<string, unknown>;
  const beta = (p.beta ?? {}) as Record<string, unknown>;
  const u = (strategy.universe ?? {}) as Record<string, unknown>;
  const form = { ...INITIAL_FORM, name: strategy.name, kind: strategy.crossMarketKind ?? "equal-weight" };
  for (const key of Object.keys(form) as Array<keyof FormState>) {
    if (typeof form[key] === "number") {
      const value = beta[key] ?? p[key] ?? u[key];
      if (typeof value === "number") Object.assign(form, { [key]: value });
    }
  }
  if (form.kind === "graph-portfolio") {
    form.maxWeightPerAsset = Number(p.maxWeightPerAsset ?? 1);
    form.rebalanceEvery = Number(p.rebalanceEvery ?? 1);
    form.minUniverseSize = Number(p.minUniverseSize ?? 2);
    form.maxGrossLeverage = Number(p.maxGrossLeverage ?? 1);
  }
  if (form.kind === "equal-weight") {
    form.minUniverseSize = typeof p.minUniverseSize === "number" ? p.minUniverseSize : 2;
    form.maxGrossLeverage = typeof p.maxGrossLeverage === "number" ? p.maxGrossLeverage : 1;
  }
  if (typeof u.exchange === "string") form.exchange = u.exchange;
  if (typeof u.timeframe === "string") form.timeframe = u.timeframe;
  form.maxSymbols = typeof u.maxSymbols === "number" ? String(u.maxSymbols) : "";
  form.symbols = Array.isArray(u.symbols) ? u.symbols as string[] : undefined;
  const previous = strategy.latestBacktest as RunRecord | null | undefined;
  const from = previous?.log?.requestedStartTime ?? previous?.log?.crossMarket?.panel.firstBar;
  const to = previous?.log?.requestedEndTime;
  if (from) form.from = from.slice(0, 10);
  else if (form.kind === "equal-weight") form.from = todayISO(-365);
  if (to) form.to = to.slice(0, 10);
  else if (previous?.endTime) form.to = new Date(new Date(previous.endTime).getTime() + 86_400_000).toISOString().slice(0, 10);
  if (previous?.log?.initialCapital != null) form.initialCapital = previous.log.initialCapital;
  if (previous?.log?.feeBps != null) form.feeBps = previous.log.feeBps;
  if (previous?.log?.slippageBps != null) form.slippageBps = previous.log.slippageBps;
  if (previous?.log?.includeFunding != null) form.includeFunding = previous.log.includeFunding;
  return form;
}

export function CrossMarketWorkspace({ strategy, pythonRequestKey, saveRequestKey, onSaveSuccess, onError, onBusyChange, renderHeader, mobile, onCreateIndicator, seedPrompt, onSeedConsumed }: {
  strategy: ExistingStrategy;
  pythonRequestKey?: number;
  saveRequestKey?: number;
  renderHeader: (stats: Stat[], stage: Stage) => ReactNode;
  /** Header pieces for the phone layout, which draws its own header. */
  mobile: { name: string; saveStatus: "idle" | "saving" | "saved" | "error"; onRename: (name: string) => Promise<void>; onDelete: () => void; onDuplicate?: () => void; onShare?: () => void; banners: ReactNode };
  onCreateIndicator: () => void;
  seedPrompt?: string | null;
  onSeedConsumed?: () => void;
  onSaveSuccess: () => void;
  onError: (message: string) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const tr = useUITranslation();
  const isMobile = useIsMobile();
  const [mobileTab, setMobileTab] = useState("chart");
  const [mobileSettings, setMobileSettings] = useState<string | null>(null);
  const [rulesMode, setRulesMode] = useState<"graph" | "python">(strategy.crossMarketKind === "python-portfolio" ? "python" : "graph");
  const [form, setForm] = useState<FormState>(() => initialForm(strategy));
  const [graphOpen,setGraphOpen]=useState(false);
  const [graph,setGraph]=useState<MarketGraph>(()=>(strategy.params as {graph?:MarketGraph}|null)?.graph??{nodes:[],edges:[]});
  const [pythonCode, setPythonCode] = useState(() => (strategy.params as {code?:string}|null)?.code ?? PORTFOLIO_PYTHON_TEMPLATE);
  const [pythonWarmup, setPythonWarmup] = useState(() => (strategy.params as {warmupBars?:number}|null)?.warmupBars ?? (strategy.crossMarketKind === "graph-portfolio" ? 0 : 60));
  const [paperBusy, setPaperBusy] = useState(false);
  const [customRules, setCustomRules] = useState<CustomPortfolio>(() => strategy.crossMarketKind === "custom-portfolio" ? strategy.params as CustomPortfolio : DEFAULT_CUSTOM_PORTFOLIO);
  const [definitions, setDefinitions] = useState<StrategyDefinition[]>([]);
  const [universe, setUniverse] = useState<UniverseResponse | null>(null);
  const [universeError, setUniverseError] = useState<string | null>(null);
  const [run, setRun] = useState<RunRecord | null>((strategy.latestBacktest as RunRecord) ?? null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const strategyId = strategy.id;
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [trainFraction, setTrainFractionState] = useState(0.7);
  useEffect(() => {
    try {
      const n = Number(localStorage.getItem(`qb:trainFraction:${strategy.id}`));
      if (Number.isFinite(n) && n > 0 && n < 1) setTrainFractionState(n);
    } catch { /* ignore */ }
  }, [strategy.id]);
  const setTrainFraction = (v: number) => {
    setTrainFractionState(v);
    try { localStorage.setItem(`qb:trainFraction:${strategy.id}`, String(v)); } catch { /* ignore */ }
  };

  const pythonEditorRef = useRef<HTMLTextAreaElement>(null);
  const set = useCallback(
    <K extends keyof FormState>(key: K, value: FormState[K]) =>
      setForm((f) => ({ ...f, [key]: value })),
    [],
  );

  // ── Load available strategies ───────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    fetch("/api/cross-market/strategies")
      .then((r) => r.json())
      .then((data) => {
        if (!cancelled && Array.isArray(data.strategies)) setDefinitions(data.strategies);
      })
      .catch(() => {
        /* the form still works with the default kind */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // ── Load the stored universe for the chosen exchange/timeframe ──────────
  useEffect(() => {
    let cancelled = false;
    setUniverse(null);
    setUniverseError(null);
    const qs = new URLSearchParams({
      exchange: form.exchange,
      timeframe: form.timeframe,
      minBars: String(form.minBars),
    });
    fetch(`/api/cross-market/universe?${qs}`)
      .then(async (r) => {
        const data = await r.json();
        if (!r.ok) throw new Error(data.error ?? `HTTP ${r.status}`);
        return data as UniverseResponse;
      })
      .then((data) => {
        if (!cancelled) setUniverse(data);
      })
      .catch((e) => {
        if (!cancelled) setUniverseError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [form.exchange, form.timeframe, form.minBars]);

  const definition = definitions.find((d) => d.kind === form.kind);

  const payload = useMemo(
    () => ({
      universe: {
        exchange: form.exchange,
        timeframe: form.timeframe,
        minBars: form.minBars,
        minCoverage: form.minCoverage,
        ...(form.symbols !== undefined ? { symbols: form.symbols } : {}),
        ...(form.maxSymbols.trim() !== "" && Number(form.maxSymbols) > 0
          ? { maxSymbols: Number(form.maxSymbols) }
          : {}),
      },
      params: form.kind === "graph-portfolio" ? {graph,warmupBars:pythonWarmup,maxWeightPerAsset:form.maxWeightPerAsset,rebalanceEvery:form.rebalanceEvery,maxGrossLeverage:form.maxGrossLeverage,minUniverseSize:form.minUniverseSize} : form.kind === "python-portfolio" ? {code:pythonCode,warmupBars:pythonWarmup,rebalanceEvery:form.rebalanceEvery,minUniverseSize:form.minUniverseSize,maxGrossLeverage:form.maxGrossLeverage,maxWeightPerAsset:form.maxWeightPerAsset,indicators:strategy.customIndicators ?? []} : form.kind === "custom-portfolio" ? { ...customRules, rebalanceEvery: form.rebalanceEvery, minUniverseSize: form.minUniverseSize, maxGrossLeverage: form.maxGrossLeverage, maxWeightPerAsset: form.maxWeightPerAsset } : {
        ...(strategy.params as Record<string, unknown> ?? {}),
        rebalanceEvery: form.rebalanceEvery,
        minUniverseSize: form.minUniverseSize,
        minDollarVolume: form.minDollarVolume,
        maxGrossLeverage: form.maxGrossLeverage,
        maxWeightPerAsset: form.maxWeightPerAsset,
        minLegBeta: form.minLegBeta,
        beta: {
          ...((strategy.params as { beta?: object } | null)?.beta ?? {}),
          volWindow: form.volWindow,
          corrWindow: form.corrWindow,
          corrOverlap: form.corrOverlap,
          shrinkage: form.shrinkage,
          minObservations: form.minObservations,
        },
      },
    }),
    [graph, form, strategy.params, strategy.customIndicators, customRules, pythonCode, pythonWarmup],
  );

  const [converting, setConverting] = useState(false);
  const modelParametersInSource = form.kind === "graph-portfolio" ? graph.nodes.some(n => n.kind === "portfolio")
    : form.kind === "python-portfolio" && /^\s*\w+\.portfolio\(/m.test(pythonCode);
  const selectKind = useCallback(async (kind: string) => {
    if (running || paperBusy || converting) return;
    if (kind === "graph-portfolio" && form.kind === "python-portfolio") {
      setConverting(true);
      try {
        const response = await fetch("/api/cross-market/convert", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: pythonCode }),
        });
        const result = await response.json();
        if (!response.ok) throw Error(result.error);
        setGraph(result.graph);
      } catch (err) {
        onError(tr(err instanceof Error ? err.message : "Invalid Python source"));
        return;
      } finally {
        setConverting(false);
      }
    } else if (kind === "python-portfolio" && form.kind === "graph-portfolio") {
      const code = portfolioSource(graph);
      if (code.length > 50000) { onError(tr("Portfolio Python source exceeds 50000 characters.")); return; }
      setPythonCode(code);
    } else if ((kind === "graph-portfolio" || kind === "python-portfolio") &&
        (form.kind === "equal-weight" || form.kind === "custom-portfolio" || form.kind === "betting-against-beta")) {
      const modelGraph: MarketGraph = { nodes: [{id:"model", kind:"portfolio", model:form.kind,
        settings:payload.params, x:0, y:0, params:{}}], edges:[] };
      setGraph(modelGraph);
      if (kind === "python-portfolio") setPythonCode(portfolioSource(modelGraph));
      setPythonWarmup(0);
    } else if (kind !== form.kind) {
      setForm(f => ({ ...f, kind, maxWeightPerAsset: 1, minUniverseSize: kind === "betting-against-beta" ? 20 : 2,
        maxGrossLeverage: kind === "betting-against-beta" ? 4 : 1 }));
      if (kind === "graph-portfolio") setPythonWarmup(0);
      if (kind === "graph-portfolio") setGraphOpen(true);
      return;
    }
    setForm(f => ({ ...f, kind }));
    setGraphOpen(kind === "graph-portfolio");
  }, [running, paperBusy, converting, form.kind, pythonCode, graph, onError, payload.params, tr]);
  const lastPythonRequest = useRef(pythonRequestKey);
  useEffect(()=>{
    if (pythonRequestKey === lastPythonRequest.current) return;
    lastPythonRequest.current = pythonRequestKey;
    if (running || paperBusy) { onError("Stop the current run before editing Python strategy."); return; }
    void selectKind("python-portfolio");
  },[pythonRequestKey,running,paperBusy,onError,selectKind]);
  useEffect(()=>{if(form.kind === "python-portfolio" && pythonRequestKey) {pythonEditorRef.current?.scrollIntoView({block:"center"});pythonEditorRef.current?.focus();}},[form.kind,pythonRequestKey]);

  const saveConfiguration = useCallback(async () => {
    if (paperBusy) throw new Error("Stop paper trading before editing the strategy.");
    if (form.symbols !== undefined && form.symbols.length < 2) throw new Error("Select at least two markets.");
    const res = await fetch(`/api/strategies/${strategyId}`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: form.name, language: "cross_market", crossMarketKind: form.kind,
        params: payload.params, universe: payload.universe }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error ?? "Could not save strategy");
    onSaveSuccess();
  }, [form, payload, strategyId, paperBusy, onSaveSuccess]);

  const lastSaveRequest = useRef(saveRequestKey);
  useEffect(() => {
    if (saveRequestKey === lastSaveRequest.current) return;
    lastSaveRequest.current = saveRequestKey;
    void saveConfiguration().catch(e => onError(e.message));
  }, [saveRequestKey, saveConfiguration, onError]);

  const handleRun = useCallback(async () => {
    setRunning(true); setError(null); setRun(null);
    try {
      await saveConfiguration();
      const id = strategyId;
      const res = await fetch(`/api/strategies/${id}/backtests`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          startTime: new Date(`${form.from}T00:00:00Z`).toISOString(),
          endTime: new Date(`${form.to}T00:00:00Z`).toISOString(),
          initialCapital: form.initialCapital,
          feeBps: form.feeBps,
          slippageBps: form.slippageBps,
          includeFunding: form.includeFunding,
          params: payload.params,
          universe: payload.universe,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? `Backtest failed (HTTP ${res.status})`);
      setRun(data as RunRecord);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  }, [form, payload, strategyId, saveConfiguration]);

  const cm = run?.log?.crossMarket ?? null;
  const metrics = run?.metrics ?? null;
  const equityCurve = useMemo(
    () => (run?.log?.equityCurve ?? []).map((p) => ({ time: p.time, value: p.equity })),
    [run],
  );

  const configuration = (
    <fieldset disabled={running || paperBusy} className="min-w-0 disabled:opacity-60">
      {/* ── Configuration ────────────────────────────────────────────────── */}
      <section className="flex flex-col">
        <div className="flex flex-wrap items-end gap-4">
          <Field label={tr("Model")} className="w-full">
            <select
              value={form.kind}
              disabled={converting}
              onChange={(e) => void selectKind(e.target.value)}
              className="field-input"
            >
              {(definitions.length > 0
                ? definitions
                : [{ kind: form.kind, label: "Betting Against Beta", description: "", defaults: {} }]
              ).map((d) => (
                <option key={d.kind} value={d.kind}>
                  {tr(d.label)}
                </option>
              ))}
            </select>
          </Field>

        </div>

        {definition?.description && (
          <p className="mt-3 max-w-4xl text-[12px] leading-relaxed text-ink-3">
            {tr(definition.description)}
          </p>
        )}

        <div className="mt-4 border-t border-line pt-4">
          <MarketSelector value={{ mode: "multiple", exchange: form.exchange, instrument: "BTC-PERP", symbols: form.symbols }}
            timeframe={form.timeframe} minBars={form.minBars} allowModeChange={false}
            onChange={value => setForm(f => ({ ...f, exchange: value.exchange, symbols: value.symbols }))} />
        </div>
        <div className="mt-4 grid grid-cols-2 gap-4 border-t border-line pt-4 ">
          <Field label={tr("Bar size")}>
            <select
              value={form.timeframe}
              onChange={(e) => set("timeframe", e.target.value)}
              className="field-input"
            >
              {TIMEFRAMES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </Field>
          <Field label={tr("Capital")}>
            <input
              type="number"
              value={form.initialCapital}
              onChange={(e) => set("initialCapital", Number(e.target.value))}
              className="field-input"
            />
          </Field>
          <Field label={tr("Rebalance (bars)")} hint={tr("20 daily bars ≈ monthly")}>
            <input
              type="number"
              min={1}
              disabled={modelParametersInSource} value={form.rebalanceEvery}
              onChange={(e) => set("rebalanceEvery", Number(e.target.value))}
              className="field-input"
            />
          </Field>
          <Field label={tr("Fee (bps)")}>
            <input
              type="number"
              min={0}
              value={form.feeBps}
              onChange={(e) => set("feeBps", Number(e.target.value))}
              className="field-input"
            />
          </Field>
          <Field label={tr("Slippage (bps)")}>
            <input
              type="number"
              min={0}
              value={form.slippageBps}
              onChange={(e) => set("slippageBps", Number(e.target.value))}
              className="field-input"
            />
          </Field>
          <Field label={tr("Max gross leverage")} hint={form.kind === "betting-against-beta" ? tr("both legs scale together") : tr("total portfolio exposure")}>
            <input
              type="number"
              step={0.5}
              min={0.5}
              disabled={modelParametersInSource} value={form.maxGrossLeverage}
              onChange={(e) => set("maxGrossLeverage", Number(e.target.value))}
              className="field-input"
            />
          </Field>
          {form.kind === "betting-against-beta" && <>
          <Field label={tr("Min $ volume")} hint={tr("median over 30 bars")}>
            <input
              type="number"
              min={0}
              step={100_000}
              value={form.minDollarVolume}
              onChange={(e) => set("minDollarVolume", Number(e.target.value))}
              className="field-input"
            />
          </Field>
          </>}
          <Field label={tr("Funding")}>
            <label className="flex h-[30px] items-center gap-2 text-[12px] text-ink-2">
              <input
                type="checkbox"
                checked={form.includeFunding}
                onChange={(e) => set("includeFunding", e.target.checked)}
              />
              {tr("charge perp funding")}
            </label>
          </Field>
          <Field label={tr("Max symbols")} hint={tr("blank = all stored")}>
            <input
              type="number"
              min={2}
              placeholder={tr("all")}
              value={form.maxSymbols}
              onChange={(e) => set("maxSymbols", e.target.value)}
              className="field-input"
            />
          </Field>
        </div>

        {/* ── Advanced: beta estimation ─────────────────────────────────── */}
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="mt-3 text-[12px] text-accent-ink hover:underline"
        >
          {showAdvanced ? tr("Hide") : tr("Show")} {tr("advanced settings")}
        </button>

        {showAdvanced && (
          <div className="mt-3 grid grid-cols-2 gap-4 border-t border-line pt-4 ">
            {form.kind === "betting-against-beta" && <>
            <Field label={tr("Vol window")} hint={tr("bars of daily returns")}>
              <input
                type="number"
                value={form.volWindow}
                onChange={(e) => set("volWindow", Number(e.target.value))}
                className="field-input"
              />
            </Field>
            <Field label={tr("Corr window")}>
              <input
                type="number"
                value={form.corrWindow}
                onChange={(e) => set("corrWindow", Number(e.target.value))}
                className="field-input"
              />
            </Field>
            <Field label={tr("Corr overlap")} hint={tr("3 absorbs async trading")}>
              <input
                type="number"
                min={1}
                value={form.corrOverlap}
                onChange={(e) => set("corrOverlap", Number(e.target.value))}
                className="field-input"
              />
            </Field>
            <Field label={tr("Shrinkage")} hint={tr("0.6 = paper; 1 = raw")}>
              <input
                type="number"
                step={0.05}
                min={0}
                max={1}
                value={form.shrinkage}
                onChange={(e) => set("shrinkage", Number(e.target.value))}
                className="field-input"
              />
            </Field>
            <Field label={tr("Min observations")}>
              <input
                type="number"
                value={form.minObservations}
                onChange={(e) => set("minObservations", Number(e.target.value))}
                className="field-input"
              />
            </Field>
            </>}
            <Field label={tr("Min universe size")}>
              <input
                type="number"
                disabled={modelParametersInSource} value={form.minUniverseSize}
                onChange={(e) => set("minUniverseSize", Number(e.target.value))}
                className="field-input"
              />
            </Field>
            <Field label={tr("Min bars stored")}>
              <input
                type="number"
                value={form.minBars}
                onChange={(e) => set("minBars", Number(e.target.value))}
                className="field-input"
              />
            </Field>
            <Field label={tr("Min coverage")} hint={tr("0–1, within lifetime")}>
              <input
                type="number"
                step={0.05}
                min={0}
                max={1}
                value={form.minCoverage}
                onChange={(e) => set("minCoverage", Number(e.target.value))}
                className="field-input"
              />
            </Field>
            {form.kind === "betting-against-beta" && <>
            <Field label={tr("Max weight / asset")}>
              <input
                type="number"
                step={0.01}
                min={0.01}
                max={1}
                value={form.maxWeightPerAsset}
                onChange={(e) => set("maxWeightPerAsset", Number(e.target.value))}
                className="field-input"
              />
            </Field>
            <Field label={tr("Min leg beta")} hint={tr("floors 1/β leverage")}>
              <input
                type="number"
                step={0.05}
                min={0.01}
                value={form.minLegBeta}
                onChange={(e) => set("minLegBeta", Number(e.target.value))}
                className="field-input"
              />
            </Field>
            </>}
          </div>
        )}

        {/* ── Universe status + run ─────────────────────────────────────── */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
          <div className="text-[12px] text-ink-3">
            {universeError ? (
              <span className="text-loss">{tr("Universe unavailable:")} {tr(universeError)}</span>
            ) : universe ? (
              <>
                <span className="font-semibold text-ink-1">
                  {universe.count} {tr("instruments")}
                </span>{" "}
                {tr("stored for")} {universe.exchange} {universe.timeframe} {tr("with ≥")}{form.minBars}{" "}
                {tr("bars")}
                {universe.oldestBar && (
                  <>
                    {tr(", from")} {universe.oldestBar.slice(0, 10)} {tr("to")}{" "}
                    {universe.newestBar?.slice(0, 10)}
                  </>
                )}
                {universe.count === 0 && (
                  <>
                    {" "}
                    {tr("— backfill first:")}{" "}
                    <code className="rounded bg-surface-alt px-1 py-0.5 font-code text-[11px]">
                      npx tsx scripts/ingest-universe.ts --timeframe {form.timeframe}
                    </code>
                  </>
                )}
              </>
            ) : (
              tr("Reading stored universe…")
            )}
          </div>

        </div>

        {running && (
          <p className="mt-2 text-[11.5px] text-ink-3">
            {tr("Loading the panel and estimating a beta per instrument per rebalance. A full six-year daily run over 500 instruments takes a minute or two.")}
          </p>
        )}
        {error && (
          <p className="mt-3 rounded-md border border-loss/30 bg-loss-bg px-3 py-2 text-[12px] text-loss">
            {tr(error)}
          </p>
        )}
      </section>

    </fieldset>
  );

  const [panel, setPanel] = useState<RailPanel>("strategy");
  const [mode, setMode] = useState<"ai" | "graph" | "python">("ai");
  const [dock, setDock] = useState<"performance" | "positions" | "paper" | "activity">("performance");
  const [records, setRecords] = useState<"backtest" | "paper" | "live">("backtest");
  const [chartTab, setChartTab] = useState<"equity" | "markets">("equity");
  const chartBox = useElementSize<HTMLDivElement>();

  const rebalanceTimes = useMemo(() => (cm?.rebalances ?? []).map((r) => r.time), [cm]);
  const split = useMemo(
    () => (run?.log?.equityCurve ? splitFromEquity(run.log.equityCurve, trainFraction, rebalanceTimes) : null),
    [run, trainFraction, rebalanceTimes],
  );
  const verdict = metrics ? verdictFor(split, split ? null : "The run is too short to hold back an out-of-sample segment.") : null;
  const lastWeights = useMemo(() => {
    const r = [...(cm?.rebalances ?? [])].reverse().find((x) => x.targetWeights && Object.keys(x.targetWeights).length > 0);
    return r ? { time: r.time, rows: Object.entries(r.targetWeights!).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])) } : null;
  }, [cm]);
  const attributionBy = useMemo(() => new Map((cm?.attribution ?? []).map((a) => [a.symbol, a])), [cm]);

  const stats: Stat[] = [
    {
      label: "Universe",
      value: `${form.symbols ? tr("{n} markets", { n: form.symbols.length }) : tr("All stored")} · ${form.timeframe}`,
      tip: "Survivors only unless delisted symbols are ingested",
    },
  ];
  if (metrics) {
    stats.push({ label: "Return", value: signedPct(metrics.totalReturnPct), color: metrics.totalReturnPct != null && metrics.totalReturnPct < 0 ? "var(--red)" : "var(--green)", tip: "Last backtest, full period" });
    if (split && typeof split.train.metrics?.sharpe === "number" && typeof split.test.metrics?.sharpe === "number") {
      stats.push({ label: "Sharpe IS → OOS", value: `${num(split.train.metrics.sharpe)} → ${num(split.test.metrics.sharpe)}`, color: verdict ? VERDICT_STYLE[verdict.level].fg : undefined, tip: "In-sample vs out-of-sample, one continuous run" });
    } else {
      stats.push({ label: "Sharpe", value: num(metrics.sharpe), tip: "Annualised, full period" });
    }
    stats.push({ label: "Max drawdown", value: `−${pct(metrics.maxDrawdownPct)}`, color: "var(--red)", tip: "Peak to trough" });
    stats.push({ label: "Win rate", value: pct((metrics.winRate ?? 0) * 100, 0), tip: "Per position" });
    if (verdict) stats.push({ label: "Overfit check", value: `${VERDICT_STYLE[verdict.level].icon} ${tr(verdict.stat)}`, color: VERDICT_STYLE[verdict.level].fg, tip: verdict.title });
  }
  const stage: Stage = paperBusy ? "Paper" : run?.status === "completed" || metrics ? "Backtested" : "Draft";

  const recordRows = (cm?.rebalances ?? []).slice().reverse();
  const maxTurnover = Math.max(1e-9, ...recordRows.map((r) => r.turnover));
  const canRun = !(running || paperBusy || !universe || universe.count === 0 || (form.symbols !== undefined && form.symbols.length < 2));

  const graphSummary = (
    <div className="flex flex-col gap-2.5">
      <KV k={tr("Model")} v={tr(definition?.label ?? form.kind)} />
      {definition?.description && <div className="text-[12.5px] leading-[1.5] text-ink-2">{tr(definition.description)}</div>}
      <KV k={tr("Rebalance every")} v={tr("{n} bars", { n: form.rebalanceEvery })} />
      <KV k={tr("Max gross leverage")} v={`${form.maxGrossLeverage}×`} />
      <KV k={tr("Max weight / market")} v={`${Math.round(form.maxWeightPerAsset * 100)}%`} />
      {form.kind === "graph-portfolio" && <KV k={tr("Graph")} v={tr("{n} nodes · {e} links", { n: graph.nodes.length, e: graph.edges.length })} />}
      <button type="button" disabled={running || paperBusy || converting} onClick={() => { if (form.kind === "graph-portfolio") setGraphOpen(true); else void selectKind("graph-portfolio"); }} className="hl-btn-primary h-9">
        {tr(form.kind === "graph-portfolio" ? "Open graph editor" : "Convert to graph & edit")}
      </button>
      {paperBusy && <div className="text-[12px] text-ink-3">{tr("Stop paper trading to change markets or parameters.")}</div>}
    </div>
  );

  const pythonPanel = form.kind === "python-portfolio" ? (
    <fieldset disabled={running || paperBusy} className="flex flex-col gap-2.5">
      <label className="flex flex-col gap-1.5 text-[12px] text-ink-3">
        {tr(pythonCode.includes("def build_portfolio(") ? "Python portfolio · build_portfolio(qb)" : "Python portfolio · decide(history)")}
        <textarea ref={pythonEditorRef} aria-label={tr("Portfolio Python source")} className="hl-code h-72 w-full resize-y rounded-lg bg-[#0d171c] p-3 text-[11.5px] leading-[1.65] text-[#d1d9db] outline-none" spellCheck={false} disabled={converting} value={pythonCode} onChange={e => setPythonCode(e.target.value)} />
      </label>
      <RailField label={tr("Warmup bars")}><input aria-label={tr("Python warmup bars")} type="number" min={0} max={2000} className="w-[110px] bg-transparent text-right text-ink-1 outline-none" disabled={modelParametersInSource} value={pythonWarmup} onChange={e=>setPythonWarmup(Number(e.target.value))}/></RailField>
      <RailField label={tr("Per-market weight cap")}><input aria-label={tr("Python per-market cap")} type="number" min={0.001} max={1} step={0.05} className="w-[110px] bg-transparent text-right text-ink-1 outline-none" disabled={modelParametersInSource} value={form.maxWeightPerAsset} onChange={e=>set("maxWeightPerAsset",Number(e.target.value))}/></RailField>
      <div className="text-[12px] leading-[1.5] text-ink-2">
        {pythonCode.includes("def build_portfolio(") ? tr("Edit the portfolio rules here. Open the graph to view your changes.") : <>{tr("Return signed equity weights, an empty dict to exit, or None to hold. History includes closed bars only. Use")} <code>{'indicator("id", history[symbol])'}</code> {tr("for attached custom indicators. Keep decisions deterministic; fills occur next open. Save before running.")}</>}
      </div>
      <button type="button" onClick={() => void saveConfiguration().then(() => onError("")).catch(e => onError(e.message))} className="hl-btn-primary h-9">{tr("Save Python")}</button>
    </fieldset>
  ) : (
    <div className="flex flex-col gap-2.5">
      <pre className="hl-code max-h-[260px] overflow-auto rounded-lg bg-[#0d171c] p-3 text-[11.5px] leading-[1.65] text-[#d1d9db]">{(form.kind === "graph-portfolio" ? portfolioSource(graph) : "# " + tr("This model is configured with settings. Convert it to Python to edit the code.")).split("\n").slice(0, 18).join("\n")}</pre>
      <button type="button" disabled={running || paperBusy || converting} onClick={() => void selectKind("python-portfolio")} className="hl-btn-primary h-9">{tr("Convert to Python & edit")}</button>
    </div>
  );

  const aiPanel = <AiBuilderPanel strategyId={strategyId} disabled={paperBusy}
    options={{...(form.from && {startTime:new Date(form.from+"T00:00:00Z").toISOString()}),...(form.to && {endTime:new Date(form.to+"T00:00:00Z").toISOString()}),
      initialCapital:form.initialCapital,feeBps:form.feeBps,slippageBps:form.slippageBps,includeFunding:form.includeFunding}}
    seedPrompt={seedPrompt} onSeedConsumed={onSeedConsumed}/>;

  const showPaperDock = () => { setDock("paper"); setMobileTab("results"); };
  const openSetup = () => (isMobile ? setMobileSettings("setup") : setPanel("setup"));

  const chartSection = (
    <section aria-label={tr("Chart")} className="hl-panel flex min-h-0 min-w-0 flex-[999_1_480px] flex-col">
      <TabBar label={tr("Chart view")} value={chartTab} onChange={setChartTab} tabs={[{ id: "equity", label: tr("Equity") }, { id: "markets", label: tr("Markets") }]}>
        <span className="ml-auto hidden self-center pr-3 text-[12px] text-ink-3 sm:inline">{tr("Strategy vs equal-weight universe · log scale")}</span>
      </TabBar>
      <div ref={chartBox.ref} className="relative min-h-0 flex-1 overflow-hidden">
        {chartTab === "equity" ? (
          run && cm && equityCurve.length > 1 ? (
            <div className="absolute inset-0 p-2">
              <CrossMarketEquityChart equityCurve={equityCurve} benchmarkCurve={cm.benchmarkCurve} height={Math.max(200, chartBox.height - 44)} />
            </div>
          ) : (
            <EmptyState
              title={tr(running ? "Running portfolio backtest…" : "Test your markets together")}
              body={tr(running ? "Loading the panel and estimating weights per rebalance. Large universes take a minute or two." : "Run a backtest to see portfolio equity against the equal-weight universe.")}
              action={!running && <button type="button" onClick={handleRun} disabled={!canRun} className="hl-btn-primary h-8 px-4">{tr("Run backtest")}</button>}
            />
          )
        ) : (
          <div className="absolute inset-0 overflow-auto p-2"><ResearchChart strategyId={strategyId} universe={payload.universe} indicators={strategy.customIndicators ?? []} /></div>
        )}
      </div>
    </section>
  );

  const recordsSection = (
    <section aria-label={tr("Trade records")} className={isMobile ? "flex min-h-0 flex-1 flex-col overflow-hidden pb-14" : "hl-panel flex min-h-0 w-full max-w-[300px] shrink-0 flex-col overflow-hidden xl:w-[290px]"}>
      <TabBar stretch label={tr("Trade records")} value={records} onChange={setRecords} tabs={[{ id: "backtest", label: tr("Backtest") }, { id: "paper", label: tr("Paper") }, { id: "live", label: tr("Live") }]} />
      {records === "backtest" ? (
        <>
          <div className="flex h-[38px] shrink-0 items-center justify-between border-b border-line-hair px-2.5 text-[12.5px]">
            <span>{tr("Rebalances")}</span>
            <span className="text-ink-3">{tr("{n} total", { n: cm?.rebalances.length ?? 0 })}</span>
          </div>
          <div className="grid shrink-0 grid-cols-[1.1fr_0.8fr_1fr] px-2.5 pb-1 pt-[7px] text-[12px] text-ink-3">
            <span>{tr("Date")}</span><span className="text-right">{tr("Positions")}</span><span className="text-right">{tr("Turnover")}</span>
          </div>
          {recordRows.length === 0 ? (
            <EmptyState title={tr(running ? "Running…" : "No backtest yet")} body={tr("Rebalances appear here after a run.")} />
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto">
              {recordRows.map((r) => (
                <div key={r.index} className="hl-row relative grid grid-cols-[1.1fr_0.8fr_1fr] px-2.5 py-1 text-[12.5px]">
                  <span aria-hidden="true" className="absolute bottom-px right-0 top-px bg-accent-bg" style={{ width: `${Math.round((r.turnover / maxTurnover) * 100)}%` }} />
                  <span className="relative text-ink-2">{r.time.slice(0, 10)}</span>
                  <span className="relative text-right">{r.positionCount}</span>
                  <span className="relative text-right">{pct(r.turnover * 100, 0)}</span>
                </div>
              ))}
            </div>
          )}
          <div className="flex shrink-0 justify-between bg-surface-alt px-2.5 py-[7px] text-[12.5px]">
            <span><span className="text-ink-3">{tr("Win")}</span> {metrics ? pct((metrics.winRate ?? 0) * 100, 0) : "—"}</span>
            <span><span className="text-ink-3">{tr("Fees")}</span> {cm ? usd(cm.costs.feesPaid) : "—"}</span>
            <span><span className="text-ink-3">{tr("Funding")}</span> {cm ? usd(cm.costs.fundingPaid) : "—"}</span>
          </div>
        </>
      ) : records === "paper" ? (
        <EmptyState title={tr("Paper rebalances")} body={tr("Open the Paper session tab below to start, stop and follow the replay.")} action={<button type="button" onClick={showPaperDock} className="hl-btn-sage h-8 px-3">{tr("Open paper session")}</button>} />
      ) : (
        <EmptyState title={tr("No live trades")} body={tr("Live execution is not available yet. Fills will appear here once a strategy goes live.")} />
      )}
    </section>
  );

  const resultsSection = (
    <section aria-label={tr("Results")} className={isMobile ? "flex min-h-0 flex-1 flex-col" : "hl-panel flex h-[290px] shrink-0 flex-col"}>
      <TabBar
        className={isMobile ? "qb-no-scrollbar overflow-x-auto" : ""}
        label={tr("Results")}
        value={dock}
        onChange={setDock}
        tabs={[
          { id: "performance", label: tr("Performance") },
          { id: "positions", label: tr("Positions"), count: `(${lastWeights?.rows.length ?? 0})` },
          { id: "paper", label: tr("Paper session") },
          { id: "activity", label: tr("Activity") },
        ]}
      >
        {!isMobile && <div className="ml-auto flex items-center gap-3.5 pr-2.5 text-[12px] text-ink-2">
          <span className="text-ink-3">{tr("Period")}</span>
          <span>{form.from} → {form.to}</span>
        </div>}
      </TabBar>
      <div className={`flex min-h-0 flex-1 flex-col ${isMobile ? "overflow-y-auto pb-16" : "overflow-hidden"}`}>
        {dock === "performance" && (
          !metrics ? (
            <EmptyState title={tr(error ? "Backtest failed" : "No backtest yet")} body={error ? <span className="text-loss">{tr(error)}</span> : tr("Run a backtest to compare in-sample and out-of-sample results.")} />
          ) : (
            <div className="flex flex-wrap gap-6 overflow-y-auto px-4 pb-2 pt-2.5">
              <div className="min-w-0 flex-[1_1_360px]">
                <EquitySplitChart equity={run?.log?.equityCurve ?? []} benchmark={(cm?.benchmarkCurve ?? []).map((b) => ({ time: Math.floor(new Date(b.time).getTime() / 1000), value: b.value }))} splitTime={split?.splitTime} benchLabel={tr("Universe (EW)")} />
              </div>
              <div className="flex min-w-0 flex-[1_1_420px] flex-col gap-1.5">
                <OverfitChip split={split} unavailable={split ? null : "The run is too short to hold back an out-of-sample segment."} />
                {split ? <SplitTable split={split} /> : null}
                <div className="flex flex-wrap justify-between gap-2.5 text-[12px] text-ink-3">
                  <span>{tr("Split {a} / {b} by time · measured within one continuous run", { a: Math.round(trainFraction * 100), b: 100 - Math.round(trainFraction * 100) })}</span>
                  <button type="button" onClick={openSetup} className="text-accent-ink hover:underline">{tr("Change split →")}</button>
                </div>
              </div>
            </div>
          )
        )}
        {dock === "positions" && (
          !lastWeights ? (
            <EmptyState title={tr("No positions")} body={tr("Target weights from the latest rebalance appear here after a backtest.")} />
          ) : (
            <div className="overflow-auto">
              <table className="w-full border-collapse text-[12.5px]">
                <thead><tr className="text-left text-ink-3">{["Side", "Market", "Weight", "Realised P&L", "Episodes"].map((h) => <th key={h} className="sticky top-0 border-b border-line-hair bg-surface px-4 py-[9px] font-normal">{tr(h)}</th>)}</tr></thead>
                <tbody>
                  {lastWeights.rows.map(([sym, w]) => {
                    const a = attributionBy.get(sym);
                    return (
                      <tr key={sym} className="hl-row">
                        <td className="px-4 py-[6px]" style={{ color: w >= 0 ? "var(--green)" : "var(--red)" }}>{tr(w >= 0 ? "Long" : "Short")}</td>
                        <td className="px-4 py-[6px]">{ticker(sym)}</td>
                        <td className="px-4 py-[6px]">{signedPct(w * 100, 1)}</td>
                        <td className="px-4 py-[6px]" style={{ color: a ? (a.realizedPnl >= 0 ? "var(--green)" : "var(--red)") : undefined }}>{a ? usd(a.realizedPnl) : "—"}</td>
                        <td className="px-4 py-[6px] text-ink-2">{a?.episodes ?? "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <div className="px-4 py-2 text-[12px] text-ink-3">{tr("As of the last rebalance · {d}", { d: lastWeights.time.slice(0, 10) })}</div>
            </div>
          )
        )}
        <div className={dock === "paper" ? "min-h-0 flex-1 overflow-y-auto px-4 py-3" : "hidden"}>
          <CrossMarketPaperPanel strategyId={strategyId} active={dock === "paper"}
            onPrepare={saveConfiguration} initialCapital={form.initialCapital} feeBps={form.feeBps}
            slippageBps={form.slippageBps} includeFunding={form.includeFunding}
            onBusyChange={busy => { setPaperBusy(busy); onBusyChange(busy); }} />
        </div>
        {dock === "activity" && (
          <div className="overflow-y-auto py-1.5">
            {!cm ? <EmptyState title={tr("Nothing logged yet")} /> : (
              <>
                {cm.warnings.map((w, i) => (
                  <div key={`w${i}`} className="hl-row grid grid-cols-[150px_120px_1fr] gap-3 px-4 py-1.5 text-[12.5px]"><span className="text-ink-3">{cm.scoredTo.slice(0, 10)}</span><span className="text-sage-ink">{tr("Warning")}</span><span className="text-ink-2">{tr(w)}</span></div>
                ))}
                {cm.universe.excludedCount > 0 && <div className="hl-row grid grid-cols-[150px_120px_1fr] gap-3 px-4 py-1.5 text-[12.5px]"><span className="text-ink-3">{cm.scoredFrom.slice(0, 10)}</span><span className="text-sage-ink">{tr("Excluded")}</span><span className="text-ink-2">{tr("{n} candidate instruments were excluded for insufficient bars or coverage.", { n: cm.universe.excludedCount })}</span></div>}
                <div className="hl-row grid grid-cols-[150px_120px_1fr] gap-3 px-4 py-1.5 text-[12.5px]"><span className="text-ink-3">{cm.scoredFrom.slice(0, 10)}</span><span className="text-sage-ink">{tr("Universe")}</span><span className="text-ink-2">{tr("Stored instruments only. Delisted symbols are included only if they were backfilled.")}</span></div>
                <div className="hl-row grid grid-cols-[150px_120px_1fr] gap-3 px-4 py-1.5 text-[12.5px]"><span className="text-ink-3">{cm.scoredFrom.slice(0, 10)}</span><span className="text-ink-2">{tr("Costs")}</span><span className="text-ink-2">{tr("Fills at next bar open · {s} bps slippage · {f} bps fees · funding {fund}. No margin calls or liquidations are simulated.", { s: run?.log?.slippageBps ?? "—", f: run?.log?.feeBps ?? "—", fund: run?.log?.includeFunding === false ? tr("not charged") : tr("charged when stored") })}</span></div>
                {recordRows.slice(0, 40).map((r) => (
                  <div key={`r${r.index}`} className="hl-row grid grid-cols-[150px_120px_1fr] gap-3 px-4 py-1.5 text-[12.5px]"><span className="text-ink-3">{r.time.slice(0, 10)}</span><span className="text-ink-2">{tr("Rebalance")}</span><span className="text-ink-2">{tr("{p} positions · turnover {t} · equity {e}{s}", { p: r.positionCount, t: pct(r.turnover * 100, 0), e: usd(r.equityBefore), s: r.skipped.length ? ` · ${r.skipped.length} skipped` : "" })}</span></div>
                ))}
              </>
            )}
          </div>
        )}
      </div>
    </section>
  );

  const indicatorsContent = (
      <div className="flex flex-col gap-0.5">
        <div className="pb-1 text-[12px] text-ink-3">{tr("Custom indicators ({n})", { n: (strategy.customIndicators ?? []).length })}</div>
        {(strategy.customIndicators ?? []).map((ind) => (
          <div key={ind.id} className="hl-row flex justify-between rounded-md px-1 py-[7px] text-[12.5px]"><span>{ind.name}</span><span className="text-ink-3">Python</span></div>
        ))}
        {(strategy.customIndicators ?? []).length === 0 && <div className="py-1.5 text-[12.5px] text-ink-3">{tr("None attached. Use them in Python with indicator(\"id\", series).")}</div>}
        <button type="button" onClick={onCreateIndicator} className="hl-btn-primary mt-2.5 h-9">{tr("Create indicator")}</button>
      </div>
  );

  const setupContent = (
      <div className="flex flex-col gap-3.5">
        <fieldset className="flex flex-col gap-1.5">
          <legend className="pb-1.5 text-[12px] text-ink-3">{tr("Validation")}</legend>
          <RailField label={tr("Out-of-sample hold-out")}>
            <select value={String(Math.round((1 - trainFraction) * 100))} onChange={(e) => setTrainFraction(1 - Number(e.target.value) / 100)} className="w-[150px] bg-transparent text-right text-ink-1 outline-none">
              {[20, 30, 40, 50].map((p) => <option key={p} value={p}>{tr("Last {p}%", { p })}</option>)}
            </select>
          </RailField>
        </fieldset>
        <fieldset className="flex flex-col gap-1.5">
          <legend className="pb-1.5 text-[12px] text-ink-3">{tr("Backtest period")}</legend>
          <RailField label={tr("From")}><input type="date" value={form.from} onChange={(e) => set("from", e.target.value)} className="w-[150px] bg-transparent text-right text-ink-1 outline-none" /></RailField>
          <RailField label={tr("To")}><input type="date" value={form.to} onChange={(e) => set("to", e.target.value)} className="w-[150px] bg-transparent text-right text-ink-1 outline-none" /></RailField>
        </fieldset>
        {configuration}
        <button type="button" disabled={running || paperBusy} onClick={() => void saveConfiguration().catch(e => onError(e.message))} className="hl-btn-secondary h-9">{tr("Save settings")}</button>
      </div>
  );

  if (isMobile) {
    return (
      <>
        <MobileWorkspace
          name={mobile.name}
          subtitle={`${form.symbols ? tr("{n} markets", { n: form.symbols.length }) : tr("All stored")} · ${form.timeframe} · ${tr("Portfolio")}`}
          stage={stage}
          saveStatus={mobile.saveStatus}
          onRename={mobile.onRename}
          onDelete={mobile.onDelete}
          onDuplicate={mobile.onDuplicate}
          onShare={mobile.onShare}
          headline={metrics ? { label: tr("Backtest return"), value: signedPct(metrics.totalReturnPct), color: metrics.totalReturnPct != null && metrics.totalReturnPct < 0 ? "var(--red)" : "var(--green)" } : null}
          overfit={metrics ? { split, unavailable: split ? null : "The run is too short to hold back an out-of-sample segment." } : null}
          stats={stats.filter((x) => x.label !== "Universe" && x.label !== "Return" && x.label !== "Overfit check")}
          banners={<>{mobile.banners}{error && <div role="alert" className="shrink-0 bg-loss-bg px-4 py-2 text-[12.5px] text-loss-ink">{tr(error)}</div>}</>}
          tab={mobileTab}
          onTab={setMobileTab}
          tabs={[
            { id: "chart", label: "Chart", scroll: false, content: <div className="flex min-h-0 flex-1 flex-col pb-14">{chartSection}</div> },
            { id: "results", label: "Results", scroll: false, content: resultsSection },
            { id: "trades", label: "Rebalances", scroll: false, content: recordsSection },
            {
              id: "rules",
              label: "Rules",
              content: (
                <div className="flex flex-col gap-3 px-4 pb-20 pt-3">
                  <div role="tablist" aria-label={tr("Edit strategy with")} className="flex rounded-[9px] bg-surface-alt p-[3px]">
                    {(["graph", "python"] as const).map((m) => (
                      <button key={m} type="button" role="tab" aria-selected={rulesMode === m} onClick={() => setRulesMode(m)} className={`h-[34px] flex-1 rounded-[7px] text-[13px] ${rulesMode === m ? "bg-surface shadow-[0_1px_2px_rgba(4,6,12,0.08)]" : "text-ink-2"}`}>
                        {tr(m === "graph" ? "Graph" : "Python")}
                      </button>
                    ))}
                  </div>
                  {rulesMode === "graph" ? graphSummary : pythonPanel}
                </div>
              ),
            },
          ]}
          ai={aiPanel}
          settings={[
            { id: "setup", label: "Setup", content: setupContent },
            { id: "indicators", label: "Indicators", content: indicatorsContent },
          ]}
          settingsTab={mobileSettings}
          onSettingsTab={setMobileSettings}
          actions={
            <>
              <button type="button" onClick={() => { setMobileTab("results"); setDock("performance"); handleRun(); }} disabled={!canRun} className="hl-btn-primary h-11 flex-1 text-[14px]">
                {running ? tr("Running…") : tr("Run backtest")}
              </button>
              <button type="button" onClick={showPaperDock} className={`${paperBusy ? "hl-btn-sage" : "hl-btn-outline"} flex h-11 flex-1 items-center justify-center gap-1.5 text-[14px]`}>
                {paperBusy && <span className="h-1.5 w-1.5 rounded-full bg-[#145f56]" />}
                {tr(paperBusy ? "Paper running" : "Start paper")}
              </button>
            </>
          }
        />
        {graphOpen && !paperBusy && <MarketGraphEditor graph={graph} onChange={setGraph} symbols={form.symbols??universe?.series.map(s=>s.symbol)??[]} attached={strategy.customIndicators??[]} strategyId={strategyId} onDismiss={() => setGraphOpen(false)} onClose={async () => {await saveConfiguration(); setGraphOpen(false);}}/>}
      </>
    );
  }

  return (
    <div className="flex min-h-[760px] flex-1 flex-wrap gap-1 lg:h-[calc(100dvh-90px)] lg:min-h-[640px] lg:flex-none lg:flex-nowrap">
      <div className="flex min-h-0 min-w-0 flex-[999_1_720px] flex-col gap-1">
        {renderHeader(stats, stage)}
        <div className="flex min-h-[300px] flex-1 flex-wrap gap-1 md:flex-nowrap">
          {chartSection}

          {recordsSection}
        </div>

        {resultsSection}
      </div>

      <aside aria-label={tr("Strategy editor")} className="hl-panel flex min-h-0 w-full flex-col gap-3 p-3 lg:w-[360px] lg:shrink-0 xl:w-[380px]">
        <Segmented value={panel} onChange={setPanel} label={tr("Panel")} />
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
          {panel === "strategy" && (
            <>
              <div role="tablist" aria-label={tr("Edit strategy with")} className="flex shrink-0 border-b border-line-hair">
                {([["ai", "AI"], ["graph", "Graph"], ["python", "Python"]] as const).map(([id, l]) => (
                  <button key={id} type="button" role="tab" aria-selected={mode === id} onClick={() => setMode(id)} className="hl-tab h-[34px] flex-1">{tr(l)}</button>
                ))}
              </div>
              <div className="flex shrink-0 justify-between text-[12px]">
                <span className="text-ink-3">{tr("Same strategy, three editors")}</span>
                <span className="text-ink-2">{tr("Model: {m}", { m: tr(definition?.label ?? form.kind) })}</span>
              </div>
              {mode === "ai" && <div className="flex min-h-[320px] flex-1 flex-col">{aiPanel}</div>}
              {mode === "graph" && graphSummary}
              {mode === "python" && pythonPanel}
            </>
          )}
          {panel === "indicators" && indicatorsContent}
          {panel === "setup" && setupContent}
        </div>
        <div className="flex shrink-0 flex-col gap-2 border-t border-line-hair pt-3">
          <button type="button" onClick={handleRun} disabled={!canRun} className="hl-btn-primary h-10 text-[13.5px]">{running ? tr("Running backtest…") : tr("Run backtest")}</button>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={showPaperDock} className="hl-btn-sage flex h-9 items-center justify-center gap-1.5 text-[12.5px]">
              {paperBusy && <span className="h-1.5 w-1.5 rounded-full bg-[#145f56]" />}
              {tr(paperBusy ? "Paper running" : "Start paper")}
            </button>
            <button type="button" disabled title={tr("Live execution is not available yet")} className="hl-btn-outline h-9 text-[12.5px]">{tr("Go live · soon")}</button>
          </div>
          {error && <div className="text-[12px] text-loss">{tr(error)}</div>}
          <div className="flex flex-col pt-1">
            <KV k={tr("Last backtest")} v={running ? tr("Running…") : run?.status === "failed" ? tr("Failed") : metrics ? tr("Completed · {d}", { d: (run?.endTime ?? form.to).slice(0, 10) }) : tr("Not run yet")} tip={tr("Most recent run")} />
            <KV k={tr("Out-of-sample hold-out")} v={tr("Last {p}% · by time", { p: 100 - Math.round(trainFraction * 100) })} tip={tr("Never used for fitting")} />
            <KV k={tr("Universe")} v={universe ? tr("{n} stored · survivors only", { n: universe.count }) : tr("Reading…")} color="var(--sage-ink)" tip={tr("Delisted symbols are excluded unless backfilled")} />
            <KV k={tr("Fees / slippage")} v={`${form.feeBps} / ${form.slippageBps} bps`} tip={tr("Applied to every traded notional")} />
            <KV k={tr("Paper session")} v={tr(paperBusy ? "Running" : "Not running")} color={paperBusy ? "var(--sage-ink)" : undefined} />
          </div>
        </div>
      </aside>

      {graphOpen && !paperBusy && <MarketGraphEditor graph={graph} onChange={setGraph} symbols={form.symbols??universe?.series.map(s=>s.symbol)??[]} attached={strategy.customIndicators??[]} strategyId={strategyId} onDismiss={() => setGraphOpen(false)} onClose={async () => {await saveConfiguration(); setGraphOpen(false);}}/>}
    </div>
  );
}

// ─── Small presentational pieces ─────────────────────────────────────────────

function Field({
  label,
  hint,
  className = "",
  children,
}: {
  label: string;
  hint?: string;
  className?: string;
  children: React.ReactNode;
}) {
  const tr = useUITranslation();
  return (
    <label className={`flex flex-col gap-1 ${className}`}>
      <span className="text-[12px] text-ink-3">
        {tr(label)}
      </span>
      {children}
      {hint && <span className="text-[11.5px] text-ink-3">{hint}</span>}
    </label>
  );
}

function toneOf(v: unknown): "profit" | "loss" | undefined {
  if (typeof v !== "number" || !Number.isFinite(v)) return undefined;
  return v >= 0 ? "profit" : "loss";
}
