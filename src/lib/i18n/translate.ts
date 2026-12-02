import { chineseUI } from "./zh-ui";

type Values = Record<string, string | number>;

export function formatUIText(text: string, values?: Values): string {
  if (!values) return text;
  return text.replace(/\{(\w+)\}/g, (token, key: string) =>
    Object.hasOwn(values, key) ? String(values[key]) : token,
  );
}

export function translateChinese(text: string, values?: Values): string {
  if (Object.hasOwn(chineseUI, text)) return formatUIText(chineseUI[text], values);
  return values ? formatUIText(text, values) : translateStoredText(text);
}

// Saved runs and older API responses carry fully formatted English messages.
// Match complete known templates so their numbers and identifiers survive localization.
const storedTemplates = Object.entries(chineseUI)
  .filter(([source]) => source.includes("{"))
  .map(([source, chinese]) => {
    const names: string[] = [];
    const pattern = source.split(/(\{\w+\})/g).map((part) => {
      if (!/^\{\w+\}$/.test(part)) return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const name = part.slice(1, -1);
      names.push(name);
      if (["count", "min", "bars", "symbols", "breadth", "events", "coverage", "train", "test", "found", "expected"].includes(name)) {
        return "([0-9][0-9,.]*)";
      }
      return "(.+?)";
    }).join("");
    return { pattern: new RegExp("^" + pattern + "$"), names, chinese };
  });

function translateStoredText(text: string): string {
  // Stack traces and freeform reports are diagnostics, not interface templates.
  if (text.length > 1024 || text.includes("\n")) return text;
  for (const { pattern, names, chinese } of storedTemplates) {
    const match = pattern.exec(text);
    if (!match) continue;
    const values = Object.fromEntries(names.map((name, i) => {
      const value = match[i + 1];
      return [name, Object.hasOwn(chineseUI, value) ? chineseUI[value] : value];
    }));
    return formatUIText(chinese, values);
  }
  return text;
}
