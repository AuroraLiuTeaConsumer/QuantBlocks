"use client";

/**
 * Live trading panel: operator token, exchange accounts, arming a strategy
 * and controlling its live session. Orders are only ever sent by the live
 * worker; this panel writes intent and shows what the worker did.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { useUITranslation } from "@/lib/i18n/I18nProvider";
import { KV } from "./ui";
import { fmtUsd } from "./format";

const TOKEN_KEY = "qb-live-token";
const WORKER_STALE_MS = 30_000;

type Status = { enabled: boolean; mainnetAllowed: boolean; tokenConfigured: boolean; secretsKeyConfigured: boolean };
type Account = { id: string; label: string; venue: string; network: string; publicId: string };
type LiveOrder = { id: string; kind: string; side: string; qty: number; status: string; filledQty: number; avgPrice: number | null; refPrice: number | null; triggerPrice: number | null; error: string | null; createdAt: string };
type LiveEvent = { id: string; level: string; kind: string; message: string; createdAt: string };
type Session = {
  id: string;
  status: string;
  haltReason: string | null;
  requestedAction: string | null;
  venueSymbol: string;
  instrument: string;
  lastQty: number;
  expectedQty: number;
  lastEntryPrice: number | null;
  lastMark: number | null;
  lastEquity: number | null;
  dayStartEquity: number | null;
  lastCycleAt: string | null;
  lastError: string | null;
  maxNotionalUsd: number;
  maxLeverage: number;
  maxDailyLossPct: number;
  hardStopPct: number | null;
  qtyMultiplier: number;
  account: Account;
  orders?: LiveOrder[];
  events?: LiveEvent[];
  shadow?: { barCursor: string | null; positionSide: string | null; positionQty: number; status: string } | null;
};

function useLiveApi(token: string) {
  return useCallback(
    async <T,>(path: string, init?: { method?: string; body?: unknown }): Promise<T> => {
      const res = await fetch(path, {
        method: init?.method ?? "GET",
        headers: { "content-type": "application/json", "x-live-token": token },
        body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
      });
      const json = (await res.json().catch(() => ({}))) as T & { error?: string };
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      return json;
    },
    [token],
  );
}

const input = "hl-input w-full text-[12.5px]";
const label = "flex flex-col gap-1 text-[11.5px] text-ink-3";

const STATUS_COLOR: Record<string, string> = {
  running: "var(--green)",
  warming: "var(--sage-ink)",
  paused: "var(--sage-ink)",
  stopping: "var(--sage-ink)",
  halted: "var(--red)",
  stopped: "var(--text-2)",
};

function AccountForm({ api, mainnetAllowed, onAdded }: { api: ReturnType<typeof useLiveApi>; mainnetAllowed: boolean; onAdded: () => void }) {
  const tr = useUITranslation();
  const [venue, setVenue] = useState<"hyperliquid" | "binance">("hyperliquid");
  const [network, setNetwork] = useState<"testnet" | "mainnet">("testnet");
  const [f, setF] = useState({ label: "", accountAddress: "", agentPrivateKey: "", apiKey: "", apiSecret: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const body =
        venue === "hyperliquid"
          ? { venue, network, label: f.label, accountAddress: f.accountAddress, agentPrivateKey: f.agentPrivateKey }
          : { venue, network, label: f.label, apiKey: f.apiKey, apiSecret: f.apiSecret };
      await api("/api/live/accounts", { method: "POST", body });
      setF({ label: "", accountAddress: "", agentPrivateKey: "", apiKey: "", apiSecret: "" });
      onAdded();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-line-hair p-2.5">
      <div className="grid grid-cols-2 gap-2">
        <label className={label}>{tr("Exchange")}
          <select className={input} value={venue} onChange={(e) => setVenue(e.target.value as typeof venue)}>
            <option value="hyperliquid">Hyperliquid</option>
            <option value="binance">Binance USDⓈ-M</option>
          </select>
        </label>
        <label className={label}>{tr("Network")}
          <select className={input} value={network} onChange={(e) => setNetwork(e.target.value as typeof network)}>
            <option value="testnet">{tr("Testnet")}</option>
            <option value="mainnet" disabled={!mainnetAllowed}>{tr("Mainnet")}{mainnetAllowed ? "" : ` (${tr("disabled")})`}</option>
          </select>
        </label>
      </div>
      <label className={label}>{tr("Label")}<input className={input} value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} /></label>
      {venue === "hyperliquid" ? (
        <>
          <label className={label}>{tr("Account address (holds the funds)")}<input className={input} placeholder="0x…" value={f.accountAddress} onChange={(e) => setF({ ...f, accountAddress: e.target.value })} /></label>
          <label className={label}>{tr("API wallet private key")}<input className={input} type="password" autoComplete="off" placeholder="0x…" value={f.agentPrivateKey} onChange={(e) => setF({ ...f, agentPrivateKey: e.target.value })} /></label>
          <p className="text-[11.5px] text-ink-3">{tr("Use an API wallet approved on Hyperliquid, never the main wallet key. API wallets can trade but cannot withdraw.")}</p>
        </>
      ) : (
        <>
          <label className={label}>{tr("API key")}<input className={input} autoComplete="off" value={f.apiKey} onChange={(e) => setF({ ...f, apiKey: e.target.value })} /></label>
          <label className={label}>{tr("API secret")}<input className={input} type="password" autoComplete="off" value={f.apiSecret} onChange={(e) => setF({ ...f, apiSecret: e.target.value })} /></label>
          <p className="text-[11.5px] text-ink-3">{tr("Enable futures trading only. Leave withdrawals off and restrict the key to this server's IP.")}</p>
        </>
      )}
      {error && <p className="text-[12px] text-[var(--red)]">{error}</p>}
      <button type="button" className="hl-btn-primary h-8" disabled={busy} onClick={submit}>{busy ? tr("Saving…") : tr("Save account")}</button>
    </div>
  );
}

function ArmForm({ api, strategyId, instrument, accounts, onArmed }: { api: ReturnType<typeof useLiveApi>; strategyId: string; instrument: string; accounts: Account[]; onArmed: () => void }) {
  const tr = useUITranslation();
  const [picked, setPicked] = useState("");
  // Accounts arrive after first render; default to the first one until the user picks.
  const accountId = accounts.some((a) => a.id === picked) ? picked : (accounts[0]?.id ?? "");
  const setAccountId = setPicked;
  const [v, setV] = useState({ qtyMultiplier: "1", allocationUsd: "1000", maxNotionalUsd: "1000", maxLeverage: "1", maxDailyLossPct: "3", hardStopPct: "5", maxSlippageBps: "30", confirm: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const account = accounts.find((a) => a.id === accountId);
  const mainnet = account?.network === "mainnet";
  const n = (s: string) => Number(s);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/strategies/${strategyId}/live`, {
        method: "POST",
        body: {
          accountId,
          qtyMultiplier: n(v.qtyMultiplier),
          allocationUsd: n(v.allocationUsd),
          maxNotionalUsd: n(v.maxNotionalUsd),
          maxLeverage: n(v.maxLeverage),
          maxDailyLossPct: n(v.maxDailyLossPct),
          hardStopPct: v.hardStopPct.trim() === "" ? null : n(v.hardStopPct),
          maxSlippageBps: Math.round(n(v.maxSlippageBps)),
          ...(mainnet ? { confirm: v.confirm } : {}),
        },
      });
      onArmed();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const num = (key: keyof typeof v, text: string, tip: string) => (
    <label className={label} title={tr(tip)}>{tr(text)}
      <input className={input} inputMode="decimal" value={v[key]} onChange={(e) => setV({ ...v, [key]: e.target.value })} />
    </label>
  );
  if (accounts.length === 0) return <p className="text-[12px] text-ink-3">{tr("Add an exchange account first.")}</p>;
  return (
    <div className="flex flex-col gap-2">
      <label className={label}>{tr("Account")}
        <select className={input} value={accountId} onChange={(e) => setAccountId(e.target.value)}>
          {accounts.map((a) => <option key={a.id} value={a.id}>{a.label} · {a.venue} · {a.network}</option>)}
        </select>
      </label>
      <div className="grid grid-cols-2 gap-2">
        {num("qtyMultiplier", "Size multiplier", "Multiplies the strategy's own order quantity. Use a small value (e.g. 0.01) to start.")}
        {num("allocationUsd", "Allocation (USD)", "Starting equity of the strategy's evaluation session; account rules use it.")}
        {num("maxNotionalUsd", "Max position (USD)", "Hard cap on position value. Larger targets are cut down to this.")}
        {num("maxLeverage", "Max leverage", "Cap on position value ÷ account equity. Also set on the exchange.")}
        {num("maxDailyLossPct", "Daily loss limit %", "Flatten and halt when account equity falls this much in a UTC day.")}
        {num("hardStopPct", "Exchange stop %", "Reduce-only stop kept on the exchange, so the position is protected even if this server is down. Empty = none.")}
        {num("maxSlippageBps", "Max slippage (bps)", "Orders never fill worse than mark ± this.")}
      </div>
      {mainnet && (
        <label className={label}>{tr("Type {c} to trade real money", { c: `LIVE ${instrument}` })}
          <input className={input} value={v.confirm} onChange={(e) => setV({ ...v, confirm: e.target.value })} />
        </label>
      )}
      <p className="text-[11.5px] text-ink-3">{tr("The session starts flat and only follows entries the strategy makes after arming.")}</p>
      {error && <p className="text-[12px] text-[var(--red)]">{error}</p>}
      <button type="button" className="hl-btn-primary h-9" disabled={busy || !accountId} onClick={submit}>
        {busy ? tr("Checking exchange…") : mainnet ? tr("Arm on mainnet") : tr("Arm on testnet")}
      </button>
    </div>
  );
}

function SessionView({ api, session, onChanged }: { api: ReturnType<typeof useLiveApi>; session: Session; onChanged: () => void }) {
  const tr = useUITranslation();
  const [error, setError] = useState<string | null>(null);
  const act = async (action: "pause" | "resume" | "stop" | "kill") => {
    if (action === "kill" && !window.confirm(tr("Kill switch: close the position at market now and halt this session?"))) return;
    if (action === "stop" && !window.confirm(tr("Close the position and stop this live session?"))) return;
    setError(null);
    try {
      await api(`/api/live/sessions/${session.id}/action`, { method: "POST", body: { action } });
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const workerAlive = session.lastCycleAt != null && Date.now() - new Date(session.lastCycleAt).getTime() < WORKER_STALE_MS;
  const dayPnl = session.lastEquity != null && session.dayStartEquity != null ? session.lastEquity - session.dayStartEquity : null;
  const active = session.status !== "stopped";
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between">
        <span className="text-[13px] font-medium" style={{ color: STATUS_COLOR[session.status] }}>● {tr(session.status)}</span>
        <span className="text-[11.5px] text-ink-3">{session.account.label} · {session.account.venue} · {session.account.network}</span>
      </div>
      {session.account.network === "mainnet" && <p className="rounded-md border border-[var(--red)] px-2 py-1 text-[12px] text-[var(--red)]">{tr("Real money")}</p>}
      {active && !workerAlive && (
        <p className="rounded-md border border-[var(--red)] px-2 py-1 text-[12px] text-[var(--red)]">{tr("Live worker is not running. Nothing is being traded or monitored. Start it with npm run live:worker.")}</p>
      )}
      {session.haltReason && <p className="text-[12px] text-[var(--red)]">{tr(session.haltReason)}</p>}
      {session.requestedAction && <p className="text-[12px] text-sage-ink">{tr("Waiting for the worker to {a}…", { a: tr(session.requestedAction) })}</p>}
      <div className="flex flex-col gap-1.5">
        <KV k={tr("Position")} v={`${session.lastQty} ${session.venueSymbol.split("/")[0]}`} />
        {session.lastEntryPrice != null && <KV k={tr("Entry / mark")} v={`${session.lastEntryPrice} / ${session.lastMark ?? "—"}`} />}
        {session.shadow && <KV k={tr("Strategy wants")} v={session.shadow.positionSide ? `${session.shadow.positionSide} ${session.shadow.positionQty * session.qtyMultiplier}` : tr("flat")} tip={tr("Evaluation session position, before limits")} />}
        {session.lastEquity != null && <KV k={tr("Account equity")} v={fmtUsd(session.lastEquity)} />}
        {dayPnl != null && <KV k={tr("Today")} v={fmtUsd(dayPnl, 2, true)} color={dayPnl < 0 ? "var(--red)" : "var(--green)"} tip={tr("Limit {p}%", { p: session.maxDailyLossPct })} />}
        <KV k={tr("Limits")} v={`$${session.maxNotionalUsd} · ${session.maxLeverage}x${session.hardStopPct ? ` · ${tr("stop")} ${session.hardStopPct}%` : ""}`} />
        {session.lastError && <KV k={tr("Last message")} v={tr(session.lastError)} color="var(--sage-ink)" />}
      </div>
      {active && (
        <div className="grid grid-cols-3 gap-2">
          {["paused", "halted"].includes(session.status) ? (
            <button type="button" className="hl-btn-outline h-8 text-[12.5px]" onClick={() => act("resume")}>{tr("Resume")}</button>
          ) : (
            <button type="button" className="hl-btn-outline h-8 text-[12.5px]" disabled={session.status === "stopping"} onClick={() => act("pause")}>{tr("Pause")}</button>
          )}
          <button type="button" className="hl-btn-outline h-8 text-[12.5px]" disabled={session.status === "stopping"} onClick={() => act("stop")}>{tr("Close & stop")}</button>
          <button type="button" className="h-8 rounded-lg text-[12.5px] font-semibold text-white" style={{ background: "var(--red)" }} onClick={() => act("kill")}>{tr("Kill")}</button>
        </div>
      )}
      {error && <p className="text-[12px] text-[var(--red)]">{error}</p>}
      {session.orders && session.orders.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="text-[12px] text-ink-3">{tr("Orders")}</span>
          {session.orders.slice(0, 10).map((o) => {
            const slip = o.avgPrice && o.refPrice ? ((o.avgPrice - o.refPrice) / o.refPrice) * 10_000 * (o.side === "buy" ? 1 : -1) : null;
            return (
              <div key={o.id} className="flex justify-between text-[11.5px] text-ink-2" title={o.error ?? undefined}>
                <span>{new Date(o.createdAt).toLocaleTimeString()} · {o.kind} {o.side} {o.qty}</span>
                <span>{tr(o.status)}{o.filledQty > 0 ? ` ${o.filledQty}@${o.avgPrice}` : ""}{slip != null ? ` · ${slip.toFixed(1)}bps` : ""}{o.triggerPrice ? ` @${o.triggerPrice}` : ""}</span>
              </div>
            );
          })}
        </div>
      )}
      {session.events && session.events.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="text-[12px] text-ink-3">{tr("Activity")}</span>
          {session.events.slice(0, 25).map((e) => (
            <div key={e.id} className="text-[11.5px]" style={{ color: e.level === "error" ? "var(--red)" : e.level === "warn" ? "var(--sage-ink)" : "var(--text-2)" }}>
              {new Date(e.createdAt).toLocaleTimeString()} · {e.message}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function LivePanel({ strategyId, instrument, language }: { strategyId: string; instrument: string; language: string }) {
  const tr = useUITranslation();
  const [status, setStatus] = useState<Status | null>(null);
  const [token, setToken] = useState("");
  const [tokenDraft, setTokenDraft] = useState("");
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [detail, setDetail] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showAddAccount, setShowAddAccount] = useState(false);
  const [checks, setChecks] = useState<Record<string, string>>({});
  const api = useLiveApi(token);

  useEffect(() => {
    setToken(sessionStorage.getItem(TOKEN_KEY) ?? "");
    fetch("/api/live/status").then((r) => r.json()).then(setStatus).catch(() => setStatus(null));
  }, []);

  const active = useMemo(() => sessions.find((s) => s.status !== "stopped") ?? null, [sessions]);

  const refresh = useCallback(async () => {
    if (!token) return;
    try {
      const [a, s] = await Promise.all([
        api<{ accounts: Account[] }>("/api/live/accounts"),
        api<{ sessions: Session[] }>(`/api/strategies/${strategyId}/live`),
      ]);
      setAccounts(a.accounts);
      setSessions(s.sessions);
      const current = s.sessions.find((x) => x.status !== "stopped") ?? s.sessions[0];
      setDetail(current ? await api<Session>(`/api/live/sessions/${current.id}`) : null);
      setError(null);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setError(message);
      if (/token/i.test(message)) {
        sessionStorage.removeItem(TOKEN_KEY);
        setToken("");
      }
    }
  }, [api, strategyId, token]);

  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => void refresh(), 3_000);
    return () => clearInterval(t);
  }, [active, refresh]);

  if (!status) return <p className="text-[12px] text-ink-3">{tr("Loading…")}</p>;
  if (!status.enabled || !status.tokenConfigured || !status.secretsKeyConfigured) {
    return (
      <div className="flex flex-col gap-2 text-[12.5px] text-ink-2">
        <p>{tr("Live trading is turned off on this server.")}</p>
        <p className="text-ink-3">{tr("To enable it, set these in the server environment and restart, then run the live worker:")}</p>
        <pre className="whitespace-pre-wrap rounded-md bg-[var(--secondary)] p-2 text-[11.5px]">{`LIVE_TRADING_ENABLED=true\nLIVE_TRADING_TOKEN=<16+ random characters>\nLIVE_SECRETS_KEY=<openssl rand -base64 32>\n# optional, real money:\nLIVE_TRADING_ALLOW_MAINNET=true\n\nnpm run live:worker`}</pre>
      </div>
    );
  }
  if (!token) {
    return (
      <div className="flex flex-col gap-2">
        <p className="text-[12.5px] text-ink-2">{tr("Enter the operator token to use live trading.")}</p>
        <input className={input} type="password" autoComplete="off" value={tokenDraft} onChange={(e) => setTokenDraft(e.target.value)} />
        {error && <p className="text-[12px] text-[var(--red)]">{error}</p>}
        <button type="button" className="hl-btn-primary h-8" disabled={tokenDraft.length < 16} onClick={() => { sessionStorage.setItem(TOKEN_KEY, tokenDraft); setToken(tokenDraft); setTokenDraft(""); }}>
          {tr("Unlock")}
        </button>
      </div>
    );
  }

  const checkAccount = async (id: string) => {
    setChecks((c) => ({ ...c, [id]: tr("Checking…") }));
    try {
      const r = await api<{ ok: boolean; equity?: number; currency?: string; error?: string }>(`/api/live/accounts/${id}/check`, { method: "POST" });
      setChecks((c) => ({ ...c, [id]: r.ok ? `✓ ${r.equity?.toFixed(2)} ${r.currency}` : `✗ ${r.error}` }));
    } catch (e) {
      setChecks((c) => ({ ...c, [id]: `✗ ${e instanceof Error ? e.message : String(e)}` }));
    }
  };

  return (
    <div className="flex flex-col gap-3">
      {error && <p className="text-[12px] text-[var(--red)]">{error}</p>}
      {language === "cross_market" ? (
        <p className="text-[12.5px] text-ink-2">{tr("Live trading supports single-market strategies only for now.")}</p>
      ) : active && detail ? (
        <SessionView api={api} session={detail} onChanged={refresh} />
      ) : (
        <>
          {detail && detail.status === "stopped" && <p className="text-[11.5px] text-ink-3">{tr("Last session stopped.")}</p>}
          <ArmForm api={api} strategyId={strategyId} instrument={instrument} accounts={accounts ?? []} onArmed={refresh} />
        </>
      )}
      <div className="flex flex-col gap-1.5 border-t border-line-hair pt-2.5">
        <div className="flex items-center justify-between">
          <span className="text-[12px] text-ink-3">{tr("Exchange accounts")}</span>
          <button type="button" className="text-[12px] text-[var(--accent)]" onClick={() => setShowAddAccount((x) => !x)}>{showAddAccount ? tr("Cancel") : tr("Add")}</button>
        </div>
        {(accounts ?? []).map((a) => (
          <div key={a.id} className="flex flex-col text-[12px] text-ink-2">
            <div className="flex justify-between">
              <span>{a.label} · {a.venue} · <span style={{ color: a.network === "mainnet" ? "var(--red)" : undefined }}>{a.network}</span></span>
              <button type="button" className="text-[var(--accent)]" onClick={() => void checkAccount(a.id)}>{tr("Check")}</button>
            </div>
            <span className="truncate text-[11px] text-ink-3">{a.publicId}{checks[a.id] ? ` · ${checks[a.id]}` : ""}</span>
          </div>
        ))}
        {showAddAccount && <AccountForm api={api} mainnetAllowed={status.mainnetAllowed} onAdded={() => { setShowAddAccount(false); void refresh(); }} />}
      </div>
      <button type="button" className="self-start text-[11.5px] text-ink-3 underline" onClick={() => { sessionStorage.removeItem(TOKEN_KEY); setToken(""); }}>{tr("Lock")}</button>
    </div>
  );
}
