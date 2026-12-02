import { z } from "zod";
export const customIndicatorSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
    name: z.string().trim().min(1).max(100),
    code: z.string().min(1).max(50000),
    pane: z.enum(["overlay", "separate"]),
    outputs: z
      .array(z.string().regex(/^[a-z][a-z0-9_]{0,31}$/))
      .min(1)
      .max(8)
      .refine((v) => new Set(v).size === v.length, "Output names must be unique"),
    params: z.record(z.string(), z.union([z.number().finite(), z.string().max(100)])).default({}),
  })
  .strict();
export const customIndicatorsSchema = z
  .array(customIndicatorSchema)
  .max(12)
  .refine((v) => new Set(v.map((d) => d.id)).size === v.length, "Indicator IDs must be unique");
export type CustomIndicator = z.infer<typeof customIndicatorSchema>;
export const INDICATOR_TEMPLATE = `def update(bar, state, params):
    # Called once per closed bar. Return (outputs, next_state).
    period = int(params.get("period", 20))
    closes = (state.get("closes", []) + [bar["close"]])[-period:]
    value = sum(closes) / period if len(closes) == period else None
    return {"value": value}, {"closes": closes}
`;
export const PORTFOLIO_PYTHON_TEMPLATE = `def decide(history):
    # history maps each selected symbol to closed OHLCV bars (None = missing).
    # Return target equity weights, {} to exit, or None to keep holdings.
    # Custom indicators: indicator("my_indicator", history[symbol])[-1]["value"]
    scores = []
    for symbol, bars in history.items():
        if len(bars) < 31 or any(b is None for b in bars[-31:]):
            continue
        scores.append((bars[-1]["close"] / bars[-31]["close"] - 1, symbol))
    winners = sorted(scores, reverse=True)[:3]
    return {symbol: 1.0 / len(winners) for _, symbol in winners} if winners else {}
`;
