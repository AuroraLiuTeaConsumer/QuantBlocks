/**
 * Live trading gates. Everything is off unless explicitly enabled:
 *
 *   LIVE_TRADING_ENABLED=true        live routes and the live worker work at all
 *   LIVE_TRADING_TOKEN=<secret>      operator token, required on every /api/live route
 *   LIVE_TRADING_ALLOW_MAINNET=true  mainnet accounts may be added and traded
 *   LIVE_SECRETS_KEY=<32 bytes>      encrypts stored exchange credentials
 *
 * The app has no per-user accounts yet (see middleware.ts), so the operator
 * token is what stands between a browser and a real-money account.
 */

import { timingSafeEqual, createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import type { Network } from "./types";

export function liveTradingEnabled(): boolean {
  return process.env.LIVE_TRADING_ENABLED === "true";
}

export function mainnetAllowed(): boolean {
  return process.env.LIVE_TRADING_ALLOW_MAINNET === "true";
}

export function assertNetworkAllowed(network: Network): void {
  if (network === "mainnet" && !mainnetAllowed()) {
    throw new Error("Mainnet trading is disabled. Set LIVE_TRADING_ALLOW_MAINNET=true on the server to enable it.");
  }
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/** Constant-time token comparison. */
export function tokenMatches(given: string | null, expected: string | undefined): boolean {
  if (!given || !expected || expected.length < 16) return false;
  return timingSafeEqual(digest(given), digest(expected));
}

/**
 * Guard for every live route. Returns a response to send when the request is
 * refused, or null when it may proceed.
 */
export function guardLiveRequest(req: NextRequest): NextResponse | null {
  if (!liveTradingEnabled()) {
    return NextResponse.json({ error: "Live trading is disabled on this server (LIVE_TRADING_ENABLED).", code: "disabled" }, { status: 403 });
  }
  const expected = process.env.LIVE_TRADING_TOKEN;
  if (!expected || expected.length < 16) {
    return NextResponse.json({ error: "LIVE_TRADING_TOKEN must be set (16+ characters) before live trading can be used.", code: "no-token" }, { status: 403 });
  }
  if (!tokenMatches(req.headers.get("x-live-token"), expected)) {
    return NextResponse.json({ error: "Operator token missing or wrong.", code: "bad-token" }, { status: 401 });
  }
  return null;
}
