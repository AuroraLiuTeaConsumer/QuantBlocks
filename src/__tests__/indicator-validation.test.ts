import { execFileSync } from "node:child_process";
import { afterEach, expect, it, vi } from "vitest";
import { validateGeneratedIndicator } from "../lib/python/validate-indicator";
import type { CustomIndicator } from "../lib/indicators/custom-schema";

vi.mock("../lib/python/research", () => ({
  research(job: unknown) {
    const output = execFileSync("python3", ["-I", "scripts/research_runner.py"], {
      input: JSON.stringify(job), encoding: "utf8",
    });
    const result = JSON.parse(output);
    if (!result.ok) throw Error(result.error);
    return result.result;
  },
}));
afterEach(() => vi.unstubAllEnvs());

const def: CustomIndicator = {
  id: "rare_event", name: "Rare event", pane: "separate", params: {},
  outputs: ["target"],
  code: 'def update(bar,state,params):\n return {"target": None}, {}',
};

it("accepts a full validation window with no signal or defined level", async () => {
  vi.stubEnv("QB_PYTHON_SOCKET", "fixture");
  await expect(validateGeneratedIndicator(def)).resolves.toBeUndefined();
});

it("still rejects a non-finite output and a missing declared field", async () => {
  vi.stubEnv("QB_PYTHON_SOCKET", "fixture");
  await expect(validateGeneratedIndicator({ ...def,
    code: 'def update(bar,state,params):\n return {"target":float("nan")}, {}',
  })).rejects.toThrow("finite");
  await expect(validateGeneratedIndicator({ ...def,
    code: 'def update(bar,state,params):\n return {}, {}',
  })).rejects.toThrow("output keys");
});
