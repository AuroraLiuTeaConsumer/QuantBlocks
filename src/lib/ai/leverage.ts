import { MAX_LEVERAGE } from "../strategy/margin";

// Permission comes from an affirmative instruction in the current user turn.
// A model suggestion, example, conditional or quoted history cannot raise buying power.
export function requestedLeverage(text: string): number | undefined {
  const normalized = text.normalize("NFKC").trim();
  const found = new Set<number>();
  for (const clause of normalized.split(/[。!！？?；;，,\n]|(?<!\d)\.|\.(?!\d)/u)) {
    const value = clause.trim();
    const zh = value.match(/^(?:请)?(?:给(?:这个|该)策略)?(?:将|把)?(?:(?:这个|这条|该)?策略的?)?杠杆(?:倍数|上限)?(?:设置为|设为|调整为|改为|调为|设置成|改成|用|为|[:：=])\s*(\d+)\s*(?:倍|[x×])(?:杠杆)?$/iu)
      ?? value.match(/^(?:请)?(?:使用|采用|启用|设置|改用|开|用)\s*(\d+)\s*(?:倍|[x×])\s*杠杆$/iu);
    const en = value.match(/^(?:please\s+)?(?:set|change|switch|configure)\s+(?:the\s+)?(?:strategy\s+)?leverage\s+(?:to\s+)?(\d+)\s*(?:x|×)?$/iu)
      ?? value.match(/^(?:please\s+)?(?:use|enable)\s+(\d+)\s*[x×]\s+leverage$/iu);
    if (zh || en) found.add(Number((zh ?? en)![1]));
  }
  if (!found.size) return undefined;
  if (/[?？]|(?:如果|假设|例如|比如|不要|不想|别用|能否|能不能)|\b(?:if|example|suppose|whether|don't|not)\b/i.test(normalized)) return undefined;
  if (found.size !== 1) throw Error("Specify one leverage multiplier.");
  const value = [...found][0];
  if (value < 1 || value > MAX_LEVERAGE) throw Error("Leverage must be between 1 and " + MAX_LEVERAGE + ".");
  return value;
}
