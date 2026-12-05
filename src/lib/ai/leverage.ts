import { MAX_LEVERAGE } from "../strategy/margin";

// Leverage comes only from what the user wrote in the current turn: a model
// suggestion, an example, a conditional or a negation never raises buying
// power. Within that, any natural phrasing works ("use 5x", "lower leverage
// to 2", "set leverage 10", "杠杆改成3倍", "can you use 5x leverage?").

/** Hypotheticals, examples and negations: not an instruction. */
const indirect = /(?:如果|假设|例如|比如|不要|不想|别用|是否|会不会|好不好|应该)|\b(?:if|example|e\.g|suppose|whether|don't|do not|not|never|should i|would it|what if|how about)\b/i;
/** A question that is still a request: "can you use 5x?", "能不能用5倍杠杆？". */
const politeRequest = /^(?:(?:can|could|would|will) you|please|pls|能不能|能否|可以|可不可以|请|帮我)/i;

function stripExecutionRule(text: string) {
  // An explicit instruction can include the rule for exceeding the cap.
  return text.replace(/如果(?:所需杠杆)?超过上限(?:就|则)?跳过(?:这单|该单|订单)?|skip (?:the )?order if (?:the )?cap is exceeded/giu, "");
}

function clauses(text: string): string[] {
  return text.normalize("NFKC").split(/[。!！；;\n]|(?<!\d)\.(?!\d)|[，,](?=\s*(?:and|but|then|而|但|然后|并)?\s)/u).map((c) => c.trim()).filter(Boolean);
}

/** Whether a clause is an instruction (not a hypothetical, example, negation or open question). */
function isInstruction(clause: string): boolean {
  const c = stripExecutionRule(clause).trim();
  if (indirect.test(c)) return false;
  if (/[?？]/.test(c) && !politeRequest.test(c)) return false;
  return true;
}

const NUM = String.raw`(\d+(?:\.\d+)?)`;
/** A number tied to the word leverage: "leverage to 2", "5x leverage", "杠杆3倍", "3倍杠杆". */
const STRONG = [
  new RegExp(String.raw`\bleverage\b[^\d]{0,30}?${NUM}\s*(?:x|×|times)?`, "giu"),
  new RegExp(String.raw`${NUM}\s*(?:x|×|times)?\s*(?:of\s+)?leverage\b`, "giu"),
  new RegExp(String.raw`杠杆[^\d。]{0,12}?${NUM}\s*(?:倍|x|×)?`, "giu"),
  new RegExp(String.raw`${NUM}\s*(?:倍|x|×)\s*(?:的)?杠杆`, "giu"),
];
/** In a leverage clause, the value it should become: "to 2", "到2倍", "改成3". */
const TARGET = new RegExp(String.raw`(?:\bto\b|到|为|成)\s*${NUM}\s*(?:x|×|倍|times)?`, "giu");
/** A bare multiplier, "use 5x" / "5倍": leverage only if the AI read it as leverage too. */
const WEAK = new RegExp(String.raw`(?<![\w.])${NUM}\s*(?:x|×|倍)(?![\w])`, "giu");

function numbers(clause: string, patterns: RegExp[]): number[] {
  const out: number[] = [];
  for (const re of patterns) for (const m of clause.matchAll(re)) out.push(Number(m[1]));
  return out;
}

/** Whether the message asks about leverage at all, as an instruction ("lower the leverage"). */
export function mentionsLeverage(text: string): boolean {
  return clauses(text).some((c) => isInstruction(c) && /\bleverage\b|杠杆/iu.test(c));
}

export function requestedLeverageMode(text: string): "auto" | "fixed" | undefined {
  const parts = clauses(text).filter(isInstruction);
  if (parts.some((c) => /(?:启用|开启|使用|改用|切换到|用)?(?:逐单)?自动(?:配|配置|选择|调整)?杠杆|\b(?:auto(?:matic)?|per-order auto) leverage\b|\bauto[- ]?leverage\b/iu.test(c))) return "auto";
  if (parts.some((c) => /固定杠杆|\bfixed leverage\b/iu.test(c))) return "fixed";
}

/**
 * The leverage the user asked for in this message, or undefined if they
 * didn't ask. `proposed` is the AI's reading of the same message: a bare
 * multiplier ("use 5x") counts only when it matches, so "volume 2x average"
 * never changes leverage. Throws with a short reason for values the account
 * can't use.
 */
export function requestedLeverage(text: string, proposed?: number | null): number | undefined {
  const found = new Set<number>();
  const bare = new Set<number>();
  for (const clause of clauses(text)) {
    if (!isInstruction(clause)) continue;
    // "from 5x to 2" / "从5倍降到2倍": the target is the number after "to".
    const mentions = /\bleverage\b|杠杆/iu.test(clause);
    const target = mentions ? numbers(clause, [TARGET]) : [];
    const strong = target.length ? target : numbers(clause, STRONG);
    strong.forEach((n) => found.add(n));
    if (!strong.length) numbers(clause, [WEAK]).forEach((n) => bare.add(n));
  }
  if (!found.size && proposed != null && bare.has(proposed)) found.add(proposed);
  if (!found.size) return undefined;
  if (found.size !== 1) throw Error("Specify one leverage multiplier.");
  const value = [...found][0];
  if (!Number.isInteger(value)) throw Error(`Leverage must be a whole number from 1 to ${MAX_LEVERAGE}.`);
  if (value < 1 || value > MAX_LEVERAGE) throw Error(`Leverage must be between 1 and ${MAX_LEVERAGE}x.`);
  return value;
}
