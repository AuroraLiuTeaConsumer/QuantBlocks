/**
 * Hyperliquid and Binance USDⓈ-M futures through ccxt.
 *
 * ccxt does request signing (EIP-712 for Hyperliquid, HMAC for Binance), so
 * nothing here handles raw keys beyond passing them in. Exchange behaviour
 * this relies on was checked against the installed ccxt source (4.5.x):
 *  - `clientOrderId` maps to Hyperliquid `cloid` (0x + 32 hex) and Binance
 *    `newClientOrderId` / `clientAlgoId` (≤ 36 chars).
 *  - `stopLossPrice` + `reduceOnly` creates a reduce-only stop-market order;
 *    Binance conditional orders go through the algo endpoints, which is why
 *    fetching and cancelling them passes `{ trigger: true }`.
 */

import { createHash } from "node:crypto";
import ccxt from "ccxt";
import type { Exchange, Order } from "ccxt";
import {
  VenueRejectedError,
  VenueUncertainError,
  type ExecutionVenue,
  type IocOrderRequest,
  type MarketSpec,
  type Network,
  type OrderReport,
  type RestingStop,
  type StopOrderRequest,
  type VenueAccount,
  type VenueCredentials,
  type VenueId,
  type VenuePosition,
} from "../types";

const HL_CLOID_PREFIX = "0x7162"; // "qb"
const BN_CLIENT_PREFIX = "qb-";
const TIMEOUT_MS = 15_000;

function num(value: unknown): number | null {
  const n = typeof value === "string" ? Number(value) : typeof value === "number" ? value : NaN;
  return Number.isFinite(n) ? n : null;
}

/** Map a ccxt error to "nothing happened" vs "we don't know what happened". */
function classify(err: unknown): Error {
  if (err instanceof ccxt.NetworkError) return new VenueUncertainError(err.message);
  if (err instanceof ccxt.BaseError) return new VenueRejectedError(err.message);
  return new VenueUncertainError(err instanceof Error ? err.message : String(err));
}

function toReport(o: Order, clientOrderId: string, requestedQty: number): OrderReport {
  const info = (o.info ?? {}) as Record<string, unknown>;
  const hlFilled = (info.filled ?? null) as Record<string, unknown> | null;
  const filled = num(o.filled) ?? num(hlFilled?.totalSz) ?? 0;
  // Never fall back to the order's limit price: that is the worst allowed
  // price, not the fill, and would overstate slippage.
  const avg = num(o.average) ?? num(hlFilled?.avgPx);
  const amount = num(o.amount) ?? requestedQty;
  const remaining = num(o.remaining) ?? Math.max(0, amount - filled);
  const done = filled >= amount - amount * 1e-9;
  let status: OrderReport["status"];
  switch (o.status) {
    case "open":
      status = filled > 0 ? "partial" : "open";
      break;
    case "closed":
      status = done ? "filled" : filled > 0 ? "partial" : "canceled";
      break;
    case "rejected":
      status = "rejected";
      break;
    default: // canceled, expired, or unparsed: decide by what filled
      status = filled <= 0 ? "canceled" : done ? "filled" : "partial";
  }
  return {
    clientOrderId,
    exchangeOrderId: o.id ? String(o.id) : null,
    status,
    filledQty: filled,
    avgPrice: avg,
    remainingQty: o.status === "open" ? remaining : 0,
  };
}

export class CcxtVenue implements ExecutionVenue {
  readonly id: VenueId;
  readonly network: Network;
  private ex: Exchange;
  private marketsLoaded = false;

  constructor(creds: VenueCredentials, network: Network) {
    this.id = creds.venue;
    this.network = network;
    if (creds.venue === "hyperliquid") {
      this.ex = new ccxt.hyperliquid({
        walletAddress: creds.accountAddress,
        privateKey: creds.agentPrivateKey,
        enableRateLimit: true,
        timeout: TIMEOUT_MS,
        options: { defaultType: "swap" },
      });
    } else {
      this.ex = new ccxt.binanceusdm({
        apiKey: creds.apiKey,
        secret: creds.apiSecret,
        enableRateLimit: true,
        timeout: TIMEOUT_MS,
        options: { defaultType: "future", adjustForTimeDifference: true },
      });
    }
    if (network === "testnet") {
      // Binance retired its futures testnet into "Demo Trading" (demo-fapi);
      // ccxt refuses sandbox mode for futures. Keys from either site work there.
      if (creds.venue === "binance") (this.ex as unknown as { enableDemoTrading(on: boolean): void }).enableDemoTrading(true);
      else this.ex.setSandboxMode(true);
    }
  }

