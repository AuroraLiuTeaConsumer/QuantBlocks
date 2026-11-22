"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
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

const TIMEFRAMES = ["1h", "4h", "1d"] as const;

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

export function CrossMarketWorkspace({
  existing,
}: {
  existing: ExistingStrategy[];
}) {
  const [form, setForm] = useState<FormState>(INITIAL_FORM);
  const [definitions, setDefinitions] = useState<StrategyDefinition[]>([]);
  const [universe, setUniverse] = useState<UniverseResponse | null>(null);
  const [universeError, setUniverseError] = useState<string | null>(null);
  const [run, setRun] = useState<RunRecord | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [strategyId, setStrategyId] = useState<string | null>(existing[0]?.id ?? null);
  const [showAdvanced, setShowAdvanced] = useState(false);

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
        ...(form.maxSymbols.trim() !== "" && Number(form.maxSymbols) > 0
          ? { maxSymbols: Number(form.maxSymbols) }
          : {}),
      },
      params: {
        rebalanceEvery: form.rebalanceEvery,
        minUniverseSize: form.minUniverseSize,
        minDollarVolume: form.minDollarVolume,
        maxGrossLeverage: form.maxGrossLeverage,
        maxWeightPerAsset: form.maxWeightPerAsset,
        minLegBeta: form.minLegBeta,
        beta: {
          volWindow: form.volWindow,
          corrWindow: form.corrWindow,
          corrOverlap: form.corrOverlap,
          shrinkage: form.shrinkage,
          minObservations: form.minObservations,
        },
      },
    }),
    [form],
  );

  /**
   * Save the configuration as a strategy, then run it.
   *
   * The run is recorded against a real Strategy row rather than being
   * anonymous, so it shows up in the strategies list and its parameters are
   * recoverable later — a backtest whose settings are lost is not research.
   */
  const handleRun = useCallback(async () => {
    setRunning(true);
    setError(null);
    setRun(null);

    try {
      let id = strategyId;

      const body = {
        name: form.name.trim() || "Cross-market strategy",
        language: "cross_market",
        crossMarketKind: form.kind,
        params: payload.params,
        universe: payload.universe,
      };

      if (id) {
        const res = await fetch(`/api/strategies/${id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          // The strategy may have been deleted since the page loaded.
          if (res.status === 404) id = null;
          else throw new Error(data.error ?? `Failed to save strategy (HTTP ${res.status})`);
        }
      }

      if (!id) {
        const res = await fetch("/api/strategies", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...body, nodes: [], edges: [] }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error ?? `Failed to create strategy (HTTP ${res.status})`);
        }
        id = data.id as string;
        setStrategyId(id);
      }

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
  }, [form, payload, strategyId]);

  const cm = run?.log?.crossMarket ?? null;
  const metrics = run?.metrics ?? null;
  const equityCurve = useMemo(
    () => (run?.log?.equityCurve ?? []).map((p) => ({ time: p.time, value: p.equity })),
    [run],
  );

  return (
    <div className="mx-auto flex max-w-[1400px] flex-col gap-4 p-5">
      {/* ── Header ───────────────────────────────────────────────────────── */}
      <div>
        <h1 className="text-[17px] font-extrabold tracking-tight text-ink-1">
          Cross-market research
        </h1>
        <p className="mt-1 max-w-3xl text-[12.5px] leading-relaxed text-ink-3">
          Backtest a strategy that ranks a whole universe at once and holds many
          instruments, long and short. Orders are decided on a bar&apos;s close and
          filled at the next bar&apos;s open, fees and slippage hit every fill, and
          perp funding is charged per bar — the same execution assumptions the
          single-instrument engine uses.
        </p>
      </div>

      {/* ── Configuration ────────────────────────────────────────────────── */}
      <section className="rounded-lg border border-line bg-surface p-4">
        <div className="flex flex-wrap items-end gap-4">
          <Field label="Strategy name" className="min-w-[260px] flex-1">
            <input
              type="text"
              value={form.name}
              onChange={(e) => set("name", e.target.value)}
              className="field-input"
            />
          </Field>

          <Field label="Strategy">
            <select
              value={form.kind}
              onChange={(e) => set("kind", e.target.value)}
              className="field-input"
            >
              {(definitions.length > 0
                ? definitions
                : [{ kind: form.kind, label: "Betting Against Beta", description: "", defaults: {} }]
              ).map((d) => (
                <option key={d.kind} value={d.kind}>
                  {d.label}
                </option>
              ))}
            </select>
          </Field>

          <Field label="Saved run">
            <select
              value={strategyId ?? ""}
              onChange={(e) => setStrategyId(e.target.value || null)}
              className="field-input"
            >
              <option value="">New strategy</option>
              {existing.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </Field>
        </div>

        {definition?.description && (
          <p className="mt-3 max-w-4xl text-[12px] leading-relaxed text-ink-3">
            {definition.description}
          </p>
        )}

        <div className="mt-4 grid grid-cols-2 gap-4 border-t border-line pt-4 md:grid-cols-4 lg:grid-cols-6">
          <Field label="Exchange">
            <select
              value={form.exchange}
              onChange={(e) => set("exchange", e.target.value)}
              className="field-input"
            >
              {["binance", "bybit", "okx", "hyperliquid"].map((x) => (
                <option key={x} value={x}>
                  {x}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Bar size">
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
          <Field label="From">
            <input
              type="date"
              value={form.from}
              onChange={(e) => set("from", e.target.value)}
              className="field-input"
            />
          </Field>
          <Field label="To">
            <input
              type="date"
              value={form.to}
              onChange={(e) => set("to", e.target.value)}
              className="field-input"
            />
          </Field>
          <Field label="Capital">
            <input
              type="number"
              value={form.initialCapital}
              onChange={(e) => set("initialCapital", Number(e.target.value))}
              className="field-input"
            />
          </Field>
          <Field label="Rebalance (bars)" hint="20 daily bars ≈ monthly">
            <input
              type="number"
              min={1}
              value={form.rebalanceEvery}
              onChange={(e) => set("rebalanceEvery", Number(e.target.value))}
              className="field-input"
            />
          </Field>
          <Field label="Fee (bps)">
            <input
              type="number"
              min={0}
              value={form.feeBps}
              onChange={(e) => set("feeBps", Number(e.target.value))}
              className="field-input"
            />
          </Field>
          <Field label="Slippage (bps)">
            <input
              type="number"
              min={0}
              value={form.slippageBps}
              onChange={(e) => set("slippageBps", Number(e.target.value))}
              className="field-input"
            />
          </Field>
          <Field label="Max gross leverage" hint="both legs scale together">
            <input
              type="number"
              step={0.5}
              min={0.5}
              value={form.maxGrossLeverage}
              onChange={(e) => set("maxGrossLeverage", Number(e.target.value))}
              className="field-input"
            />
          </Field>
          <Field label="Min $ volume" hint="median over 30 bars">
            <input
              type="number"
              min={0}
              step={100_000}
              value={form.minDollarVolume}
              onChange={(e) => set("minDollarVolume", Number(e.target.value))}
              className="field-input"
            />
          </Field>
          <Field label="Funding">
            <label className="flex h-[30px] items-center gap-2 text-[12px] text-ink-2">
              <input
                type="checkbox"
                checked={form.includeFunding}
                onChange={(e) => set("includeFunding", e.target.checked)}
              />
              charge perp funding
            </label>
          </Field>
          <Field label="Max symbols" hint="blank = all stored">
            <input
              type="number"
              min={2}
              placeholder="all"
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
          {showAdvanced ? "Hide" : "Show"} beta estimation settings
        </button>

        {showAdvanced && (
          <div className="mt-3 grid grid-cols-2 gap-4 border-t border-line pt-4 md:grid-cols-4 lg:grid-cols-6">
            <Field label="Vol window" hint="bars of daily returns">
              <input
                type="number"
                value={form.volWindow}
                onChange={(e) => set("volWindow", Number(e.target.value))}
                className="field-input"
              />
            </Field>
            <Field label="Corr window">
              <input
                type="number"
                value={form.corrWindow}
                onChange={(e) => set("corrWindow", Number(e.target.value))}
                className="field-input"
              />
            </Field>
            <Field label="Corr overlap" hint="3 absorbs async trading">
              <input
                type="number"
                min={1}
                value={form.corrOverlap}
                onChange={(e) => set("corrOverlap", Number(e.target.value))}
                className="field-input"
              />
            </Field>
            <Field label="Shrinkage" hint="0.6 = paper; 1 = raw">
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
            <Field label="Min observations">
              <input
                type="number"
                value={form.minObservations}
                onChange={(e) => set("minObservations", Number(e.target.value))}
                className="field-input"
              />
            </Field>
            <Field label="Min universe size">
              <input
                type="number"
                value={form.minUniverseSize}
                onChange={(e) => set("minUniverseSize", Number(e.target.value))}
                className="field-input"
              />
            </Field>
            <Field label="Min bars stored">
              <input
                type="number"
                value={form.minBars}
                onChange={(e) => set("minBars", Number(e.target.value))}
                className="field-input"
              />
            </Field>
            <Field label="Min coverage" hint="0–1, within lifetime">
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
            <Field label="Max weight / asset">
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
            <Field label="Min leg beta" hint="floors 1/β leverage">
              <input
                type="number"
                step={0.05}
                min={0.01}
                value={form.minLegBeta}
                onChange={(e) => set("minLegBeta", Number(e.target.value))}
                className="field-input"
              />
            </Field>
          </div>
        )}

        {/* ── Universe status + run ─────────────────────────────────────── */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
          <div className="text-[12px] text-ink-3">
            {universeError ? (
              <span className="text-loss">Universe unavailable: {universeError}</span>
            ) : universe ? (
              <>
                <span className="font-semibold text-ink-1">
                  {universe.count} instruments
                </span>{" "}
                stored for {universe.exchange} {universe.timeframe} with ≥{form.minBars}{" "}
                bars
                {universe.oldestBar && (
                  <>
                    , from {universe.oldestBar.slice(0, 10)} to{" "}
                    {universe.newestBar?.slice(0, 10)}
                  </>
                )}
                {universe.count === 0 && (
                  <>
                    {" "}
                    — backfill first:{" "}
                    <code className="rounded bg-surface-alt px-1 py-0.5 font-mono text-[11px]">
                      npx tsx scripts/ingest-universe.ts --timeframe {form.timeframe}
                    </code>
                  </>
                )}
              </>
            ) : (
              "Reading stored universe…"
            )}
          </div>
          <button
            type="button"
            onClick={handleRun}
            disabled={running || universe?.count === 0}
            className="inline-flex items-center gap-2 rounded-md bg-accent px-4 py-2 text-[12.5px] font-bold text-white transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {running ? "Running…" : "Run backtest"}
          </button>
        </div>

        {running && (
          <p className="mt-2 text-[11.5px] text-ink-3">
            Loading the panel and estimating a beta per instrument per rebalance.
            A full six-year daily run over 500 instruments takes a minute or two.
          </p>
        )}
        {error && (
          <p className="mt-3 rounded-md border border-loss/30 bg-loss-bg px-3 py-2 text-[12px] text-loss">
            {error}
          </p>
        )}
      </section>

      {/* ── Results ──────────────────────────────────────────────────────── */}
      {run && cm && metrics && (
        <>
          <section className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-7">
            <Stat
              label="Total return"
              value={signedPct(metrics.totalReturnPct)}
              tone={toneOf(metrics.totalReturnPct)}
            />
            <Stat label="Sharpe" value={num(metrics.sharpe)} tone={toneOf(metrics.sharpe)} />
            <Stat label="Sortino" value={num(metrics.sortino)} />
            <Stat label="Max drawdown" value={pct(metrics.maxDrawdownPct)} tone="loss" />
            <Stat label="Calmar" value={num(metrics.calmar)} />
            <Stat
              label="Universe (EW)"
              value={signedPct(metrics.benchmarkReturnPct)}
              tone={toneOf(metrics.benchmarkReturnPct)}
            />
            <Stat label="Win rate" value={pct((metrics.winRate ?? 0) * 100, 1)} />
          </section>

          <section className="rounded-lg border border-line bg-surface p-4">
            <h2 className="mb-3 text-[13px] font-bold text-ink-1">
              Equity vs the universe
            </h2>
            <CrossMarketEquityChart
              equityCurve={equityCurve}
              benchmarkCurve={cm.benchmarkCurve}
            />
            <p className="mt-2 text-[11.5px] text-ink-3">
              {run.log?.dataSourceLabel}
            </p>
          </section>

          <section className="grid gap-4 lg:grid-cols-2">
            {/* Book + costs */}
            <div className="rounded-lg border border-line bg-surface p-4">
              <h2 className="mb-3 text-[13px] font-bold text-ink-1">Book and costs</h2>
              <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-[12px]">
                <Row label="Mean gross leverage" value={`${num(cm.exposure.meanGrossLeverage)}x`} />
                <Row label="Max gross leverage" value={`${num(cm.exposure.maxGrossLeverage)}x`} />
                <Row
                  label="Mean net exposure"
                  value={signedPct(cm.exposure.meanNetExposure * 100, 1)}
                />
                <Row label="Mean positions" value={num(cm.exposure.meanPositionCount, 0)} />
                <Row label="Rebalances" value={String(cm.rebalances.length)} />
                <Row label="Mean turnover" value={pct(cm.costs.meanTurnover * 100, 1)} />
                <Row label="Fees paid" value={usd(cm.costs.feesPaid)} />
                <Row
                  label="Funding paid"
                  value={usd(cm.costs.fundingPaid)}
                  hint={cm.costs.fundingPaid >= 0 ? "net paid out" : "net received"}
                />
                <Row label="Instruments in panel" value={String(cm.universe.included)} />
                <Row label="Mean breadth" value={num(cm.panel.meanBreadth, 1)} />
                <Row
                  label="Scored window"
                  value={`${cm.scoredFrom.slice(0, 10)} → ${cm.scoredTo.slice(0, 10)}`}
                />
                <Row label="Bars scored" value={String(cm.barCount)} />
              </dl>
              {cm.panel.fundingEvents === 0 && (
                <p className="mt-3 text-[11.5px] text-ink-3">
                  No funding history was stored for this universe, so carry is not
                  in these numbers. Backfill it with{" "}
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
              if (!withWeights) return null;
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
                    Last rebalance · {withWeights.time.slice(0, 10)}
                  </h2>
                  <p className="mb-3 text-[11.5px] text-ink-3">
                    {String(d.universeSize ?? "—")} instruments ranked · leg betas{" "}
                    {num(d.longLegBeta)} / {num(d.shortLegBeta)} · leverage{" "}
                    {num(d.longLeverage)}x long, {num(d.shortLeverage)}x short ·
                    portfolio beta {num(d.portfolioBeta)}
                    {d.leverageCapped ? " · gross capped" : ""}
                    {d.weightCapped ? " · weights capped" : ""}
                  </p>
                  <div className="grid grid-cols-2 gap-4">
                    <WeightList title="Long (low beta)" rows={longs} tone="profit" />
                    <WeightList title="Short (high beta)" rows={shorts} tone="loss" />
                  </div>
                </div>
              );
            })()}
          </section>

          {/* Attribution */}
          {cm.attribution.length > 0 && (
            <section className="rounded-lg border border-line bg-surface p-4">
              <h2 className="mb-3 text-[13px] font-bold text-ink-1">
                Contribution by instrument
                {cm.attributionTruncated && (
                  <span className="ml-2 font-normal text-ink-3">
                    (biggest {Math.floor(cm.attribution.length / 2)} winners and losers)
                  </span>
                )}
              </h2>
              <div className="overflow-x-auto">
                <table className="w-full text-[12px]">
                  <thead>
                    <tr className="border-b border-line text-left text-[11px] uppercase tracking-wide text-ink-3">
                      <th className="py-1.5 pr-4 font-semibold">Instrument</th>
                      <th className="py-1.5 pr-4 text-right font-semibold">Realised PnL</th>
                      <th className="py-1.5 pr-4 text-right font-semibold">Fees</th>
                      <th className="py-1.5 pr-4 text-right font-semibold">Funding</th>
                      <th className="py-1.5 pr-4 text-right font-semibold">Episodes</th>
                      <th className="py-1.5 pr-4 text-right font-semibold">Bars long</th>
                      <th className="py-1.5 text-right font-semibold">Bars short</th>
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
            <h2 className="mb-3 text-[13px] font-bold text-ink-1">Rebalance history</h2>
            <div className="max-h-[320px] overflow-auto">
              <table className="w-full text-[12px]">
                <thead className="sticky top-0 bg-surface">
                  <tr className="border-b border-line text-left text-[11px] uppercase tracking-wide text-ink-3">
                    <th className="py-1.5 pr-4 font-semibold">Date</th>
                    <th className="py-1.5 pr-4 text-right font-semibold">Equity</th>
                    <th className="py-1.5 pr-4 text-right font-semibold">Universe</th>
                    <th className="py-1.5 pr-4 text-right font-semibold">Positions</th>
                    <th className="py-1.5 pr-4 text-right font-semibold">Turnover</th>
                    <th className="py-1.5 pr-4 text-right font-semibold">Gross</th>
                    <th className="py-1.5 pr-4 text-right font-semibold">Port. beta</th>
                    <th className="py-1.5 text-right font-semibold">Skipped</th>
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
              What this run does and does not account for
            </h2>
            <ul className="list-disc space-y-1.5 pl-5 text-[12px] leading-relaxed text-ink-3">
              <li>
                Fills are at the next bar&apos;s open with {run.log?.dataSourceLabel ? "" : ""}
                {form.slippageBps} bps of slippage and {form.feeBps} bps of fees on
                every traded notional, both directions.
              </li>
              <li>
                Funding is {form.includeFunding ? "charged" : "not charged"} per open
                position per bar
                {cm.panel.fundingEvents > 0
                  ? ` (${cm.panel.fundingEvents.toLocaleString()} events stored)`
                  : ""}
                . No borrow cost or margin interest beyond that is modelled.
              </li>
              <li>
                No margin calls or liquidations are simulated. Gross leverage ran at
                up to {num(cm.exposure.maxGrossLeverage)}x, and a real account at that
                leverage can be closed out before a drawdown recovers.
              </li>
              <li>
                Market impact is not modelled beyond flat slippage, and position sizes
                are not capped against each instrument&apos;s own turnover.
              </li>
              <li>
                The universe is whatever is stored, which includes delisted
                instruments only if they were backfilled. Instruments are excluded
                when their beta cannot be estimated or they fall below the liquidity
                floor.
              </li>
              {cm.universe.excludedCount > 0 && (
                <li>
                  {cm.universe.excludedCount} candidate instruments were excluded from
                  the panel for insufficient bars or coverage.
                </li>
              )}
            </ul>
            {cm.warnings.length > 0 && (
              <details className="mt-3">
                <summary className="cursor-pointer text-[11.5px] font-semibold text-ink-2">
                  {cm.warnings.length} engine warnings
                </summary>
                <ul className="mt-2 space-y-1 pl-4 text-[11.5px] text-ink-3">
                  {cm.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </details>
            )}
          </section>
        </>
      )}

      {run && run.status === "failed" && (
        <section className="rounded-lg border border-loss/30 bg-loss-bg p-4 text-[12px] text-loss">
          {run.log?.error ?? "The run failed."}
        </section>
      )}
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
  return (
    <label className={`flex flex-col gap-1 ${className}`}>
      <span className="text-[10.5px] font-semibold uppercase tracking-wide text-ink-3">
        {label}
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
  return (
    <div className="rounded-lg border border-line bg-surface px-3 py-2.5">
      <div className="text-[10.5px] font-semibold uppercase tracking-wide text-ink-3">
        {label}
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
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-ink-3">{label}</dt>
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
