/**
 * Persistence for the live executor. The executor only talks to this
 * interface, so tests run it against `MemoryLiveStore` with no database.
 */

import type { LiveOrder, LiveSession, Prisma, PrismaClient } from "@prisma/client";
import type { EngineState } from "@/lib/strategy/engine";

export type LiveSessionRow = LiveSession;
export type LiveOrderRow = LiveOrder;
export type NewOrder = Pick<
  LiveOrder,
  "sessionId" | "clientOrderId" | "kind" | "side" | "qty" | "reduceOnly" | "limitPrice" | "triggerPrice" | "refPrice" | "status"
>;
export type OrderUpdate = Partial<Pick<LiveOrder, "status" | "exchangeOrderId" | "filledQty" | "avgPrice" | "error" | "accounted">>;

export interface ShadowView {
  status: string;
  barCursor: Date | null;
  lastPrice: number;
  engineState: EngineState | null;
  accountRules: unknown;
  strategyDeleted: boolean;
}

export interface LiveStore {
  getSession(id: string): Promise<LiveSessionRow | null>;
  updateSession(id: string, data: Partial<LiveSessionRow>): Promise<void>;
  /** Clear an operator request only if it is still the one we read. */
  takeRequest(id: string, action: string): Promise<boolean>;
  listOrders(sessionId: string, filter?: { statuses?: string[]; kinds?: string[]; since?: Date; accounted?: boolean }): Promise<LiveOrderRow[]>;
  createOrder(order: NewOrder): Promise<LiveOrderRow>;
  updateOrder(id: string, data: OrderUpdate): Promise<void>;
  /** Mark an order's fill as applied and add `deltaQty` to expectedQty, atomically. */
  accountFill(sessionId: string, orderId: string, data: OrderUpdate, deltaQty: number): Promise<void>;
  addEvent(sessionId: string, level: "info" | "warn" | "error", kind: string, message: string, data?: unknown): Promise<void>;
  getShadow(shadowSessionId: string): Promise<ShadowView | null>;
}

export class PrismaLiveStore implements LiveStore {
  constructor(private db: PrismaClient) {}

  getSession(id: string) {
    return this.db.liveSession.findUnique({ where: { id } });
  }

  async updateSession(id: string, data: Partial<LiveSessionRow>) {
    const { id: _id, createdAt: _c, updatedAt: _u, ...rest } = data;
    await this.db.liveSession.update({ where: { id }, data: rest });
  }

  async takeRequest(id: string, action: string) {
    const r = await this.db.liveSession.updateMany({ where: { id, requestedAction: action }, data: { requestedAction: null } });
    return r.count === 1;
  }

  listOrders(sessionId: string, f: { statuses?: string[]; kinds?: string[]; since?: Date; accounted?: boolean } = {}) {
    return this.db.liveOrder.findMany({
      where: {
        sessionId,
        ...(f.statuses ? { status: { in: f.statuses } } : {}),
        ...(f.kinds ? { kind: { in: f.kinds } } : {}),
        ...(f.since ? { createdAt: { gte: f.since } } : {}),
        ...(f.accounted != null ? { accounted: f.accounted } : {}),
      },
      orderBy: { createdAt: "asc" },
    });
  }

  createOrder(order: NewOrder) {
    return this.db.liveOrder.create({ data: order });
  }

  async updateOrder(id: string, data: OrderUpdate) {
    await this.db.liveOrder.update({ where: { id }, data });
  }

  async accountFill(sessionId: string, orderId: string, data: OrderUpdate, deltaQty: number) {
    await this.db.$transaction(async (tx) => {
      // Guard on accounted=false so a fill is never counted twice.
      const r = await tx.liveOrder.updateMany({ where: { id: orderId, accounted: false }, data: { ...data, accounted: true } });
      if (r.count === 1 && deltaQty !== 0) {
        await tx.liveSession.update({ where: { id: sessionId }, data: { expectedQty: { increment: deltaQty } } });
      }
    });
  }

  async addEvent(sessionId: string, level: "info" | "warn" | "error", kind: string, message: string, data?: unknown) {
    await this.db.liveEvent.create({
      data: { sessionId, level, kind, message, ...(data !== undefined ? { data: data as Prisma.InputJsonValue } : {}) },
    });
  }

  async getShadow(id: string): Promise<ShadowView | null> {
    const s = await this.db.paperSession.findUnique({ where: { id }, include: { strategy: true } });
    if (!s) return null;
    return {
      status: s.status,
      barCursor: s.barCursor,
      lastPrice: s.lastPrice,
      engineState: (s.engineState as unknown as EngineState | null) ?? null,
      accountRules: s.strategy.accountRules,
      strategyDeleted: s.strategy.deletedAt != null,
    };
  }
}

/** In-memory store for tests. */
export class MemoryLiveStore implements LiveStore {
  sessions = new Map<string, LiveSessionRow>();
  orders: LiveOrderRow[] = [];
  events: Array<{ sessionId: string; level: string; kind: string; message: string; data?: unknown }> = [];
  shadows = new Map<string, ShadowView>();
  private seq = 0;
  clock: () => Date = () => new Date();

  async getSession(id: string) {
    const s = this.sessions.get(id);
    return s ? { ...s } : null;
  }
  async updateSession(id: string, data: Partial<LiveSessionRow>) {
    const s = this.sessions.get(id);
    if (s) this.sessions.set(id, { ...s, ...data, updatedAt: this.clock() });
  }
  async takeRequest(id: string, action: string) {
    const s = this.sessions.get(id);
    if (!s || s.requestedAction !== action) return false;
    s.requestedAction = null;
    return true;
  }
  async listOrders(sessionId: string, f: { statuses?: string[]; kinds?: string[]; since?: Date; accounted?: boolean } = {}) {
    return this.orders
      .filter(
        (o) =>
          o.sessionId === sessionId &&
          (!f.statuses || f.statuses.includes(o.status)) &&
          (!f.kinds || f.kinds.includes(o.kind)) &&
          (!f.since || o.createdAt >= f.since) &&
          (f.accounted == null || o.accounted === f.accounted),
      )
      .map((o) => ({ ...o }));
  }
  async createOrder(order: NewOrder) {
    const now = this.clock();
    const row: LiveOrderRow = {
      ...order,
      id: `o${++this.seq}`,
      exchangeOrderId: null,
      filledQty: 0,
      avgPrice: null,
      accounted: false,
      error: null,
      createdAt: now,
      updatedAt: now,
    };
    this.orders.push(row);
    return { ...row };
  }
  async updateOrder(id: string, data: OrderUpdate) {
    const o = this.orders.find((x) => x.id === id);
    if (o) Object.assign(o, data, { updatedAt: this.clock() });
  }
  async accountFill(sessionId: string, orderId: string, data: OrderUpdate, deltaQty: number) {
    const o = this.orders.find((x) => x.id === orderId);
    if (!o || o.accounted) return;
    Object.assign(o, data, { accounted: true });
    const s = this.sessions.get(sessionId);
    if (s) s.expectedQty = Number((s.expectedQty + deltaQty).toFixed(12));
  }
  async addEvent(sessionId: string, level: "info" | "warn" | "error", kind: string, message: string, data?: unknown) {
    this.events.push({ sessionId, level, kind, message, data });
  }
  async getShadow(id: string) {
    return this.shadows.get(id) ?? null;
  }
}