  private async markets(): Promise<void> {
    if (!this.marketsLoaded) {
      await this.ex.loadMarkets();
      this.marketsLoaded = true;
    }
  }

  async preflight(symbol: string): Promise<void> {
    await this.markets();
    if (!this.ex.markets?.[symbol]) throw new Error(`${this.id} has no market ${symbol}.`);
    if (this.ex.markets[symbol].active === false) throw new Error(`${symbol} is not trading on ${this.id} (delisted or suspended).`);
    if (this.id === "binance") {
      const mode = await this.ex.fetchPositionMode(symbol);
      if (mode.hedged) {
        throw new Error("Binance account is in Hedge Mode. Switch the futures account to One-way Mode before trading live.");
      }
    }
    await this.getAccount();
  }

  async getMarket(symbol: string): Promise<MarketSpec> {
    await this.markets();
    const m = this.ex.market(symbol);
    const p = m.precision.amount;
    const step = p == null ? 0 : this.ex.precisionMode === ccxt.TICK_SIZE ? p : Math.pow(10, -p);
    return {
      symbol,
      qtyStep: step,
      minQty: m.limits?.amount?.min ?? step,
      minNotional: m.limits?.cost?.min ?? (this.id === "hyperliquid" ? 10 : 0),
      maxLeverage: m.limits?.leverage?.max ?? null,
    };
  }

  async getMarkPrice(symbol: string): Promise<number> {
    await this.markets();
    if (this.ex.has.fetchMarkPrice) {
      const t = await this.ex.fetchMarkPrice(symbol);
      const mark = num(t.markPrice) ?? num(t.last);
      if (mark) return mark;
    }
    const t = await this.ex.fetchTicker(symbol);
    const info = (t.info ?? {}) as Record<string, unknown>;
    const mark = num(t.markPrice) ?? num(info.markPx) ?? num(t.last) ?? num(t.close);
    if (!mark) throw new Error(`No mark price for ${symbol}.`);
    return mark;
  }

  async getPosition(symbol: string): Promise<VenuePosition> {
    await this.markets();
    const positions = await this.ex.fetchPositions();
    let qty = 0;
    let entry: number | null = null;
    let otherGrossNotional = 0;
    for (const p of positions) {
      if (p.symbol !== symbol) {
        if (num(p.contracts) === 0) continue;
        const notional = num(p.notional);
        if (notional == null) throw new Error("Cannot value other open positions on this account.");
        otherGrossNotional += Math.abs(notional);
        continue;
      }
      const contracts = num(p.contracts) ?? 0;
      const size = contracts * (num(p.contractSize) ?? 1);
      if (size === 0) continue;
      qty += p.side === "short" ? -size : size;
      entry = num(p.entryPrice);
    }
    return { qty, entryPrice: qty === 0 ? null : entry, otherGrossNotional };
  }

  async getAccount(): Promise<VenueAccount> {
    const bal = await this.ex.fetchBalance();
    const info = (bal.info ?? {}) as Record<string, unknown>;
    if (this.id === "hyperliquid") {
      const summary = (info.marginSummary ?? {}) as Record<string, unknown>;
      const total = bal.total as unknown as Record<string, number | undefined>;
      const equity = num(summary.accountValue) ?? num(total?.USDC);
      if (equity == null) throw new Error("Hyperliquid balance has no account value.");
      return { equity, currency: "USDC" };
    }
    const total = bal.total as unknown as Record<string, number | undefined>;
    const equity = num(info.totalMarginBalance) ?? num(total?.USDT);
    if (equity == null) throw new Error("Binance balance has no USDT margin balance.");
    return { equity, currency: "USDT" };
  }

  async setLeverage(symbol: string, leverage: number): Promise<void> {
    await this.markets();
    const lev = Math.max(1, Math.ceil(leverage));
    if (this.id === "hyperliquid") await this.ex.setLeverage(lev, symbol, { marginMode: "cross" });
    else await this.ex.setLeverage(lev, symbol);
  }

