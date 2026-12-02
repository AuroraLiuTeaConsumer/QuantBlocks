import { expect, it, vi } from "vitest";
import type { Panel } from "../lib/backtest/panel";
import { createGraphPortfolio } from "../lib/strategy/cross-market/graph-runner";
import { graphShape, orderedNodes } from "../lib/strategy/cross-market/graph";

const nodes = [
  { id: "btc", kind: "market", symbol: "BTC" },
  { id: "eth", kind: "market", symbol: "ETH" },
  { id: "ma", kind: "indicator", indicatorId: "sma", params: { period: 2 }, field: "value" },
  {
    id: "custom",
    kind: "indicator",
    indicatorId: "custom:price",
    field: "level",
    customDefinition: {
      id: "price",
      name: "Price",
      outputs: ["level"],
      pane: "overlay",
      params: {},
      code: 'def update(bar,state,params):\n    return {"level":bar["close"]}, {}',
    },
  },
  { id: "gt", kind: "compare", op: ">" },
  { id: "buy", kind: "target", symbol: "ETH", value: 0.4 },
].map((n, i) => ({ ...n, x: i * 100, y: 0 }));
const edges = [
  ["btc", "ma", "a"],
  ["eth", "custom", "a"],
  ["ma", "gt", "a"],
  ["custom", "gt", "b"],
  ["gt", "buy", "a"],
].map(([from, to, port]) => ({ from, to, port }));
const graph = graphShape.parse({ nodes, edges });
it("rejects indicator inputs wired from another indicator", () => {
  expect(() =>
    orderedNodes({
      ...graph,
      edges: graph.edges.map((e) => (e.to === "ma" ? { ...e, from: "custom" } : e)),
    }),
  ).toThrow(/Invalid connection/);
});
it("uses the BTC average and ETH Python output on the same closed bar to target ETH", async () => {
  const previous = process.env.QUANTBLOCKS_ENABLE_PYTHON;
  process.env.QUANTBLOCKS_ENABLE_PYTHON = "1";
  try {
    const timeline = [0, 1, 2].map((i) => new Date(i * 86400000).toISOString());
    const symbols = ["BTC", "ETH"];
    const panel: Panel = {
      timeline,
      symbols,
      timeframe: "1d",
      timeframeMs: 86400000,
      exchange: "binance",
      series: Object.fromEntries(
        symbols.map((symbol) => [
          symbol,
          {
            symbol,
            bars: (symbol === "BTC" ? [10, 20, 0] : [11, 12, 14]).map((close, i) => ({
              time: timeline[i],
              open: close,
              close,
              low: close,
              high: close,
              volume: 1,
            })),
            firstBarIndex: 0,
            lastBarIndex: 2,
            coverage: 1,
            barCount: 3,
          },
        ]),
      ),
    };
    const strategy = await createGraphPortfolio(panel, { graph });
    expect(
      timeline.map(
        (time, index) =>
          strategy.decide({ time, index, panel, positions: {}, equity: 100, tradable: symbols })
            ?.weights.ETH,
      ),
    ).toEqual([0, 0.4, 0]);
  } finally {
    if (previous === undefined) delete process.env.QUANTBLOCKS_ENABLE_PYTHON;
    else process.env.QUANTBLOCKS_ENABLE_PYTHON = previous;
  }
});

const ai = vi.hoisted(() => vi.fn());
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = { create: ai };
  },
}));
vi.mock("@/lib/ai/custom-indicators", () => ({
  aiCustomIndicators: async () =>
    graph.nodes.flatMap((n) => (n.customDefinition ? [n.customDefinition] : [])),
}));
it("resolves the generated graph against the catalog and rejects an unselected market", async () => {
  const { POST } = await import("../app/api/ai/market-graph/route");
  const draft = { ...graph, nodes: graph.nodes.map(({ customDefinition, ...n }) => n) };
  ai.mockResolvedValue({ content: [{ type: "text", text: JSON.stringify(draft) }] });
  const request = (symbols: string[]) =>
    new Request("http://localhost/", {
      method: "POST",
      body: JSON.stringify({
        symbols,
        strategyId: "fixture",
        prompt: "Use the BTC average to trade ETH",
      }),
    });
  const preview = await POST(request(["BTC", "ETH"]));
  expect(preview.status).toBe(200);
  expect(
    (await preview.json()).graph.nodes.find((n: { id: string }) => n.id === "custom")
      .customDefinition.id,
  ).toBe("price");
  expect((await POST(request(["BTC"]))).status).toBe(422);
});

it("round trips each portfolio model without changing allocation parameters", async () => {
  const { resolvePortfolio } = await import("../lib/strategy/cross-market/create");
  const { portfolioSource } = await import("../lib/strategy/cross-market/python-source");
  const { getCrossMarketStrategy } = await import("../lib/strategy/cross-market/registry");
  for (const kind of ["equal-weight","betting-against-beta","custom-portfolio"] as const) {
    const def = getCrossMarketStrategy(kind);
    const settings = def.parseParams(def.defaults);
    const graph = graphShape.parse({nodes:[{kind:"portfolio",model:kind,settings,id:"model",x:0,y:0}],edges:[]});
    const source = portfolioSource(graph);
    expect(await resolvePortfolio("python-portfolio",{code:source})).toEqual({kind,params:settings});
    expect(await resolvePortfolio("graph-portfolio",{graph})).toEqual({kind,params:settings});
  }
});
it("declines a partial or lossy graph import without executing the source", async () => {
  const {readPortfolioSource} = await import("../lib/strategy/cross-market/read-source");
  const {portfolioSource} = await import("../lib/strategy/cross-market/python-source");
  expect(await readPortfolioSource("def decide(history):\n    return {}")).toBeNull();
  expect(await readPortfolioSource(portfolioSource(graph)+"raise Exception('side effect')")).toBeNull();
  expect(await readPortfolioSource(portfolioSource(graph).replace('"symbol":"BTC"', '"symbol":"BTC","typo":1'))).toBeNull();
});
