import { describe, expect, it } from "vitest";
import { renameCustomIndicator, usesCustomIndicator } from "@/lib/indicators/custom-usage";

const def = { id: "vwap_band", name: "VWAP band", code: "def update(b,s,p): pass", pane: "overlay", outputs: ["value"], params: {} };

describe("custom indicator usage", () => {
  it("finds copies, graph nodes, nested cross-market graphs and Python calls", () => {
    expect(usesCustomIndicator({ customIndicators: [def] }, "vwap_band")).toBe(true);
    expect(usesCustomIndicator({ nodes: [{ id: "n1", data: { indicatorId: "custom:vwap_band" } }] }, "vwap_band")).toBe(true);
    expect(usesCustomIndicator({ params: { graph: { nodes: [{ data: { customDefinition: def } }] } } }, "vwap_band")).toBe(true);
    expect(usesCustomIndicator({ pythonCode: 'x = indicator("vwap_band", bars)[-1]' }, "vwap_band")).toBe(true);
    expect(usesCustomIndicator({ customIndicators: [def], pythonCode: 'indicator("vwap_band", bars)' }, "vwap")).toBe(false);
    // An unrelated object that only shares the id is not a copy.
    expect(usesCustomIndicator({ params: { id: "vwap_band" } }, "vwap_band")).toBe(false);
  });

  it("renames copies and default node labels, keeping the id and custom labels", () => {
    const s = {
      customIndicators: [def],
      nodes: [
        { id: "n1", data: { indicatorId: "custom:vwap_band", indicatorName: "VWAP band", customDefinition: def } },
        { id: "n2", data: { indicatorId: "custom:vwap_band", indicatorName: "Fast band", customDefinition: def } },
      ],
    };
    const out = renameCustomIndicator(s, "vwap_band", "VWAP band", "Session VWAP")!;
    expect((out.customIndicators as typeof def[])[0]).toEqual({ ...def, name: "Session VWAP" });
    const nodes = out.nodes as Array<{ data: { indicatorName: string; customDefinition: typeof def; indicatorId: string } }>;
    expect(nodes[0].data.indicatorName).toBe("Session VWAP");
    expect(nodes[1].data.indicatorName).toBe("Fast band");
    expect(nodes.every((n) => n.data.customDefinition.name === "Session VWAP" && n.data.customDefinition.id === "vwap_band")).toBe(true);
    expect(s.customIndicators[0].name).toBe("VWAP band");
  });

  it("returns null when nothing uses the indicator", () => {
    expect(renameCustomIndicator({ customIndicators: [], nodes: [] }, "vwap_band", "a", "b")).toBeNull();
  });
});
