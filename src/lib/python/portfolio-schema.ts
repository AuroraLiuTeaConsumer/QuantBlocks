import { z } from "zod";
import { customIndicatorsSchema } from "../indicators/custom-schema";
export const pythonPortfolioSchema = z.object({
  code: z.string().min(1).max(50000),
  warmupBars: z.number().int().min(0).max(2000).default(60),
  rebalanceEvery: z.number().int().min(1).max(365).default(7),
  minUniverseSize: z.number().int().min(2).max(2000).default(2),
  maxGrossLeverage: z.number().positive().max(5).default(1),
  maxWeightPerAsset: z.number().positive().max(1).default(1),
  indicators: customIndicatorsSchema.default([]),
});
