/**
 * Portable share codes for strategies.
 *
 * A code is "QB1." followed by base64url of zlib-compressed JSON: the
 * strategy definition (rules, market, timeframe, account rules, backtest
 * setup) plus the custom indicators it carries. zlib's checksum catches a
 * code cut short or mangled in copy/paste. No results, runs or sessions are
 * included; importing creates a new strategy that has never been backtested.
 *
 * Server only (node:zlib).
 */
import { deflateSync, inflateSync } from "node:zlib";
import { z } from "zod";

export const SHARE_CODE_VERSION = 1;
const PREFIX = "QB";
/** A code longer than this is not something people paste around. */
const MAX_CODE_CHARS = 2_000_000;
const MAX_JSON_BYTES = 8_000_000;

export const sharedStrategySchema = z.object({
  v: z.literal(SHARE_CODE_VERSION),
  name: z.string().trim().min(1).max(200),
  description: z.string().max(10_000).nullable().optional(),
  instrument: z.string().min(1).max(100),
  timeframe: z.string().min(1).max(10),
  language: z.enum(["graph", "python", "cross_market"]),
  nodes: z.array(z.unknown()).default([]),
  edges: z.array(z.unknown()).default([]),
  pythonCode: z.string().max(200_000).nullable().optional(),
  customIndicators: z.array(z.unknown()).default([]),
  accountRules: z.record(z.string(), z.unknown()).default({}),
  backtestSettings: z.record(z.string(), z.unknown()).default({}),
  crossMarketKind: z.string().nullable().optional(),
  params: z.unknown().optional(),
  universe: z.unknown().optional(),
}).strict();

export type SharedStrategy = z.infer<typeof sharedStrategySchema>;

export class ShareCodeError extends Error {}

type StrategyRow = {
  name: string; description: string | null; instrument: string; timeframe: string; language: string;
  nodes: unknown; edges: unknown; pythonCode: string | null; customIndicators: unknown; accountRules: unknown;
  backtestSettings: unknown; crossMarketKind: string | null; params: unknown; universe: unknown;
};

/** The shareable part of a saved strategy. */
export function sharedStrategy(s: StrategyRow): SharedStrategy {
  const cross = s.language === "cross_market";
  return sharedStrategySchema.parse({
    v: SHARE_CODE_VERSION,
    name: s.name,
    description: s.description,
    instrument: s.instrument,
    timeframe: s.timeframe,
    language: s.language,
    nodes: Array.isArray(s.nodes) ? s.nodes : [],
    edges: Array.isArray(s.edges) ? s.edges : [],
    pythonCode: s.language === "python" ? s.pythonCode : null,
    customIndicators: Array.isArray(s.customIndicators) ? s.customIndicators : [],
    accountRules: isRecord(s.accountRules) ? s.accountRules : {},
    backtestSettings: isRecord(s.backtestSettings) ? s.backtestSettings : {},
    ...(cross && { crossMarketKind: s.crossMarketKind, params: s.params, universe: s.universe }),
  });
}

export function encodeShareCode(s: SharedStrategy): string {
  const packed = deflateSync(Buffer.from(JSON.stringify(s), "utf8"), { level: 9 });
  return `${PREFIX}${SHARE_CODE_VERSION}.${packed.toString("base64url")}`;
}

/** Decode and validate a pasted code. Errors say what is wrong in plain words. */
export function decodeShareCode(raw: string): SharedStrategy {
  const code = raw.replace(/\s+/g, "");
  if (!code) throw new ShareCodeError("Paste a share code first.");
  if (code.length > MAX_CODE_CHARS) throw new ShareCodeError("This code is too long to be a strategy share code.");
  const m = /^QB(\d+)\.([A-Za-z0-9_-]+)$/.exec(code);
  if (!m) throw new ShareCodeError("This isn't a QuantBlocks share code. Codes start with \"QB1.\".");
  const version = Number(m[1]);
  if (version > SHARE_CODE_VERSION) throw new ShareCodeError(`This code was made by a newer version of QuantBlocks (format ${version}). Update to import it.`);
  if (version !== SHARE_CODE_VERSION) throw new ShareCodeError(`Unsupported share code format ${version}.`);
  let json: string;
  try {
    const bytes = inflateSync(Buffer.from(m[2], "base64url"), { maxOutputLength: MAX_JSON_BYTES });
    json = bytes.toString("utf8");
  } catch {
    throw new ShareCodeError("The code is incomplete or damaged. Copy the whole code and try again.");
  }
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    throw new ShareCodeError("The code is incomplete or damaged. Copy the whole code and try again.");
  }
  const parsed = sharedStrategySchema.safeParse(data);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new ShareCodeError(`The code doesn't describe a valid strategy (${issue.path.join(".") || "strategy"}: ${issue.message}).`);
  }
  return parsed.data;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
