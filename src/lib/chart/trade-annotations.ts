/**
 * What the market chart draws for a trade: labelled entry and exit markers,
 * and its stop-loss / take-profit levels as segments spanning the time the
 * levels were in force. Pure data; MultiPaneChart turns it into series.
 */
import { isTradeDetails, type TradeExitKind } from "@/lib/backtest/trade-details";
import { fmtPrice, fmtUsd } from "@/lib/format";

export type AnnotatedTrade = {
  /** "long"; anything else draws as a short. */
  side: string;
  entryTime: string;
  exitTime: string | null;
  entryPrice: number;
  exitPrice: number | null;
  pnl?: number;
  details?: unknown;
  fills?: Array<{ time: string; pnl: number; price?: number; kind?: TradeExitKind }> | null;
};

export type LevelKind = "sl" | "tp" | "entry";
export type TradeLevel = {
  kind: LevelKind;
  /** "SL", "SL (moved)", "TP", "TP1", "TP2", "Entry". */
  label: string;
  price: number;
  /** ISO times; `to` null = still open (runs to the last candle). */
  from: string;
  to: string | null;
};

export type TradeMark = {
  time: string;
  role: "entry" | "exit";
  /** Short label for every trade, e.g. "Long", "TP1", "SL". */
  short: string;
  /** Full label for the selected trade, e.g. "TP1 @ 44,120 · +$12.30". */
  full: string;
  color: string;
};

const GREEN = "#199670";
const RED = "#d75c75";
const GREY = "#697270";

const KIND_SHORT: Record<TradeExitKind, string> = {
  signal: "Exit",
  stopLoss: "SL",
  takeProfit: "TP",
  equityStop: "Loss cap",
  liquidation: "Liq.",
  endOfRun: "End",
  accountFlatten: "Flat",
  accountHalt: "Halt",
};

const valid = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;

/** Stop and target levels of a trade, each over the time it was in force. */
export function tradeLevels(t: AnnotatedTrade): TradeLevel[] {
  const d = isTradeDetails(t.details) ? t.details : null;
  const end = t.exitTime;
  const out: TradeLevel[] = [{ kind: "entry", label: "Entry", price: t.entryPrice, from: t.entryTime, to: end }];
  if (!d) return out;
  const fills = d.fills ?? [];
  if (d.staged) {
    // First target fills part of the position; the stop may then move (e.g. to breakeven).
    const firstHit = fills.find((f) => f.kind === "takeProfit")?.time ?? null;
    const stopUntil = firstHit && end ? firstHit : end;
    if (valid(d.staged.stop)) out.push({ kind: "sl", label: "SL", price: d.staged.stop, from: t.entryTime, to: stopUntil });
    if (firstHit && valid(d.exitSlPrice) && Math.abs(d.exitSlPrice - d.staged.stop) > 1e-9)
      out.push({ kind: "sl", label: "SL (moved)", price: d.exitSlPrice, from: firstHit, to: end });
    if (valid(d.staged.first)) out.push({ kind: "tp", label: "TP1", price: d.staged.first, from: t.entryTime, to: firstHit ?? end });
    if (valid(d.staged.final)) out.push({ kind: "tp", label: "TP2", price: d.staged.final, from: t.entryTime, to: end });
    return out;
  }
  if (valid(d.slPrice)) out.push({ kind: "sl", label: "SL", price: d.slPrice, from: t.entryTime, to: end });
  if (valid(d.tpPrice)) out.push({ kind: "tp", label: "TP", price: d.tpPrice, from: t.entryTime, to: end });
  return out;
}

/** Entry and exit marks of a trade (one exit mark per fill of a staged exit). */
export function tradeMarks(t: AnnotatedTrade, tr: (s: string) => string = (s) => s): TradeMark[] {
  const d = isTradeDetails(t.details) ? t.details : null;
  const long = t.side === "long";
  const side = tr(long ? "Long" : "Short");
  const marks: TradeMark[] = [{
    time: t.entryTime, role: "entry", short: side, full: `${side} @ ${fmtPrice(t.entryPrice)}`, color: long ? GREEN : RED,
  }];
  const staged = d?.fills?.length ? d.fills : t.fills ?? [];
  const pnlText = (pnl: number | undefined) => (pnl == null || !Number.isFinite(pnl) ? "" : ` · ${fmtUsd(pnl, 2, true)}`);
  const colorOf = (pnl: number | undefined) => (pnl == null ? GREY : pnl >= 0 ? GREEN : RED);
  if (staged.length) {
    let tp = 0;
    const tps = staged.filter((f) => f.kind === "takeProfit").length;
    for (const f of staged) {
      let short = tr(f.kind ? KIND_SHORT[f.kind] : "Exit");
      if (f.kind === "takeProfit" && tps > 1) short = `TP${++tp}`;
      const price = f.price ?? null;
      marks.push({ time: f.time, role: "exit", short, full: `${short}${price != null ? ` @ ${fmtPrice(price)}` : ""}${pnlText(f.pnl)}`, color: colorOf(f.pnl) });
    }
    return marks;
  }
  if (t.exitTime) {
    const short = tr(d ? KIND_SHORT[d.exit.kind] : "Exit");
    marks.push({
      time: t.exitTime, role: "exit", short,
      full: `${short}${t.exitPrice != null ? ` @ ${fmtPrice(t.exitPrice)}` : ""}${pnlText(t.pnl)}`,
      color: colorOf(t.pnl),
    });
  }
  return marks;
}

/** Whether a located point (entry or an exit/fill) belongs to this trade. */
export function tradeAt(trades: AnnotatedTrade[], time: string, label: string): AnnotatedTrade | undefined {
  const ms = Date.parse(time);
  if (!Number.isFinite(ms)) return undefined;
  const same = (iso: string | null | undefined) => iso != null && Date.parse(iso) === ms;
  if (label === "Entry") return trades.find((t) => same(t.entryTime));
  if (label === "Exit") {
    return trades.find((t) => {
      const d = isTradeDetails(t.details) ? t.details : null;
      const fills = d?.fills?.length ? d.fills : t.fills ?? [];
      return same(t.exitTime) || fills.some((f) => same(f.time));
    });
  }
  return undefined;
}