  async placeIoc(req: IocOrderRequest): Promise<OrderReport> {
    await this.markets();
    let amount: number;
    let price: number;
    try {
      amount = Number(this.ex.amountToPrecision(req.symbol, req.qty));
      price = Number(this.ex.priceToPrecision(req.symbol, req.limitPrice));
    } catch (err) {
      throw new VenueRejectedError(`Order size or price invalid for ${req.symbol}: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!(amount > 0)) throw new VenueRejectedError(`Order size ${req.qty} rounds to zero on ${req.symbol}.`);
    let order: Order;
    try {
      order = await this.ex.createOrder(req.symbol, "limit", req.side, amount, price, {
        timeInForce: "IOC",
        reduceOnly: req.reduceOnly,
        clientOrderId: req.clientOrderId,
      });
    } catch (err) {
      throw classify(err);
    }
    const report = toReport(order, req.clientOrderId, amount);
    // Thin create responses (no status, or a fill without an average price,
    // as Binance returns): ask the exchange for the authoritative state.
    if ((order.filled == null && order.status == null) || (report.filledQty > 0 && report.avgPrice == null)) {
      const fetched = await this.getOrder(req.symbol, req.clientOrderId).catch(() => null);
      if (fetched) return { ...fetched, avgPrice: fetched.avgPrice ?? report.avgPrice };
    }
    return report;
  }

  async getOrder(symbol: string, clientOrderId: string): Promise<OrderReport | null> {
    await this.markets();
    try {
      const o = await this.ex.fetchOrder(this.id === "hyperliquid" ? clientOrderId : (undefined as unknown as string), symbol, { clientOrderId });
      return toReport(o, clientOrderId, num(o.amount) ?? 0);
    } catch (err) {
      if (err instanceof ccxt.OrderNotFound) return null;
      throw err;
    }
  }

  async placeStop(req: StopOrderRequest): Promise<{ exchangeOrderId: string | null }> {
    await this.markets();
    const amount = Number(this.ex.amountToPrecision(req.symbol, req.qty));
    const trigger = Number(this.ex.priceToPrecision(req.symbol, req.triggerPrice));
    const params: Record<string, unknown> = { stopLossPrice: trigger, reduceOnly: true, clientOrderId: req.clientOrderId };
    if (this.id === "binance") params.workingType = "MARK_PRICE";
    try {
      // Hyperliquid needs a reference price to bound the stop's market fill.
      const o = await this.ex.createOrder(req.symbol, "market", req.side, amount, this.id === "hyperliquid" ? trigger : undefined, params);
      return { exchangeOrderId: o.id ? String(o.id) : null };
    } catch (err) {
      throw classify(err);
    }
  }

  private ours(clientOrderId: string | undefined): boolean {
    if (!clientOrderId) return false;
    return this.id === "hyperliquid" ? clientOrderId.toLowerCase().startsWith(HL_CLOID_PREFIX) : clientOrderId.startsWith(BN_CLIENT_PREFIX);
  }

  async getStops(symbol: string): Promise<RestingStop[]> {
    await this.markets();
    const orders = await this.ex.fetchOpenOrders(symbol, undefined, undefined, this.id === "binance" ? { trigger: true } : {});
    return orders
      .filter((o) => (num(o.triggerPrice) ?? num(o.stopLossPrice) ?? num(o.stopPrice)) != null && this.ours(o.clientOrderId))
      .map((o) => ({
        clientOrderId: o.clientOrderId ?? null,
        exchangeOrderId: String(o.id),
        side: o.side as "buy" | "sell",
        qty: num(o.remaining) ?? num(o.amount) ?? 0,
        triggerPrice: (num(o.triggerPrice) ?? num(o.stopLossPrice) ?? num(o.stopPrice))!,
      }));
  }

  async cancelStop(symbol: string, stop: RestingStop): Promise<void> {
    await this.markets();
    try {
      await this.ex.cancelOrder(stop.exchangeOrderId, symbol, this.id === "binance" ? { trigger: true } : {});
    } catch (err) {
      if (err instanceof ccxt.OrderNotFound) return;
      throw err;
    }
  }

  clientOrderId(seed: string): string {
    const h = createHash("sha256").update(seed).digest("hex");
    return this.id === "hyperliquid" ? HL_CLOID_PREFIX + h.slice(0, 28) : BN_CLIENT_PREFIX + h.slice(0, 32);
  }

  async close(): Promise<void> {
    await this.ex.close?.();
  }
}

/** Venue symbol for a QuantBlocks instrument, or an explanation why not. */
export function venueSymbolFor(
  instrument: string,
  dataExchange: string | undefined,
  venue: VenueId,
): { ok: true; symbol: string } | { ok: false; error: string } {
  const base = instrument.split("-")[0];
  if (!/^[A-Z0-9]+$/.test(base)) return { ok: false, error: `Cannot read the base asset from ${instrument}.` };
  // Signals must come from the market being traded; prices and funding differ across venues.
  if (dataExchange !== venue) {
    return {
      ok: false,
      error: `${instrument} is priced from ${dataExchange ?? "an unknown exchange"} data but the account trades on ${venue}. Pick the ${venue} version of the market first.`,
    };
  }
  return { ok: true, symbol: venue === "hyperliquid" ? `${base}/USDC:USDC` : `${base}/USDT:USDT` };
}
