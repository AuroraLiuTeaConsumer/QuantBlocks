"use client";

import { useUITranslation } from "@/lib/i18n/I18nProvider";
import { useEffect, useRef, useState } from "react";
import type { SessionSnapshot } from "@/lib/paper/engine";
import { CrossMarketEquityChart } from "./CrossMarketEquityChart";

export function CrossMarketPaperPanel({
  strategyId,
  active,
  onPrepare,
  onBusyChange,
  initialCapital,
  feeBps,
  slippageBps,
  includeFunding,
}: {
  strategyId: string;
  active: boolean;
  onPrepare: () => Promise<void>;
  onBusyChange: (busy: boolean) => void;
  initialCapital: number;
  feeBps: number;
  slippageBps: number;
  includeFunding: boolean;
}) {
  const tr = useUITranslation();
  const [snapshot, setSnapshot] = useState<SessionSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [replayFrom, setReplayFrom] = useState(() =>
    new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10),
  );
  const generation = useRef(0);
  const controlInFlight = useRef(false);
  const onBusyRef = useRef(onBusyChange);
  onBusyRef.current = onBusyChange;
  const running = snapshot?.status === "running";

  useEffect(() => {
    onBusyRef.current(loading || busy || running);
  }, [loading, busy, running]);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetch(`/api/strategies/${strategyId}/paper/session`)
      .then(async (r) => {
        if (r.status === 404) return null;
        const data = await r.json();
        if (!r.ok) throw new Error(data.error ?? "Could not restore session");
        return data as SessionSnapshot;
      })
      .then((data) => {
        if (!cancelled) {
          setSnapshot(data);
          const firstBar = data?.crossMarket?.equityCurve[0]?.time;
          if (firstBar) setReplayFrom(firstBar.slice(0, 10));
        }
      })
      .catch((e) => {
        if (!cancelled) setError(e.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      generation.current++;
    };
  }, [strategyId]);

  useEffect(() => {
    if (!running || !snapshot || busy) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const sessionId = snapshot.id;
    const tick = async () => {
      const version = generation.current;
      if (document.visibilityState === "visible") {
        try {
          const res = await fetch(`/api/paper/${sessionId}`);
          const data = await res.json();
          if (!res.ok) throw new Error(data.error ?? "Replay temporarily unavailable");
          if (!cancelled && version === generation.current) {
            setSnapshot(data);
            setError(null);
          }
        } catch (e) {
          if (!cancelled && version === generation.current)
            setError(e instanceof Error ? e.message : "Replay failed");
        }
      }
      if (!cancelled) timer = setTimeout(tick, 2000);
    };
    timer = setTimeout(tick, 2000);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [running, snapshot?.id, busy]);

  async function control(action: "start" | "stop" | "reset") {
    if (controlInFlight.current) return;
    controlInFlight.current = true;
    setError(null);
    generation.current++;
    // Save before setting the parent busy lock, then freeze the session configuration.
    try {
      if (action === "start") await onPrepare();
      setBusy(true);
      const url =
        action === "start"
          ? `/api/strategies/${strategyId}/paper/start`
          : `/api/paper/${snapshot!.id}/${action}`;
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        ...(action === "start"
          ? {
              body: JSON.stringify({
                replayFrom: new Date(`${replayFrom}T00:00:00Z`).toISOString(),
                initialCapital,
                feeBps,
                slippageBps,
                includeFunding,
              }),
            }
          : {}),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `Unable to ${action} paper trading`);
      setSnapshot(action === "reset" ? null : data);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed");
    } finally {
      controlInFlight.current = false;
      setBusy(false);
    }
  }

  const book = snapshot?.crossMarket;
  const money = (v: number) =>
    v.toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 2 });
  return (
    <section aria-label={tr("Multi-market paper trading")} className="space-y-4">
      <div className="rounded-xl border border-line bg-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-ink-1">{tr("Paper Trading")}</h2>
            <p className="mt-1 text-xs text-ink-2">
              {tr("One simulated portfolio across your selected markets. No real orders.")}
            </p>
          </div>
          <span className="rounded-full bg-accent-bg px-3 py-1 text-xs font-semibold text-accent-ink">
            {loading ? tr("Restoring…") : (snapshot?.status ?? tr("Ready"))}
          </span>
        </div>
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <label className="text-xs text-ink-2">
            {tr("Replay from (UTC)")}
            <input
              aria-label={tr("Portfolio replay start")}
              type="date"
              value={replayFrom}
              onChange={(e) => setReplayFrom(e.target.value)}
              disabled={running || busy || loading}
              className="field-input mt-1 block"
            />
          </label>
          {!running && (
            <button
              type="button"
              disabled={busy || loading || !replayFrom}
              onClick={() => control("start")}
              className="rounded-md bg-accent px-4 py-2 text-xs font-semibold text-ink-1 disabled:opacity-50"
            >
              {busy ? tr("Starting…") : tr("Start Paper Trading")}
            </button>
          )}
          {running && (
            <button
              type="button"
              disabled={busy}
              onClick={() => control("stop")}
              className="rounded-md border border-line-strong px-4 py-2 text-xs font-semibold text-ink-1 disabled:opacity-50"
            >
              {busy ? tr("Stopping…") : tr("Stop & close positions")}
            </button>
          )}
          {snapshot && !running && (
            <button
              type="button"
              disabled={busy}
              onClick={() => control("reset")}
              className="rounded-md border border-line px-4 py-2 text-xs text-ink-2"
            >
              {tr("Reset session")}
            </button>
          )}
        </div>
        <p className="mt-3 text-xs leading-relaxed text-ink-2">
          {tr("Replays up to 5 closed bars per poll while this workspace is visible. At the data edge, it waits for newly ingested candles. Positions stay open between polls; fees, slippage and funding use the same engine as backtests.")}
        </p>
        {snapshot?.barCursor && (
          <p className="mt-2 text-xs text-ink-2">
            {tr("Last processed bar:")}{" "}
            {new Date(snapshot.barCursor).toISOString().replace("T", " ").slice(0, 19)} {tr("UTC ·")}{" "}
            {book?.symbols.length ?? 0} {tr("markets")}
          </p>
        )}
        {error && (
          <p role="alert" className="mt-3 rounded-md bg-loss-bg p-3 text-xs text-loss">
            {tr(error)}
          </p>
        )}
      </div>
      {snapshot && book ? (
        <>
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            {[
              ["Portfolio equity", money(snapshot.equity)],
              ["Net P&L", money(snapshot.realizedPnl + snapshot.unrealizedPnl)],
              ["Max drawdown", `${snapshot.metrics.maxDrawdownPct.toFixed(2)}%`],
              ["Open positions", String(book.positions.length)],
              ["Fees paid", money(book.costs.feesPaid)],
              ["Funding paid", money(book.costs.fundingPaid)],
              ["Sharpe", snapshot.metrics.sharpe?.toFixed(2) ?? "—"],
              ["Rebalances", String(book.rebalances.length)],
            ].map(([label, value]) => (
              <div key={label} className="rounded-lg border border-line bg-surface p-3">
                <p className="text-xs text-ink-2">{tr(label)}</p>
                <p className="mt-1 font-mono text-lg font-semibold text-ink-1">{value}</p>
              </div>
            ))}
          </div>
          <div className="rounded-xl border border-line bg-surface p-4">
            <h3 className="mb-3 text-sm font-bold text-ink-1">{tr("Portfolio equity")}</h3>
            {active && (
              <CrossMarketEquityChart
                equityCurve={book.equityCurve.map((p) => ({ time: p.time, value: p.equity }))}
                benchmarkCurve={[]}
                normalize={false}
              />
            )}
          </div>
          <div className="overflow-x-auto rounded-xl border border-line bg-surface p-4">
            <h3 className="mb-3 text-sm font-bold text-ink-1">{tr("Open positions")}</h3>
            {book.positions.length ? (
              <table className="w-full text-left text-xs">
                <thead className="text-ink-2">
                  <tr>
                    {["Market", "Side", "Quantity", "Entry", "Mark", "Unrealized P&L"].map((h) => (
                      <th className="pb-2 pr-3" key={h}>
                        {tr(h)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {book.positions.map((p) => (
                    <tr key={p.symbol} className="border-t border-line text-ink-1">
                      <td className="py-2 pr-3">{p.symbol}</td>
                      <td>{p.qty > 0 ? tr("Long") : tr("Short")}</td>
                      <td>{Math.abs(p.qty).toFixed(5)}</td>
                      <td>{money(p.entryPrice)}</td>
                      <td>{money(p.markPrice)}</td>
                      <td>{money(p.unrealizedPnl)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="text-xs text-ink-2">
                {running
                  ? tr("No open positions. Waiting for the next eligible rebalance.")
                  : tr("All positions are closed.")}
              </p>
            )}
          </div>
          {book.trades.length > 0 && (
            <div className="overflow-x-auto rounded-xl border border-line bg-surface p-4">
              <h3 className="mb-3 text-sm font-bold text-ink-1">{tr("Closed positions")}</h3>
              <p className="mb-3 text-xs text-ink-2">
                {tr("Latest 20 position episodes. P&L includes trading fees; funding is reported separately above.")}
              </p>
              <table className="w-full text-left text-xs">
                <thead className="text-ink-2">
                  <tr>
                    {["Market", "Side", "Opened", "Closed", "P&L"].map((label) => (
                      <th key={label} className="pb-2 pr-3">
                        {tr(label)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {book.trades
                    .slice(-20)
                    .reverse()
                    .map((trade, index) => (
                      <tr
                        key={`${trade.reasonOpen}-${trade.entryTime}-${index}`}
                        className="border-t border-line text-ink-1"
                      >
                        <td className="py-2 pr-3">
                          {trade.reasonOpen.replace(/^.*\(/, "").replace(/\)$/, "")}
                        </td>
                        <td>{tr(trade.side)}</td>
                        <td>{trade.entryTime.slice(0, 10)}</td>
                        <td>{trade.exitTime?.slice(0, 10)}</td>
                        <td>{money(trade.pnl)}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="rounded-xl border border-line bg-surface p-4">
            <h3 className="mb-3 text-sm font-bold text-ink-1">{tr("Recent rebalances")}</h3>
            <ul className="space-y-2 text-xs text-ink-2">
              {book.rebalances
                .slice(-10)
                .reverse()
                .map((r) => (
                  <li key={r.index}>
                    {r.time.slice(0, 16).replace("T", " ")} {tr("UTC ·")}{" "}
                    {Object.keys(r.filledWeights).length} {tr("positions · turnover")}{" "}
                    {(r.turnover * 100).toFixed(1)}{tr("% · fees")} {money(r.feesPaid)}
                    {r.diagnostics?.reason ? ` · ${r.diagnostics.reason}` : ""}
                  </li>
                ))}
            </ul>
          </div>
        </>
      ) : (
        !loading && (
          <div className="rounded-xl border border-dashed border-line p-10 text-center text-sm text-ink-2">
            {tr("Start a session to track combined equity, market positions and rebalances here.")}
          </div>
        )
      )}
    </section>
  );
}
