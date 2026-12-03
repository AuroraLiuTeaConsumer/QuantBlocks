import { MAX_LEVERAGE } from "../strategy/margin";

// Permission comes from an affirmative instruction in the current user turn.
// A model suggestion, example, conditional or quoted history cannot raise buying power.
const indirect = /[?？]|(?:如果|假设|例如|比如|不要|不想|别用|能否|能不能)|\b(?:if|example|suppose|whether|don't|not)\b/i;

function isIndirect(text: string) {
  // An explicit instruction can include the execution rule for exceeding the cap.
  return indirect.test(text.replace(/如果(?:所需杠杆)?超过上限(?:就|则)?跳过(?:这单|该单|订单)?|skip (?:the )?order if (?:the )?cap is exceeded/giu, ""));
}

export function requestedLeverageMode(text: string): "auto" | "fixed" | undefined {
  const normalized = text.normalize("NFKC").trim();
  if (isIndirect(normalized)) return undefined;
  const clauses = normalized.split(/[。.!！；;，,\n]/u).map(c => c.trim());
  if (clauses.some(c => /^(?:请)?(?:启用|开启|使用|改用|切换到)?(?:逐单)?自动(?:配|配置|选择|调整)?杠杆(?:模式)?$|^(?:enable|use) (?:automatic|auto) (?:per-order )?leverage$/iu.test(c))) return "auto";
  if (clauses.some(c => /^(?:请)?(?:切换到|改用|使用)固定杠杆(?:模式)?$|^use fixed leverage$/iu.test(c))) return "fixed";
}

export function requestedLeverage(text: string): number | undefined {
  const normalized = text.normalize("NFKC").trim();
  const found = new Set<number>();
  for (const clause of normalized.split(/[。!！？?；;，,\n]|(?<!\d)\.|\.(?!\d)/u)) {
    const value = clause.trim();
    const zh = value.match(/^(?:请)?(?:给(?:这个|该)策略)?(?:将|把)?(?:(?:这个|这条|该)?策略的?)?杠杆(?:倍数|上限)?(?:设置为|设为|调整为|改为|调为|设置成|改成|用|为|[:：=])\s*(\d+)\s*(?:倍|[x×])(?:杠杆)?$/iu)
      ?? value.match(/^(?:请)?(?:使用|采用|启用|设置|改用|开|用)\s*(\d+)\s*(?:倍|[x×])\s*杠杆$/iu);
    const cap = value.match(/^(?:请)?(?:将|把)?(?:最高杠杆|最大杠杆|杠杆上限|上限|最高)(?:设为|设置为|为|是|到)?\s*(\d+)\s*(?:倍|[x×])$/iu)
      ?? value.match(/^(?:set )?(?:maximum leverage|max leverage|leverage cap)(?: to| of)?\s+(\d+)\s*[x×]?$/iu);
    const en = value.match(/^(?:please\s+)?(?:set|change|switch|configure)\s+(?:the\s+)?(?:strategy\s+)?leverage\s+(?:to\s+)?(\d+)\s*(?:x|×)?$/iu)
      ?? value.match(/^(?:please\s+)?(?:use|enable)\s+(\d+)\s*[x×]\s+leverage$/iu);
    const match = zh ?? en ?? cap;
    if (match) found.add(Number(match[1]));
  }
  if (!found.size) return undefined;
  if (isIndirect(normalized)) return undefined;
  if (found.size !== 1) throw Error("Specify one leverage multiplier.");
  const value = [...found][0];
  if (value < 1 || value > MAX_LEVERAGE) throw Error("Leverage must be between 1 and " + MAX_LEVERAGE + ".");
  return value;
}
