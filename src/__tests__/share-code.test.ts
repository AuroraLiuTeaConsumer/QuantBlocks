import { describe, expect, it } from "vitest";
import { deflateSync } from "node:zlib";
import { decodeShareCode, encodeShareCode, sharedStrategy } from "@/lib/strategy/share-code";
import { copyName } from "@/lib/strategy/copy-name";

const row = {
  name: "RSI dip", description: "Buy oversold", instrument: "BTC-PERP", timeframe: "1h", language: "graph",
  nodes: [{ id: "n1", type: "rsi", position: { x: 0, y: 0 }, data: { period: 14 } }], edges: [],
  pythonCode: "generated", customIndicators: [{ id: "band", name: "Band", code: "x", pane: "overlay", outputs: ["value"], params: {} }],
  accountRules: { leverage: 3 }, backtestSettings: { feeBps: 5 }, crossMarketKind: null, params: null, universe: null,
};

describe("share codes", () => {
  it("round-trips a strategy with its custom indicators, without generated code or results", () => {
    const code = encodeShareCode(sharedStrategy(row));
    expect(code).toMatch(/^QB1\.[A-Za-z0-9_-]+$/);
    const back = decodeShareCode(`  ${code.slice(0, 20)}\n${code.slice(20)} `);
    expect(back).toMatchObject({ name: "RSI dip", instrument: "BTC-PERP", timeframe: "1h", language: "graph", accountRules: { leverage: 3 }, backtestSettings: { feeBps: 5 } });
    expect(back.customIndicators).toHaveLength(1);
    expect(back.pythonCode).toBeNull();
  });

  it("explains what is wrong with a bad code", () => {
    expect(() => decodeShareCode("")).toThrow(/Paste a share code/);
    expect(() => decodeShareCode("hello world")).toThrow(/isn't a QuantBlocks share code/);
    expect(() => decodeShareCode("QB9.abc")).toThrow(/newer version/);
    const code = encodeShareCode(sharedStrategy(row));
    expect(() => decodeShareCode(code.slice(0, -12))).toThrow(/incomplete or damaged/);
    const bogus = "QB1." + deflateSync(Buffer.from(JSON.stringify({ v: 1, name: "x" }))).toString("base64url");
    expect(() => decodeShareCode(bogus)).toThrow(/doesn't describe a valid strategy/);
  });
});

describe("copy names", () => {
  it("adds (copy), then numbers further copies", () => {
    expect(copyName("Trend", ["Trend"])).toBe("Trend (copy)");
    expect(copyName("Trend", ["Trend", "Trend (copy)"])).toBe("Trend (copy 2)");
    expect(copyName("Trend (copy)", ["Trend", "Trend (copy)"])).toBe("Trend (copy 2)");
  });
});
