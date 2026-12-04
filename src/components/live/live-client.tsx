"use client";

/**
 * Shared live-trading client pieces: the operator token (kept in
 * sessionStorage and synced between the top-nav account menu and the
 * strategy's live panel), the API helper and the exchange-account form.
 */

import { useCallback, useEffect, useState } from "react";
import { useUITranslation } from "@/lib/i18n/I18nProvider";

export const TOKEN_KEY = "qb-live-token";
const TOKEN_EVENT = "qb-live-token-change";

export type LiveStatus = { enabled: boolean; mainnetAllowed: boolean; tokenConfigured: boolean; secretsKeyConfigured: boolean };
export type LiveAccount = { id: string; label: string; venue: string; network: string; publicId: string };

/** Operator token shared by every live-trading control on the page. */
export function useLiveToken(): [string, (token: string) => void] {
  const [token, setTokenState] = useState("");
  useEffect(() => {
    const read = () => setTokenState(sessionStorage.getItem(TOKEN_KEY) ?? "");
    read();
    window.addEventListener(TOKEN_EVENT, read);
    return () => window.removeEventListener(TOKEN_EVENT, read);
  }, []);
  const setToken = useCallback((next: string) => {
    if (next) sessionStorage.setItem(TOKEN_KEY, next);
    else sessionStorage.removeItem(TOKEN_KEY);
    window.dispatchEvent(new Event(TOKEN_EVENT));
  }, []);
  return [token, setToken];
}

export function useLiveApi(token: string) {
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

export const liveInput = "hl-input w-full text-[12.5px]";
export const liveLabel = "flex flex-col gap-1 text-[11.5px] text-ink-3";
const input = liveInput;
const label = liveLabel;

export function AccountForm({ api, mainnetAllowed, onAdded }: { api: ReturnType<typeof useLiveApi>; mainnetAllowed: boolean; onAdded: () => void }) {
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
      {error && <p className="text-[12px] text-[var(--red)]">{tr(error)}</p>}
      <button type="button" className="hl-btn-primary h-8" disabled={busy} onClick={submit}>{busy ? tr("Saving…") : tr("Save account")}</button>
    </div>
  );
}
