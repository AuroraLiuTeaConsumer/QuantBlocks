"use client";

import { useUITranslation } from "@/lib/i18n/I18nProvider";
import dynamic from "next/dynamic";
import { portfolioSource } from "@/lib/strategy/cross-market/python-source";
const MarketGraphEditor = dynamic(() => import("./MarketGraphEditor").then(module => module.MarketGraphEditor), { ssr: false });
import type { MarketGraph } from "@/lib/strategy/cross-market/graph";
import { ResearchChart } from "../strategy/ResearchChart";
import { PORTFOLIO_PYTHON_TEMPLATE, type CustomIndicator } from "@/lib/indicators/custom-schema";
import { CrossMarketAIBuilder } from "./CrossMarketAIBuilder";
import { DEFAULT_CUSTOM_PORTFOLIO, type CustomPortfolio } from "@/lib/strategy/cross-market/custom";
import { useCallback, useEffect, useMemo, useState, useRef } from "react";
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

export function CrossMarketWorkspace({ strategy, activeTab, pythonRequestKey, saveRequestKey, onSaveSuccess, onError, onBusyChange }: {
  strategy: ExistingStrategy;
  pythonRequestKey?: number;
  activeTab: "backtest" | "paper";
  saveRequestKey?: number;
  onSaveSuccess: () => void;
  onError: (message: string) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const tr = useUITranslation();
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
      <section className="rounded-lg border border-line bg-surface p-4">
        <div className="flex flex-wrap items-end gap-4">
          <Field label={tr("Strategy")}>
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
          className="mt-3 text-[11.5px] font-semibold text-accent hover:underline"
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
                    <code className="rounded bg-surface-alt px-1 py-0.5 font-mono text-[11px]">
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

  return <div className="flex min-h-0 flex-1 flex-col overflow-auto lg:flex-row lg:overflow-hidden">
    <main className="min-w-0 flex-none p-5 lg:flex-1 lg:overflow-auto">
      <div className="mb-4"><ResearchChart strategyId={strategyId} universe={payload.universe} indicators={strategy.customIndicators ?? []}/></div>

      <div style={activeTab === "backtest" ? undefined : { display: "none" }} className="space-y-4">
      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-line bg-surface p-4">
          <Field label={tr("From")}>
            <input
              type="date"
              value={form.from}
              onChange={(e) => set("from", e.target.value)}
              className="field-input"
            />
          </Field>
          <Field label={tr("To")}>
            <input
              type="date"
              value={form.to}
              onChange={(e) => set("to", e.target.value)}
              className="field-input"
            />
          </Field>
          <button
            type="button"
            onClick={handleRun}
            disabled={running || paperBusy || !universe || universe.count === 0 || (form.symbols !== undefined && form.symbols.length < 2) || activeTab === "paper"}
            className="inline-flex items-center gap-2 rounded-md bg-accent px-4 py-2 text-[12.5px] font-bold text-white transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {running ? tr("Running…") : tr("Run Backtest")}
          </button>
      </div>
      {error && <p role="alert" className="rounded-md bg-loss-bg p-3 text-xs text-loss">{tr(error)}</p>}
      {running && <p role="status" className="text-sm text-ink-3">{tr("Running portfolio backtest…")}</p>}
      {!run && <div className="flex min-h-[260px] flex-col items-center justify-center rounded-xl border border-dashed border-line bg-surface p-8 text-center">
        <span className="rounded-full bg-accent-bg px-3 py-1 text-xs font-semibold text-accent">{tr("Multiple markets · One portfolio")}</span>
        <h2 className="mt-4 text-lg font-bold text-ink-1">{tr("Test your markets together")}</h2>
        <p className="mt-2 max-w-md text-sm text-ink-3">{tr("Choose markets and strategy settings on the right, then run a backtest to see combined equity, costs and each market’s contribution.")}</p>
      </div>}
      {/* ── Results ──────────────────────────────────────────────────────── */}
      {run && cm && metrics && (
        <>
          <section className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-7">
            <Stat
              label={tr("Total return")}
              value={signedPct(metrics.totalReturnPct)}
              tone={toneOf(metrics.totalReturnPct)}
            />
            <Stat label={tr("Sharpe")} value={num(metrics.sharpe)} tone={toneOf(metrics.sharpe)} />
            <Stat label={tr("Sortino")} value={num(metrics.sortino)} />
            <Stat label={tr("Max drawdown")} value={pct(metrics.maxDrawdownPct)} tone="loss" />
            <Stat label={tr("Calmar")} value={num(metrics.calmar)} />
            <Stat
              label={tr("Universe (EW)")}
              value={signedPct(metrics.benchmarkReturnPct)}
              tone={toneOf(metrics.benchmarkReturnPct)}
            />
            <Stat label={tr("Win rate")} value={pct((metrics.winRate ?? 0) * 100, 1)} />
          </section>

          <section className="rounded-lg border border-line bg-surface p-4">
            <h2 className="mb-3 text-[13px] font-bold text-ink-1">
              {tr("Equity vs the universe")}
            </h2>
            <CrossMarketEquityChart
              equityCurve={equityCurve}
              benchmarkCurve={cm.benchmarkCurve}
            />
            <p className="mt-2 text-[11.5px] text-ink-3">
              {tr(run.log?.dataSourceLabel ?? "")}
            </p>
          </section>

          <section className="grid gap-4 lg:grid-cols-2">
            {/* Book + costs */}
            <div className="rounded-lg border border-line bg-surface p-4">
              <h2 className="mb-3 text-[13px] font-bold text-ink-1">{tr("Book and costs")}</h2>
              <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-[12px]">
                <Row label={tr("Mean gross leverage")} value={`${num(cm.exposure.meanGrossLeverage)}x`} />
                <Row label={tr("Max gross leverage")} value={`${num(cm.exposure.maxGrossLeverage)}x`} />
                <Row
                  label={tr("Mean net exposure")}
                  value={signedPct(cm.exposure.meanNetExposure * 100, 1)}
                />
                <Row label={tr("Mean positions")} value={num(cm.exposure.meanPositionCount, 0)} />
                <Row label={tr("Rebalances")} value={String(cm.rebalances.length)} />
                <Row label={tr("Mean turnover")} value={pct(cm.costs.meanTurnover * 100, 1)} />
                <Row label={tr("Fees paid")} value={usd(cm.costs.feesPaid)} />
                <Row
                  label={tr("Funding paid")}
                  value={usd(cm.costs.fundingPaid)}
                  hint={cm.costs.fundingPaid >= 0 ? tr("net paid out") : tr("net received")}
                />
                <Row label={tr("Instruments in panel")} value={String(cm.universe.included)} />
                <Row label={tr("Mean breadth")} value={num(cm.panel.meanBreadth, 1)} />
                <Row
                  label={tr("Scored window")}
                  value={`${cm.scoredFrom.slice(0, 10)} → ${cm.scoredTo.slice(0, 10)}`}
                />
                <Row label={tr("Bars scored")} value={String(cm.barCount)} />
              </dl>
              {cm.panel.fundingEvents === 0 && (
                <p className="mt-3 text-[11.5px] text-ink-3">
                  {tr("No funding history was stored for this universe, so carry is not in these numbers. Backfill it with")}{" "}
                  <code className="rounded bg-surface-alt px-1 font-mono text-[11px]">
                    --funding --skipCandles
                  </code>
                  .
                </p>
              )}
            </div>

            {/* Latest rebalance */}
            {(() => {
              const withWeights = [...cm.rebalances]
                .reverse()
                .find((r) => r.diagnostics != null);
              if (!withWeights || cm.strategyKind !== "betting-against-beta") return null;
              const d = withWeights.diagnostics as Record<string, unknown>;
              const longs = (d.topLongs ?? []) as Array<{
                symbol: string;
                beta: number;
                weight: number;
              }>;
              const shorts = (d.topShorts ?? []) as Array<{
                symbol: string;
                beta: number;
                weight: number;
              }>;
              return (
                <div className="rounded-lg border border-line bg-surface p-4">
                  <h2 className="mb-1 text-[13px] font-bold text-ink-1">
                    {tr("Last rebalance ·")} {withWeights.time.slice(0, 10)}
                  </h2>
                  <p className="mb-3 text-[11.5px] text-ink-3">
                    {String(d.universeSize ?? "—")} {tr("instruments ranked · leg betas")}{" "}
                    {num(d.longLegBeta)} / {num(d.shortLegBeta)} {tr("· leverage")}{" "}
                    {num(d.longLeverage)}{tr("x long,")} {num(d.shortLeverage)}{tr("x short · portfolio beta")} {num(d.portfolioBeta)}
                    {d.leverageCapped ? tr(" · gross capped") : ""}
                    {d.weightCapped ? tr(" · weights capped") : ""}
                  </p>
                  <div className="grid grid-cols-2 gap-4">
                    <WeightList title={tr("Long (low beta)")} rows={longs} tone="profit" />
                    <WeightList title={tr("Short (high beta)")} rows={shorts} tone="loss" />
                  </div>
                </div>
              );
            })()}
          </section>

          {/* Attribution */}
          {cm.attribution.length > 0 && (
            <section className="rounded-lg border border-line bg-surface p-4">
              <h2 className="mb-3 text-[13px] font-bold text-ink-1">
                {tr("Contribution by instrument")}
                {cm.attributionTruncated && (
                  <span className="ml-2 font-normal text-ink-3">
                    {tr("(biggest")} {Math.floor(cm.attribution.length / 2)} {tr("winners and losers)")}
                  </span>
                )}
              </h2>
              <div className="overflow-x-auto">
                <table className="w-full text-[12px]">
                  <thead>
                    <tr className="border-b border-line text-left text-[11px] uppercase tracking-wide text-ink-3">
                      <th className="py-1.5 pr-4 font-semibold">{tr("Instrument")}</th>
                      <th className="py-1.5 pr-4 text-right font-semibold">{tr("Realised PnL")}</th>
                      <th className="py-1.5 pr-4 text-right font-semibold">{tr("Fees")}</th>
                      <th className="py-1.5 pr-4 text-right font-semibold">{tr("Funding")}</th>
                      <th className="py-1.5 pr-4 text-right font-semibold">{tr("Episodes")}</th>
                      <th className="py-1.5 pr-4 text-right font-semibold">{tr("Bars long")}</th>
                      <th className="py-1.5 text-right font-semibold">{tr("Bars short")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cm.attribution.map((a) => (
                      <tr key={a.symbol} className="border-b border-line/50">
                        <td className="py-1.5 pr-4 font-mono text-[11.5px] text-ink-1">
                          {ticker(a.symbol)}
                        </td>
                        <td
                          className={`py-1.5 pr-4 text-right font-mono ${
                            a.realizedPnl >= 0 ? "text-profit" : "text-loss"
                          }`}
                        >
                          {usd(a.realizedPnl)}
                        </td>
                        <td className="py-1.5 pr-4 text-right font-mono text-ink-3">
                          {usd(a.feesPaid)}
                        </td>
                        <td className="py-1.5 pr-4 text-right font-mono text-ink-3">
                          {usd(a.fundingPaid)}
                        </td>
                        <td className="py-1.5 pr-4 text-right font-mono text-ink-2">
                          {a.episodes}
                        </td>
                        <td className="py-1.5 pr-4 text-right font-mono text-ink-3">
                          {a.barsLong}
                        </td>
                        <td className="py-1.5 text-right font-mono text-ink-3">
                          {a.barsShort}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Rebalance history */}
          <section className="rounded-lg border border-line bg-surface p-4">
            <h2 className="mb-3 text-[13px] font-bold text-ink-1">{tr("Rebalance history")}</h2>
            <div className="max-h-[320px] overflow-auto">
              <table className="w-full text-[12px]">
                <thead className="sticky top-0 bg-surface">
                  <tr className="border-b border-line text-left text-[11px] uppercase tracking-wide text-ink-3">
                    <th className="py-1.5 pr-4 font-semibold">{tr("Date")}</th>
                    <th className="py-1.5 pr-4 text-right font-semibold">{tr("Equity")}</th>
                    <th className="py-1.5 pr-4 text-right font-semibold">{tr("Universe")}</th>
                    <th className="py-1.5 pr-4 text-right font-semibold">{tr("Positions")}</th>
                    <th className="py-1.5 pr-4 text-right font-semibold">{tr("Turnover")}</th>
                    <th className="py-1.5 pr-4 text-right font-semibold">{tr("Gross")}</th>
                    <th className="py-1.5 pr-4 text-right font-semibold">{tr("Port. beta")}</th>
                    <th className="py-1.5 text-right font-semibold">{tr("Skipped")}</th>
                  </tr>
                </thead>
                <tbody>
                  {cm.rebalances.map((r) => {
                    const d = (r.diagnostics ?? {}) as Record<string, unknown>;
                    return (
                      <tr key={r.index} className="border-b border-line/50">
                        <td className="py-1.5 pr-4 font-mono text-[11.5px] text-ink-2">
                          {r.time.slice(0, 10)}
                        </td>
                        <td className="py-1.5 pr-4 text-right font-mono text-ink-1">
                          {usd(r.equityBefore)}
                        </td>
                        <td className="py-1.5 pr-4 text-right font-mono text-ink-3">
                          {String(d.universeSize ?? "—")}
                        </td>
                        <td className="py-1.5 pr-4 text-right font-mono text-ink-3">
                          {r.positionCount}
                        </td>
                        <td className="py-1.5 pr-4 text-right font-mono text-ink-3">
                          {pct(r.turnover * 100, 0)}
                        </td>
                        <td className="py-1.5 pr-4 text-right font-mono text-ink-3">
                          {num(d.grossLeverage)}x
                        </td>
                        <td className="py-1.5 pr-4 text-right font-mono text-ink-3">
                          {num(d.portfolioBeta)}
                        </td>
                        <td className="py-1.5 text-right font-mono text-ink-3">
                          {r.skipped.length > 0 ? r.skipped.length : "—"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* Caveats */}
          <section className="rounded-lg border border-line bg-surface p-4">
            <h2 className="mb-2 text-[13px] font-bold text-ink-1">
              {tr("What this run does and does not account for")}
            </h2>
            <ul className="list-disc space-y-1.5 pl-5 text-[12px] leading-relaxed text-ink-3">
              <li>
                {tr("Fills are at the next bar's open with")} {run.log?.dataSourceLabel ? "" : ""}
                {run.log?.slippageBps ?? "—"} {tr("bps of slippage and")} {run.log?.feeBps ?? "—"} {tr("bps of fees on every traded notional, both directions.")}
              </li>
              <li>
                {tr("Funding is")} {run.log?.includeFunding === false ? tr("not charged") : tr("charged when stored")} {tr("per open position per bar")}
                {cm.panel.fundingEvents > 0
                  ? ` (${tr("{count} events stored", { count: cm.panel.fundingEvents.toLocaleString() })})`
                  : ""}
                {tr(". No borrow cost or margin interest beyond that is modelled.")}
              </li>
              <li>
                {tr("No margin calls or liquidations are simulated. Gross leverage ran at up to")} {num(cm.exposure.maxGrossLeverage)}{tr("x, and a real account at that leverage can be closed out before a drawdown recovers.")}
              </li>
              <li>
                {tr("Market impact is not modelled beyond flat slippage, and position sizes are not capped against each instrument's own turnover.")}
              </li>
              <li>
                {tr("The universe is whatever is stored, which includes delisted instruments only if they were backfilled. Instruments are excluded when their beta cannot be estimated or they fall below the liquidity floor.")}
              </li>
              {cm.universe.excludedCount > 0 && (
                <li>
                  {cm.universe.excludedCount} {tr("candidate instruments were excluded from the panel for insufficient bars or coverage.")}
                </li>
              )}
            </ul>
            {cm.warnings.length > 0 && (
              <details className="mt-3">
                <summary className="cursor-pointer text-[11.5px] font-semibold text-ink-2">
                  {cm.warnings.length} {tr("engine warnings")}
                </summary>
                <ul className="mt-2 space-y-1 pl-4 text-[11.5px] text-ink-3">
                  {cm.warnings.map((w, i) => (
                    <li key={i}>{tr(w)}</li>
                  ))}
                </ul>
              </details>
            )}
          </section>
        </>
      )}

      {run && run.status === "failed" && (
        <section className="rounded-lg border border-loss/30 bg-loss-bg p-4 text-[12px] text-loss">
          {tr(run.log?.error ?? "The run failed.")}
        </section>
      )}
      </div>
      <div style={activeTab === "paper" ? undefined : { display: "none" }}>
        <CrossMarketPaperPanel strategyId={strategyId} active={activeTab === "paper"}
          onPrepare={saveConfiguration} initialCapital={form.initialCapital} feeBps={form.feeBps}
          slippageBps={form.slippageBps} includeFunding={form.includeFunding}
          onBusyChange={busy => { setPaperBusy(busy); onBusyChange(busy); }} />
      </div>
    </main>
    <aside className="order-first lg:order-last w-full shrink-0 border-l border-line bg-surface p-3 lg:w-[380px] lg:overflow-y-auto">
      <h2 className="mb-3 text-sm font-semibold text-ink-1">{tr("Strategy settings")}</h2>
      {paperBusy && <p className="mb-3 text-xs text-ink-3">{tr("Stop paper trading to change markets or parameters.")}</p>}
      <button disabled={running || paperBusy} className="mb-3 rounded-md border border-accent px-3 py-2 text-sm text-accent" onClick={() => void selectKind("graph-portfolio")}>{tr("Edit multi-market graph · Manual / AI")}</button>
      {graphOpen && !paperBusy && <MarketGraphEditor graph={graph} onChange={setGraph} symbols={form.symbols??universe?.series.map(s=>s.symbol)??[]} attached={strategy.customIndicators??[]} strategyId={strategyId} onDismiss={() => setGraphOpen(false)} onClose={async () => {await saveConfiguration(); setGraphOpen(false);}}/>}
      {form.kind!=="graph-portfolio" && <CrossMarketAIBuilder disabled={running || paperBusy} context={{ kind: form.kind, ...payload }} onApply={rules => {
        setCustomRules(rules);
        setForm(f => ({ ...f, kind: "custom-portfolio", rebalanceEvery: rules.rebalanceEvery, minUniverseSize: rules.minUniverseSize, maxGrossLeverage: rules.maxGrossLeverage, maxWeightPerAsset: rules.maxWeightPerAsset }));
      }} />}
      {form.kind === "python-portfolio" && <fieldset disabled={running || paperBusy} className="mb-3 space-y-2">
        <label className="block text-xs">{tr(pythonCode.includes("def build_portfolio(") ? "Python portfolio · build_portfolio(qb)" : "Python portfolio · decide(history)")}<textarea ref={pythonEditorRef} aria-label={tr("Portfolio Python source")} className="field-input mt-2 h-80 w-full font-mono text-xs" spellCheck={false} disabled={converting} value={pythonCode} onChange={e => setPythonCode(e.target.value)} /></label>
        <label className="block text-xs">{tr("Warmup bars")}<input aria-label={tr("Python warmup bars")} type="number" min={0} max={2000} className="field-input ml-2 w-24" disabled={modelParametersInSource} value={pythonWarmup} onChange={e=>setPythonWarmup(Number(e.target.value))}/></label>
        <label className="block text-xs">{tr("Per-market weight cap")}<input aria-label={tr("Python per-market cap")} type="number" min={0.001} max={1} step={0.05} className="field-input ml-2 w-24" disabled={modelParametersInSource} value={form.maxWeightPerAsset} onChange={e=>set("maxWeightPerAsset",Number(e.target.value))}/></label>
        {pythonCode.includes("def build_portfolio(") ? <p className="text-xs text-ink-3">{tr("Edit the portfolio rules here. Open the graph to view your changes.")}</p> : <p className="text-xs text-ink-3">{tr("Return signed equity weights, an empty dict to exit, or None to hold. History includes closed bars only. Use")} <code>{'indicator("id", history[symbol])'}</code> {tr("for attached custom indicators. Keep decisions deterministic; fills occur next open. Save before running.")}</p>}
      </fieldset>}
      {form.kind === "custom-portfolio" && <details className="mb-3 text-xs text-ink-2"><summary>{tr("Current portfolio rules")}</summary><pre className="mt-2 overflow-auto">{JSON.stringify(payload.params,null,2)}</pre><p>{tr("Apply a revised AI draft to change ranking, filters or sizing. Save to persist changes.")}</p></details>}
      {configuration}
    </aside>
  </div>;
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
      <span className="text-[10.5px] font-semibold uppercase tracking-wide text-ink-3">
        {tr(label)}
      </span>
      {children}
      {hint && <span className="text-[10.5px] text-ink-3">{hint}</span>}
    </label>
  );
}

function Stat({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: "profit" | "loss";
}) {
  const tr = useUITranslation();
  return (
    <div className="rounded-lg border border-line bg-surface px-3 py-2.5">
      <div className="text-[10.5px] font-semibold uppercase tracking-wide text-ink-3">
        {tr(label)}
      </div>
      <div
        className={`mt-1 font-mono text-[15px] font-bold ${
          tone === "profit" ? "text-profit" : tone === "loss" ? "text-loss" : "text-ink-1"
        }`}
      >
        {value}
      </div>
    </div>
  );
}

function Row({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}) {
  const tr = useUITranslation();
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-ink-3">{tr(label)}</dt>
      <dd className="font-mono text-ink-1">
        {value}
        {hint && <span className="ml-1 font-sans text-[10.5px] text-ink-3">{hint}</span>}
      </dd>
    </div>
  );
}

function WeightList({
  title,
  rows,
  tone,
}: {
  title: string;
  rows: Array<{ symbol: string; beta: number; weight: number }>;
  tone: "profit" | "loss";
}) {
  return (
    <div>
      <div className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-wide text-ink-3">
        {title}
      </div>
      <ul className="space-y-1">
        {rows.map((r) => (
          <li key={r.symbol} className="flex items-baseline justify-between gap-2 text-[11.5px]">
            <span className="font-mono text-ink-1">{ticker(r.symbol)}</span>
            <span className="text-ink-3">β {r.beta.toFixed(2)}</span>
            <span className={`font-mono ${tone === "profit" ? "text-profit" : "text-loss"}`}>
              {(r.weight * 100).toFixed(1)}%
            </span>
          </li>
        ))}
        {rows.length === 0 && <li className="text-[11.5px] text-ink-3">—</li>}
      </ul>
    </div>
  );
}

function toneOf(v: unknown): "profit" | "loss" | undefined {
  if (typeof v !== "number" || !Number.isFinite(v)) return undefined;
  return v >= 0 ? "profit" : "loss";
}
