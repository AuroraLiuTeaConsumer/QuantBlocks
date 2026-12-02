import { z } from "zod";
import type { CrossMarketStrategy } from "../../backtest/cross-market";
import type { Panel } from "../../backtest/panel";

const factorSchema = z
  .object({
    metric: z.enum(["momentum", "volatility", "price_to_sma", "dollar_volume"]),
    window: z.number().int().min(2).max(730),
  })
  .strict();
export const customPortfolioSchema = z
  .object({
    rebalanceEvery: z.number().int().min(1).max(365),
    minUniverseSize: z.number().int().min(2).max(2000),
    maxGrossLeverage: z.number().positive().max(5),
    maxWeightPerAsset: z.number().positive().max(1),
    ranking: factorSchema.extend({ order: z.enum(["highest", "lowest"]) }).strict(),
    filters: z
      .array(
        factorSchema
          .extend({ comparator: z.enum([">", "<", ">=", "<="]), threshold: z.number().finite() })
          .strict(),
      )
      .max(8),
    longCount: z.number().int().min(0).max(500),
    shortCount: z.number().int().min(0).max(500),
    sizing: z.enum(["equal", "inverse_volatility"]),
    volatilityWindow: z.number().int().min(2).max(730),
  })
  .strict()
  .refine((p) => p.longCount + p.shortCount > 0, "Select at least one long or short market");
export type CustomPortfolio = z.infer<typeof customPortfolioSchema>;
export const DEFAULT_CUSTOM_PORTFOLIO: CustomPortfolio = {
  rebalanceEvery: 7,
  minUniverseSize: 2,
  maxGrossLeverage: 1,
  maxWeightPerAsset: 0.5,
  ranking: { metric: "momentum", window: 30, order: "highest" },
  filters: [],
  longCount: 2,
  shortCount: 0,
  sizing: "equal",
  volatilityWindow: 30,
};
export function customWarmup(p: CustomPortfolio) {
  return (
    Math.max(
      p.ranking.window,
      ...p.filters.map((f) => f.window),
      p.sizing === "inverse_volatility" ? p.volatilityWindow : 0,
    ) + 1
  );
}
export function factorValue(
  panel: Panel,
  symbol: string,
  index: number,
  factor: z.infer<typeof factorSchema>,
): number | null {
  const bars = panel.series[symbol]?.bars.slice(index - factor.window, index + 1);
  if (
    index < factor.window ||
    !bars ||
    bars.length !== factor.window + 1 ||
    bars.some((b) => !b || b.close <= 0)
  )
    return null;
  const closes = bars.map((b) => b!.close);
  const current = closes.at(-1)!;
  if (factor.metric === "momentum") return current / closes[0] - 1;
  if (factor.metric === "price_to_sma")
    return current / (closes.slice(1).reduce((a, b) => a + b, 0) / factor.window) - 1;
  if (factor.metric === "dollar_volume")
    return bars.slice(1).reduce((a, b) => a + b!.close * b!.volume, 0) / factor.window;
  const returns = closes.slice(1).map((v, i) => Math.log(v / closes[i]));
  const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
  return Math.sqrt(returns.reduce((a, b) => a + (b - mean) ** 2, 0) / returns.length);
}
export function createCustomPortfolio(panel: Panel, raw: unknown): CrossMarketStrategy {
  const p = customPortfolioSchema.parse(raw);
  let last: number | null = null;
  return {
    name: "custom-portfolio",
    warmupBars: customWarmup(p),
    snapshot: () => last,
    restore: (value) => {
      last = typeof value === "number" ? value : null;
    },
    decide(ctx) {
      if (last !== null && ctx.index - last < p.rebalanceEvery) return null;
      last = ctx.index;
      const ranked = ctx.tradable
        .flatMap((symbol) => {
          for (const f of p.filters) {
            const v = factorValue(panel, symbol, ctx.index, f);
            if (
              v === null ||
              !(f.comparator === ">"
                ? v > f.threshold
                : f.comparator === "<"
                  ? v < f.threshold
                  : f.comparator === ">="
                    ? v >= f.threshold
                    : v <= f.threshold)
            )
              return [];
          }
          const score = factorValue(panel, symbol, ctx.index, p.ranking);
          const vol =
            p.sizing === "inverse_volatility"
              ? factorValue(panel, symbol, ctx.index, {
                  metric: "volatility",
                  window: p.volatilityWindow,
                })
              : 1;
          return score === null || vol === null || vol <= 0
            ? []
            : [{ symbol, score, size: 1 / vol }];
        })
        .sort(
          (a, b) =>
            (p.ranking.order === "highest" ? b.score - a.score : a.score - b.score) ||
            a.symbol.localeCompare(b.symbol),
        );
      const weights: Record<string, number> = {};
      // Require the requested baskets in full; never overlap long and short legs.
      if (ranked.length >= Math.max(p.minUniverseSize, p.longCount + p.shortCount)) {
        const legs = [
          ranked.slice(0, p.longCount),
          p.shortCount ? ranked.slice(-p.shortCount) : [],
        ];
        const active = legs.filter((l) => l.length).length;
        legs.forEach((leg, i) => {
          const total = leg.reduce((a, b) => a + b.size, 0);
          for (const row of leg)
            weights[row.symbol] =
              (i === 0 ? 1 : -1) *
              Math.min(p.maxWeightPerAsset, ((p.maxGrossLeverage / active) * row.size) / total);
        });
      }
      return {
        weights,
        diagnostics: {
          universeSize: ranked.length,
          reason: Object.keys(weights).length
            ? "Custom ranking rebalance"
            : "Insufficient eligible markets; holding cash",
        },
      };
    },
  };
}
