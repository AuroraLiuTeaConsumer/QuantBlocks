import { describe, expect, it } from "vitest";
import { formatUIText, translateChinese } from "../lib/i18n/translate";
import { chineseUI } from "../lib/i18n/zh-ui";

describe("Chinese interface messages", () => {
  it("keeps every interpolation parameter in the translation", () => {
    const placeholders = (value: string) => [...value.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();
    for (const [source, translation] of Object.entries(chineseUI)) {
      expect(placeholders(translation), source).toEqual(placeholders(source));
    }
  });

  it("formats values in the selected language without interpreting their contents", () => {
    const source = "Delete {title} node";
    const values = { title: "A {count} $&" };
    expect(formatUIText(source, values)).toBe("Delete A {count} $& node");
    expect(translateChinese(source, values)).toBe("删除「A {count} $&」节点");
  });

  it("translates saved run messages while preserving the source market and numbers", () => {
    expect(translateChinese("binance BTC/USDT 1h (512 bars, 99.5% coverage)"))
      .toBe("binance BTC/USDT 1h（512 根 K 线，覆盖率 99.5%）");
    expect(translateChinese("compare requires 2 inputs")).toBe("比较节点需要 2 个输入");
    expect(translateChinese("BTC/USDT")).toBe("BTC/USDT");
    expect(translateChinese("constructor")).toBe("constructor");
  });
});
