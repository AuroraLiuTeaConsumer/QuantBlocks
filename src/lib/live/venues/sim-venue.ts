/**
 * In-memory exchange for tests. Fills IOC orders at the mark price when the
 * limit allows, and can be told to misbehave (time out, reject, partially
 * fill) to exercise the executor's failure handling.
 */

import {
  VenueRejectedError,
  VenueUncertainError,
  type ExecutionVenue,
  type IocOrderRequest,
  type MarketSpec,
  type OrderReport,
  type RestingStop,
  type StopOrderRequest,
  type VenuePosition,
} from "../types";

export class SimVenue implements ExecutionVenue {
  readonly id = "sim" as const;
  readonly network = "testnet" as const;
  mark = 100;
  equity = 10_000;
  position: VenuePosition = { qty: 0, entryPrice: null };
  spec: MarketSpec = { symbol: "BTC", qtyStep: 0.001, minQty: 0.001, minNotional: 10, maxLeverage: 50 };
  orders = new Map<string, OrderReport>();
  stops: RestingStop[] = [];
  placed: IocOrderRequest[] = [];
  /** Next placeIoc: "timeout-filled" acts then throws; "timeout-lost" throws without acting. */
  nextFault: null | "timeout-filled" | "timeout-lost" | "reject" | { partial: number } = null;
  private seq = 0;

  async preflight(): Promise<void> {}
  async getMarket(): Promise<MarketSpec> { return this.spec; }
  async getMarkPrice(): Promise<number> { return this.mark; }
  async getPosition(): Promise<VenuePosition> { return { ...this.position }; }
  async getAccount() { return { equity: this.equity, currency: "USDC" }; }
  async setLeverage(): Promise<void> {}

  async placeIoc(req: IocOrderRequest): Promise<OrderReport> {
    const fault = this.nextFault;
    this.nextFault = null;
    if (fault === "reject") throw new VenueRejectedError("Insufficient margin");
    if (fault === "timeout-lost") throw new VenueUncertainError("Request timed out");
    this.placed.push(req);
    const crosses = req.side === "buy" ? req.limitPrice >= this.mark : req.limitPrice <= this.mark;
    let fill = crosses ? req.qty : 0;
    if (fault && typeof fault === "object") fill = Math.min(fill, fault.partial);
    if (req.reduceOnly) fill = Math.min(fill, Math.abs(this.position.qty));
    if (fill > 0) this.applyFill(req.side === "buy" ? fill : -fill, this.mark);
    const report: OrderReport = {
      clientOrderId: req.clientOrderId,
      exchangeOrderId: String(++this.seq),
      status: fill === 0 ? "canceled" : fill < req.qty ? "partial" : "filled",
      filledQty: fill,
      avgPrice: fill > 0 ? this.mark : null,
      remainingQty: 0,
    };
    this.orders.set(req.clientOrderId, report);
    if (fault === "timeout-filled") throw new VenueUncertainError("Request timed out");
    return report;
  }

  applyFill(signedQty: number, price: number): void {
    const prev = this.position.qty;
    const next = Number((prev + signedQty).toFixed(9));
    const entry =
      next === 0 ? null : Math.sign(prev) === Math.sign(next) && Math.abs(next) > Math.abs(prev)
        ? ((this.position.entryPrice ?? price) * Math.abs(prev) + price * Math.abs(signedQty)) / Math.abs(next)
        : Math.sign(prev) !== Math.sign(next) ? price : this.position.entryPrice;
    this.position = { qty: next, entryPrice: entry };
  }

  async getOrder(_symbol: string, clientOrderId: string): Promise<OrderReport | null> {
    return this.orders.get(clientOrderId) ?? null;
  }

  async placeStop(req: StopOrderRequest): Promise<{ exchangeOrderId: string | null }> {
    const id = String(++this.seq);
    this.stops.push({ clientOrderId: req.clientOrderId, exchangeOrderId: id, side: req.side, qty: req.qty, triggerPrice: req.triggerPrice });
    return { exchangeOrderId: id };
  }
  async getStops(): Promise<RestingStop[]> { return this.stops.map((s) => ({ ...s })); }
  async cancelStop(_symbol: string, stop: RestingStop): Promise<void> {
    this.stops = this.stops.filter((s) => s.exchangeOrderId !== stop.exchangeOrderId);
  }
  clientOrderId(seed: string): string { return `qb-${seed}`; }
  async close(): Promise<void> {}
}
