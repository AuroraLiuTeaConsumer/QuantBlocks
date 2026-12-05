/**
 * Indicator names as people read them. Stored names stay as they are (the
 * backtest records keep every parameter); these helpers only decide what is
 * shown: a short name, with the parameters kept apart so the UI can show
 * them quietly (muted values, a tooltip) instead of inside the name.
 */

/** Trailing detail clauses an AI-written name tends to carry. */
const DETAIL_CLAUSE = /\s+(?:with|using|based on|via|including|incl\.)\s+.+$|\s+[-–—|:]\s+.+$/i;
/** "20-bar", "14-period", "3-day", "70%" — parameter values written into a name. */
const INLINE_VALUE = /(?:^|\s)\d+(?:\.\d+)?(?:-|\s)?(?:bars?|periods?|candles?|days?|weeks?|%)(?=\s|$)/gi;

/**
 * A short display name: no bracketed parameter lists, no "with …" detail
 * clauses, no values written into the words. "Weekly Value Area False Break
 * (bin_size 10, wait_bars 8)" → "Weekly Value Area False Break".
 */
export function conciseName(raw: string): string {
  const original = raw.trim().replace(/\s+/g, " ");
  let s = original;
  for (let i = 0; i < 3; i++) {
    const next = s.replace(/\s*[([{][^()[\]{}]*[)\]}]\s*$/, "");
    if (next === s || !next) break;
    s = next;
  }
  const cut = s.replace(DETAIL_CLAUSE, "");
  if (cut.length >= 2) s = cut;
  const bare = s.replace(INLINE_VALUE, " ").replace(/\s+/g, " ").trim();
  if (bare.length >= 2) s = bare;
  return s || original;
}

export type IndicatorLabel = {
  /** Short name, e.g. "SMA" or "Value Area False Break". */
  name: string;
  /** Parameters in order, as written ("period", "20"). */
  params: Array<[string, string]>;
};

/**
 * Split "SMA (period 20, field close)" — the shape legends and the
 * indicators API use — into a short name and its parameters.
 */
export function parseIndicatorLabel(text: string): IndicatorLabel {
  const parts = /^(.*?)\s*\(([^()]*)\)$/.exec(text.trim());
  if (!parts || !parts[1]) return { name: conciseName(text), params: [] };
  const params = parts[2].split(/,\s*/).filter(Boolean).map((p): [string, string] => {
    const m = /^([^:\s]+)(?::\s*|\s+)(.+)$/.exec(p.trim());
    return m ? [m[1], m[2]] : ["", p.trim()];
  });
  return { name: conciseName(parts[1]), params };
}

/** Values only, the way chart legends show them: "20 close". */
export function paramValues(params: IndicatorLabel["params"]): string {
  return params.map(([, v]) => v).join(" ");
}

/** "bin_size 10 · wait_bars 8", for tooltips. */
export function paramList(params: IndicatorLabel["params"], tr: (s: string) => string = (s) => s): string {
  return params.map(([k, v]) => (k ? `${tr(k)} ${tr(v)}` : tr(v))).join(" · ");
}

export type RulePart =
  | { kind: "text"; text: string }
  | { kind: "indicator"; name: string; params: IndicatorLabel["params"] };

/** Words that end an indicator name when reading a rule backwards. */
const RULE_BOUNDARY = /(?:^|\s)(?:AND|OR|NOT|and|or|not|crosses above|crosses below|above|below)\s+|[<>]=?\s*|==\s*|[(),]\s*/g;

/**
 * Split a recorded trade rule into text and indicator references, so the
 * rule reads "Value Area False Break > 0" while its parameters stay
 * available (e.g. on hover). Recorded rules write an indicator as
 * "Name(key:value, …)" or "Name(default)".
 */
export function splitRule(rule: string): RulePart[] {
  const out: RulePart[] = [];
  const re = /\(((?:[^()]*:[^()]*)|default)\)/g;
  let last = 0;
  for (let m = re.exec(rule); m; m = re.exec(rule)) {
    const before = rule.slice(last, m.index);
    // The name is the text after the last boundary (operator, AND/OR, bracket).
    let start = 0;
    for (let b = RULE_BOUNDARY.exec(before); b; b = RULE_BOUNDARY.exec(before)) start = b.index + b[0].length;
    RULE_BOUNDARY.lastIndex = 0;
    const name = before.slice(start).trim();
    if (!name) continue;
    const lead = before.slice(0, start);
    if (lead) out.push({ kind: "text", text: lead });
    const params = m[1] === "default" ? [] : parseIndicatorLabel(`x (${m[1]})`).params;
    out.push({ kind: "indicator", name: conciseName(name), params });
    last = m.index + m[0].length;
  }
  if (last < rule.length) out.push({ kind: "text", text: rule.slice(last) });
  return out;
}
