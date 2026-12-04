"use client";

/**
 * Top-nav trading-account menu (Hyperliquid-style "Connect"): unlock with the
 * operator token, list and check exchange accounts, add one. Arming a
 * strategy stays on the strategy page ("Go live").
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useUITranslation } from "@/lib/i18n/I18nProvider";
import { AccountForm, liveInput, useLiveApi, useLiveToken, type LiveAccount, type LiveStatus } from "@/components/live/live-client";

export const OPEN_ACCOUNTS_EVENT = "qb-open-accounts";

export function AccountsMenu() {
  const tr = useUITranslation();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<LiveStatus | null>(null);
  const [token, setToken] = useLiveToken();
  const [tokenDraft, setTokenDraft] = useState("");
  const [accounts, setAccounts] = useState<LiveAccount[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [checks, setChecks] = useState<Record<string, string>>({});
  const api = useLiveApi(token);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(OPEN_ACCOUNTS_EVENT, show);
    return () => window.removeEventListener(OPEN_ACCOUNTS_EVENT, show);
  }, []);
  // Status is fetched lazily, the first time the menu opens.
  useEffect(() => {
    if (!open || status) return;
    fetch("/api/live/status").then((r) => r.json()).then(setStatus).catch(() => setStatus(null));
  }, [open, status]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!rootRef.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("mousedown", onDown); window.removeEventListener("keydown", onKey); };
  }, [open]);

  const load = useCallback(async () => {
    if (!token) { setAccounts(null); return; }
    try {
      setAccounts((await api<{ accounts: LiveAccount[] }>("/api/live/accounts")).accounts);
      setError(null);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setError(message);
      if (/token/i.test(message)) setToken("");
    }
  }, [api, token, setToken]);
  useEffect(() => { if (open) void load(); }, [open, load]);

  const check = async (id: string) => {
    setChecks((c) => ({ ...c, [id]: tr("Checking…") }));
    try {
      const r = await api<{ ok: boolean; equity?: number; currency?: string; error?: string }>(`/api/live/accounts/${id}/check`, { method: "POST" });
      setChecks((c) => ({ ...c, [id]: r.ok ? `✓ ${r.equity?.toFixed(2)} ${r.currency}` : `✗ ${r.error}` }));
    } catch (e) {
      setChecks((c) => ({ ...c, [id]: `✗ ${e instanceof Error ? e.message : String(e)}` }));
    }
  };

  const connected = !!token && (accounts?.length ?? 0) > 0;
  const enabled = status && status.enabled && status.tokenConfigured && status.secretsKeyConfigured;

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((v) => !v)}
        className={`flex h-[34px] items-center gap-1.5 rounded-lg px-3 text-[12.5px] ${connected ? "border border-line-strong bg-surface text-ink-1" : "hl-btn-sage"}`}
      >
        {connected && <span className="h-1.5 w-1.5 rounded-full bg-[var(--green)]" aria-hidden="true" />}
        {connected ? tr("{n} accounts", { n: accounts!.length }) : tr("Connect")}
      </button>
      {open && (
        <div role="dialog" aria-label={tr("Trading accounts")} className="absolute right-0 top-[40px] z-50 flex w-[340px] flex-col gap-2.5 rounded-lg border border-line bg-surface p-3 text-[12.5px] shadow-[0_8px_24px_rgba(4,6,12,0.12)]">
          <div className="flex items-center justify-between">
            <span className="text-[13px] text-ink-1">{tr("Trading accounts")}</span>
            {token && <button type="button" className="text-[11.5px] text-ink-3 underline" onClick={() => { setToken(""); setAccounts(null); }}>{tr("Lock")}</button>}
          </div>
          {!status ? (
            <p className="text-ink-3">{tr("Loading…")}</p>
          ) : !enabled ? (
            <p className="text-ink-2">{tr("Live trading is turned off on this server. Set LIVE_TRADING_ENABLED, LIVE_TRADING_TOKEN and LIVE_SECRETS_KEY, then run the live worker.")}</p>
          ) : !token ? (
            <>
              <p className="text-ink-2">{tr("Enter the operator token to use live trading.")}</p>
              <input className={liveInput} type="password" autoComplete="off" aria-label={tr("Operator token")} value={tokenDraft} onChange={(e) => setTokenDraft(e.target.value)} />
              {error && <p className="text-[12px] text-[var(--red)]">{tr(error)}</p>}
              <button type="button" className="hl-btn-primary h-8" disabled={tokenDraft.length < 16} onClick={() => { setToken(tokenDraft); setTokenDraft(""); }}>{tr("Unlock")}</button>
            </>
          ) : (
            <>
              {error && <p className="text-[12px] text-[var(--red)]">{tr(error)}</p>}
              {accounts === null ? (
                <p className="text-ink-3">{tr("Loading…")}</p>
              ) : accounts.length === 0 ? (
                <p className="text-ink-3">{tr("No exchange accounts yet.")}</p>
              ) : (
                <div className="flex max-h-[220px] flex-col gap-1.5 overflow-y-auto">
                  {accounts.map((a) => (
                    <div key={a.id} className="flex flex-col rounded-lg border border-line-hair px-2.5 py-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-ink-1">{a.label} <span className="text-ink-3">· {a.venue} ·</span> <span style={{ color: a.network === "mainnet" ? "var(--red)" : "var(--text-2)" }}>{tr(a.network === "mainnet" ? "Mainnet" : "Testnet")}</span></span>
                        <button type="button" className="shrink-0 text-[12px] text-[var(--accent)]" onClick={() => void check(a.id)}>{tr("Check")}</button>
                      </div>
                      <span className="truncate text-[11px] text-ink-3">{a.publicId}{checks[a.id] ? ` · ${checks[a.id]}` : ""}</span>
                    </div>
                  ))}
                </div>
              )}
              {adding ? (
                <>
                  <AccountForm api={api} mainnetAllowed={status.mainnetAllowed} onAdded={() => { setAdding(false); void load(); }} />
                  <button type="button" className="self-start text-[12px] text-ink-3" onClick={() => setAdding(false)}>{tr("Cancel")}</button>
                </>
              ) : (
                <button type="button" className="hl-btn-outline h-8" onClick={() => setAdding(true)}>{tr("Add exchange account")}</button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
