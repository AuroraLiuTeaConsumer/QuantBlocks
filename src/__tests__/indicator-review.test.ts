import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { reviewStrategy } from "../lib/ai/strategy-review";
import { POST } from "../app/api/ai/builder/message/route";
import { draftToCustomGraph } from "../lib/ai/custom-graph";
import { normalizeDraft } from "../lib/ai/ai-builder-state";
import { provisionIndicators } from "../lib/ai/provision-indicators";
import { EMPTY_DRAFT } from "../lib/ai/ai-builder-state";

const { provider, validate, rows } = vi.hoisted(() => ({
  provider: vi.fn(),
  validate: vi.fn(),
  rows: new Map<string, any>(),
}));
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = { create: provider };
  },
}));
vi.mock("../lib/python/validate-indicator", () => ({ validateGeneratedIndicator: validate }));
vi.mock("../lib/prisma", () => {
  const customIndicator = {
    findMany: async () => Array.from(rows.values()),
    create: async ({ data }: { data: { id: string } }) => {
      rows.set(data.id, data);
      return data;
    },
  };
  return {
    prisma: {
      customIndicator,
      strategy: { findFirst: async () => ({ nodes: [], customIndicators: [] }) },
      $transaction: async (fn: Function) => fn({ customIndicator, $executeRaw: async () => 0 }),
    },
  };
});
const def = {
  id: "range_pressure",
  name: "Range pressure",
  outputs: ["value"],
  code: "def update(bar,state,params):\n    return {'value':bar['close']-bar['open']}, {}",
  pane: "separate" as const,
  params: {},
};
const base = {
  language: "python",
  pythonCode: "def generate_signals(bars):\n    return [None for bar in bars]",
  params: null,
  nodes: [],
  edges: [],
  universe: null,
  customIndicators: [],
  crossMarketKind: null,
};
beforeEach(() => {
  provider.mockReset();
  validate.mockReset();
  rows.clear();
  vi.stubEnv("ANTHROPIC_API_KEY", "fixture");
});
describe("shared AI indicators", () => {
  it("creates from a builder reply, embeds its definition and reuses it for another strategy", async () => {
    const condition = {
      type: "indicator_threshold",
      description: "Buy on pressure",
      indicator: "custom:range_pressure",
      comparator: ">",
      threshold: 0,
    };
    const draft = normalizeDraft({ ...EMPTY_DRAFT, entryConditions: [condition] });
    const reply = (missingIndicators: unknown[]) => ({
      stop_reason: "tool_use",
      content: [
        {
          type: "tool_use",
          name: "return_builder_reply",
          input: {
            message: "Draft",
            nextAction: "ready_to_generate",
            conversationStatus: "ready_to_generate",
            draftUpdate: draft,
            missingIndicators,
          },
        },
      ],
    });
    provider.mockResolvedValueOnce(reply([def])).mockResolvedValueOnce(reply([]));
    for (const id of ["first", "second"]) {
      const res = await POST(
        new NextRequest("http://localhost/api/ai/builder/message", {
          method: "POST",
          body: JSON.stringify({
            strategyId: id,
            messages: [{ role: "user", content: "Use range pressure" }],
          }),
        }),
      );
      expect(res.status).toBe(200);
      const { graph } = draftToCustomGraph((await res.json()).draftUpdate, [
        rows.get(def.id).definition,
      ]);
      expect(
        graph.nodes.some(
          (n) => n.type === "indicator" && n.data.customDefinition?.code === def.code,
        ),
      ).toBe(true);
    }
    expect(provider.mock.calls[1][0].system[1].text).toContain("custom:range_pressure");
    expect(validate).toHaveBeenCalledTimes(1);
    expect(rows.size).toBe(1);
  });
  it("keeps the catalog untouched when any definition fails its runtime check", async () => {
    validate.mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error("output mismatch"));
    await expect(
      provisionIndicators([def, { ...def, id: "second", name: "Second" }], [], "s"),
    ).rejects.toThrow("output mismatch");
    expect(rows.size).toBe(0);
  });
});
describe("automatic strategy review", () => {
  it("uses syntax and line numbers, distinguishes historical membership uncertainty", async () => {
    const code =
      "# prices.shift(-1)\nx=prices.shift(periods=-1)\ny=prices.rolling(4,center=True)\nuniverse=[s for s in stocks if s.is_active]";
    const r = await reviewStrategy(
      {
        ...base,
        language: "cross_market",
        crossMarketKind: "python-portfolio",
        params: { code },
        universe: { symbols: ["A", "B"] },
      },
      false,
      false,
    );
    expect(
      r.findings
        .filter((f) => f.origin === "static")
        .map((f) => f.line)
        .sort(),
    ).toEqual([2, 3, 4]);
    expect(r.findings.filter((f) => f.origin === "data")).toHaveLength(1);
    expect(provider).not.toHaveBeenCalled();
  });
  it("reports syntax errors in embedded indicators", async () => {
    const r = await reviewStrategy(
      { ...base, nodes: [{ data: { customDefinition: { ...def, code: "def update(:" } } }] },
      true,
      false,
    );
    expect(r.findings).toContainEqual(
      expect.objectContaining({ line: 1, location: "indicator/range_pressure.py" }),
    );
  });
  it("retains static findings when the AI is unavailable and reuses successful reviews", async () => {
    provider.mockRejectedValueOnce(Error("offline"));
    const s = { ...base, pythonCode: "x=bars[i+1]" };
    const r = await reviewStrategy(s, false, true);
    expect(r.aiStatus).toBe("unavailable");
    expect(r.findings.length).toBe(1);
    provider.mockResolvedValueOnce({
      content: [
        {
          type: "text",
          text: JSON.stringify({
            findings: [{ location: "strategy.py", line: 1, message: "Review the decision index." }],
          }),
        },
      ],
    });
    expect((await reviewStrategy(s, false, true)).findings.some((f) => f.origin === "ai")).toBe(
      true,
    );
    expect((await reviewStrategy(s, false, false)).aiStatus).toBe("completed");
    expect(provider).toHaveBeenCalledTimes(2);
  });
});
