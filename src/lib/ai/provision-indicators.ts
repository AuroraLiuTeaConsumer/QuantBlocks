import { indicatorTimeInstructions } from "./indicator-time";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { prisma } from "../prisma";
import { indicatorRegistry } from "../indicators/registry";
import { customIndicatorSchema, type CustomIndicator } from "../indicators/custom-schema";
import { validateGeneratedIndicator } from "../python/validate-indicator";

export const indicatorInstructions = `Compare requested indicators with the built-in and shared catalogs first. Reuse a matching indicator, including aliases; tune its parameters for different periods. If a requested formula is clear and computable from closed OHLCV, return missingIndicators containing ONLY new definitions (max 3) and use custom:<id> in the draft. Each definition is {id,name,pane,outputs,params,code}; name is a short display name of 2-4 words (at most 32 characters, e.g. "Value Area False Break"), never containing parameter values, periods, thresholds or formula details, which belong in params; stable lowercase snake_case id independent of parameter values; pane overlay or separate; 1-8 lowercase output identifiers. Return None for conditional levels until they are defined. Python defines update(bar,state,params) returning (outputs_dict,next_state_dict); use bounded JSON state, None during warmup, numeric or string defaults, math/statistics/datetime only, no external I/O. ${indicatorTimeInstructions} Explain any assumptions. For an ambiguous proprietary formula or missing inputs ask for the formula/data; never invent a proxy. Do not claim a definition was saved yourself.`;

export const missingSchema = {
  type: "array",
  maxItems: 3,
  items: {
    type: "object",
    required: ["id", "name", "pane", "outputs", "params", "code"],
    properties: {
      id: { type: "string" },
      name: { type: "string", maxLength: 40, description: "Short display name, 2-4 words, no parameter values or formula details" },
      pane: { enum: ["overlay", "separate"] },
      outputs: { type: "array", items: { type: "string" } },
      params: { type: "object" },
      code: { type: "string" },
    },
  },
} as const;

const key = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s_-]/g, "");
export async function provisionIndicators(
  raw: unknown,
  catalog: CustomIndicator[],
  strategyId: unknown,
  repairTimestamp?: (def: CustomIndicator) => Promise<string>,
) {
  const specs = z
    .array(customIndicatorSchema)
    .max(3)
    .parse(raw ?? []);
  if (!specs.length) return [];
  if (typeof strategyId !== "string" || !strategyId)
    throw Error("A saved strategy is required to create shared indicators.");
  const builtin = new Set(indicatorRegistry.getAll().flatMap((d) => [key(d.id), key(d.name)]));
  const fresh: CustomIndicator[] = [];
  for (const def of specs) {
    if (builtin.has(key(def.id)) || builtin.has(key(def.name)))
      throw Error("Use the existing built-in indicator: " + def.name);
    const existing = catalog.find(
      (other) => key(other.id) === key(def.id) || key(other.name) === key(def.name),
    );
    if (existing) {
      if (!isDeepStrictEqual(existing, def))
        throw Error("Use the existing shared indicator instead of redefining " + def.name);
    } else fresh.push(def);
  }
  if (
    new Set(specs.map((d) => key(d.name))).size !== specs.length ||
    new Set(specs.map((d) => d.id)).size !== specs.length
  )
    throw Error("Duplicate indicator definitions");
  if (!fresh.length) return specs;
  for (const def of fresh) {
    try {
      await validateGeneratedIndicator(def);
    } catch (error) {
      // Repair only unpublished code that failed on an ISO candle timestamp.
      if (!repairTimestamp || !(error instanceof Error) ||
          !/could not convert string to float: '\d{4}-\d{2}-\d{2}T/.test(error.message)) throw error;
      def.code = customIndicatorSchema.shape.code.parse(await repairTimestamp(def));
      await validateGeneratedIndicator(def);
    }
  }
  return prisma.$transaction(async (tx) => {
    // Serialize only creation, after Python has finished. Competing builders
    // must never overwrite an existing strategy's shared definition.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(745920614)`;
    const existing = (await tx.customIndicator.findMany()).map((r) =>
      customIndicatorSchema.parse(r.definition),
    );
    const resolved: CustomIndicator[] = [];
    for (const d of fresh) {
      const other = existing.find((v) => key(v.id) === key(d.id) || key(v.name) === key(d.name));
      if (other) {
        if (!isDeepStrictEqual(other, d))
          throw Error(
            "Shared indicator already exists. Retry with the existing catalog: " + other.id,
          );
        resolved.push(other);
        continue;
      }
      await tx.customIndicator.create({ data: { id: d.id, definition: d } });
      resolved.push(d);
    }
    return [...specs.filter((d) => !fresh.includes(d)), ...resolved];
  });
}
