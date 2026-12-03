import { MAX_LEVERAGE, marginSnapshot } from "./margin";
import { z } from "zod";

export const accountFields = [
  "equity",
  "balance",
  "initialEquity",
  "peakEquity",
  "drawdownPct",
  "realizedPnl",
  "unrealizedPnl",
  "grossExposure",
] as const;
export const accountPredicate = z
  .object({
    field: z.enum(accountFields),
    op: z.enum(["<", "<=", ">", ">="]),
    value: z.number().finite(),
  })
  .strict();
export type AccountPredicate = z.infer<typeof accountPredicate>;
export function matchesAccount(c: AccountPredicate, s: AccountSnapshot) {
  const n = s[c.field];
  return c.op === "<"
    ? n < c.value
    : c.op === "<="
      ? n <= c.value
      : c.op === ">"
        ? n > c.value
        : n >= c.value;
}
const percent = z.number().positive().max(100);
export const accountRulesSchema = z
  .object({
    leverageMode: z.enum(["fixed", "auto"]).optional(),
    leverage: z.number().int().min(1).max(MAX_LEVERAGE).optional(),
    entryRiskPct: percent.optional(),
    maxDrawdownPct: percent.optional(),
    conditions: z
      .array(
        accountPredicate.extend({ effect: z.enum(["flatten", "halt", "allowEntry"]) }).strict(),
      )
      .max(16)
      .optional(),
  })
  .strict();
export type AccountRules = z.infer<typeof accountRulesSchema>;
export type AccountSnapshot = Record<(typeof accountFields)[number], number> & Partial<ReturnType<typeof marginSnapshot>>;
export function accountSnapshot(
  initialEquity: number,
  equity: number,
  unrealizedPnl: number,
  grossExposure: number,
  priorPeak?: number,
  leverage = 1,
): AccountSnapshot {
  const balance = equity - unrealizedPnl,
    peakEquity = Math.max(priorPeak ?? initialEquity, equity);
  return {
    equity,
    ...marginSnapshot(equity, grossExposure, leverage),
    balance,
    initialEquity,
    peakEquity,
    drawdownPct: peakEquity > 0 ? ((peakEquity - equity) * 100) / peakEquity : 0,
    realizedPnl: balance - initialEquity,
    unrealizedPnl,
    grossExposure,
  };
}
export function accountDecision(rules: AccountRules, s: AccountSnapshot) {
  if (rules.maxDrawdownPct != null && s.drawdownPct >= rules.maxDrawdownPct) return "halt";
  let flatten = false,
    blockEntry = false;
  for (const c of rules.conditions ?? []) {
    const matches = matchesAccount(c, s);
    if (c.effect === "allowEntry") {
      blockEntry ||= !matches;
      continue;
    }
    if (matches) {
      if (c.effect === "halt") return "halt";
      flatten = true;
    }
  }
  return flatten ? "flatten" : blockEntry ? "blockEntry" : null;
}
// Signed quantity converts a fixed currency loss budget into a protective price.
// Realized price P&L keeps the episode budget consistent across partial exits.
export function equityStopPrice(entry: number, signedQty: number, budget: number, realized = 0) {
  return entry - (budget + realized) / signedQty;
}
