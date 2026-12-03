/**
 * Live trading — venue abstraction.
 *
 * Everything that touches an exchange goes through `ExecutionVenue`. The
 * executor never talks to ccxt directly, which keeps it testable against
 * `SimVenue` and keeps exchange quirks in one place per exchange.
 */

export type VenueId = "hyperliquid" | "binance";
export type Network = "testnet" | "mainnet";
export const VENUES: readonly VenueId[] = ["hyperliquid", "binance"];
export const NETWORKS: readonly Network[] = ["testnet", "mainnet"];

export interface MarketSpec {
  symbol: string;
  /** Smallest quantity increment, in base units. */
  qtyStep: number;
  minQty: number;
  /** Minimum order value in quote currency (0 when the venue has none). */
  minNotional: number;
  maxLeverage: number | null;
}

export interface VenuePosition {
  /** Gross marked exposure in the account outside the requested symbol. */
  otherGrossNotional?: number;
  /** Signed base-asset quantity: positive long, negative short, 0 flat. */
  qty: number;
  entryPrice: number | null;
}

export interface VenueAccount {
  /** Account value including unrealized P&L, in the settlement currency. */
  equity: number;
  currency: string;
}

export type OrderStatus = "open" | "filled" | "partial" | "canceled" | "rejected";

export interface OrderReport {
  clientOrderId: string;
  exchangeOrderId: string | null;
  status: OrderStatus;
  filledQty: number;
  avgPrice: number | null;
  /** Remaining quantity resting on the book (0 for IOC orders once done). */
  remainingQty: number;
}

export interface IocOrderRequest {
  symbol: string;
  side: "buy" | "sell";
  qty: number;
  /** Worst acceptable price; the order never fills beyond it. */
  limitPrice: number;
  reduceOnly: boolean;
  clientOrderId: string;
}

export interface StopOrderRequest {
  symbol: string;
  side: "buy" | "sell";
  qty: number;
  triggerPrice: number;
  clientOrderId: string;
}

export interface RestingStop {
  clientOrderId: string | null;
  exchangeOrderId: string;
  side: "buy" | "sell";
  qty: number;
  triggerPrice: number;
}

/**
 * Thrown when the venue may or may not have acted (timeout, dropped
 * connection). The caller must look the order up by client id before doing
 * anything else; resending could double the position.
 */
export class VenueUncertainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VenueUncertainError";
  }
}

/** The venue definitively refused the request; nothing happened. */
export class VenueRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VenueRejectedError";
  }
}

export interface ExecutionVenue {
  readonly id: VenueId | "sim";
  readonly network: Network;
  /** Throws if the account is configured in a way the executor cannot trade safely. */
  preflight(symbol: string): Promise<void>;
  getMarket(symbol: string): Promise<MarketSpec>;
  getMarkPrice(symbol: string): Promise<number>;
  getPosition(symbol: string): Promise<VenuePosition>;
  getAccount(): Promise<VenueAccount>;
  setLeverage(symbol: string, leverage: number): Promise<void>;
  /** Immediate-or-cancel limit order. Throws VenueUncertainError / VenueRejectedError. */
  placeIoc(req: IocOrderRequest): Promise<OrderReport>;
  /** Look an order up by our client id. null = the venue has no such order. */
  getOrder(symbol: string, clientOrderId: string): Promise<OrderReport | null>;
  /** Reduce-only stop-market order resting on the exchange. */
  placeStop(req: StopOrderRequest): Promise<{ exchangeOrderId: string | null }>;
  /** Our resting stop orders for `symbol` (those whose client id has our prefix). */
  getStops(symbol: string): Promise<RestingStop[]>;
  cancelStop(symbol: string, stop: RestingStop): Promise<void>;
  /** Client order id in the venue's required format. Deterministic in `seed`. */
  clientOrderId(seed: string): string;
  close(): Promise<void>;
}

/** Credentials as stored (encrypted) per venue. */
export type VenueCredentials =
  | {
      venue: "hyperliquid";
      /** Main account address that holds the funds. */
      accountAddress: string;
      /** Private key of an API ("agent") wallet approved for that account. Cannot withdraw. */
      agentPrivateKey: string;
    }
  | {
      venue: "binance";
      apiKey: string;
      apiSecret: string;
    };
