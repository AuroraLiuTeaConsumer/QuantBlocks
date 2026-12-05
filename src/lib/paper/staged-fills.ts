/**
 * One paper trade per position, also when a staged exit closes it in several
 * fills (first target, then the rest).
 *
 * The engine reports each fill as its own CLOSED event, and the fills of one
 * position can land in different polls. The open PaperTrade row collects the
 * closed legs in `fills` (its pnl stays 0 while open, as every reader of open
 * rows expects); the last fill closes the row with the total quantity, the
 * quantity-weighted average exit price and the summed P&L.
 */

import type { Prisma } from "@prisma/client";
import { exitKindOf, type TradeFill } from "@/lib/backtest/trade-details";
import type { TradeEvent } from "@/lib/strategy/engine/types";

type Closed = Extract<TradeEvent, { kind: "CLOSED" }>;

/** A close event as a fill, plus whether the position is now fully closed. */
export type CloseLeg = { fill: TradeFill; final: boolean };

export function closeLeg(evt: Closed): CloseLeg {
  return {
    fill: {
      time: new Date(evt.timeSec * 1000).toISOString(),
      price: evt.exitPrice,
      qty: evt.qty,
      pnl: evt.pnl,
      kind: exitKindOf(evt),
    },
    final: !evt.remainingQty,
  };
}

export type PaperTradeClose = {
  qty: number;
  exitTime: Date;
  exitPrice: number;
  pnl: number;
  fills: TradeFill[] | null;
};

/** Close a position whose earlier legs are `prior` with its last fill. */
export function finishTrade(prior: TradeFill[], last: TradeFill): PaperTradeClose {
  const exitTime = new Date(last.time);
  if (prior.length === 0) return { qty: last.qty, exitTime, exitPrice: last.price, pnl: last.pnl, fills: null };
  const fills = [...prior, last];
  const qty = fills.reduce((sum, f) => sum + f.qty, 0);
  return {
    qty,
    exitTime,
    exitPrice: fills.reduce((sum, f) => sum + f.price * f.qty, 0) / qty,
    pnl: Math.round(fills.reduce((sum, f) => sum + f.pnl, 0) * 10_000) / 10_000,
    fills,
  };
}

export function readFills(raw: unknown): TradeFill[] {
  return Array.isArray(raw) ? (raw as TradeFill[]) : [];
}

/**
 * Apply close legs to the session's open PaperTrade row (one opened in an
 * earlier poll). Returns false when there is no open row.
 */
export async function applyLegsToOpenTrade(
  tx: Prisma.TransactionClient,
  sessionId: string,
  legs: CloseLeg[],
): Promise<boolean> {
  if (legs.length === 0) return true;
  const open = await tx.paperTrade.findFirst({
    where: { sessionId, exitTime: null },
    orderBy: { entryTime: "desc" },
    select: { id: true, fills: true },
  });
  if (!open) return false;
  let prior = readFills(open.fills);
  for (const leg of legs) {
    if (!leg.final) {
      prior = [...prior, leg.fill];
      continue;
    }
    const { fills, ...close } = finishTrade(prior, leg.fill);
    await tx.paperTrade.update({
      where: { id: open.id },
      data: { ...close, fills: fills ? (fills as unknown as Prisma.InputJsonValue) : undefined },
    });
    return true;
  }
  await tx.paperTrade.update({ where: { id: open.id }, data: { fills: prior as unknown as Prisma.InputJsonValue } });
  return true;
}
