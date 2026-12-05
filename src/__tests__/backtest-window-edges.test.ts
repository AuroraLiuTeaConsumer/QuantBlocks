import { describe, expect, it } from "vitest";

import { edgeGaps } from "../lib/backtest/data-loader";
import { windowShortfall } from "../lib/backtest/window-shortfall";

const H30 = 30 * 60_000;
const at = (s: string) => Date.parse(s);

describe("backtest window edges", () => {
  // The reported case: 30m bars asked from Aug 1, cached data began Aug 10
  // (92.5% coverage, above the 80% floor), so the run quietly started late.
  it("treats missing days at the start as missing data even when coverage is enough", () => {
    const gap = edgeGaps({ first: at("2026-08-10T04:00:00Z"), last: at("2026-12-04T23:30:00Z") },
      new Date("2026-08-01T00:00:00Z"), new Date("2026-12-05T00:00:00Z"), H30, at("2026-12-05T11:00:00Z"));
    expect(gap).toEqual({ missingFrom: "2026-08-01T00:00:00.000Z" });
  });

  it("accepts a window covered to within two bars, and doesn't expect bars that haven't closed", () => {
    expect(edgeGaps({ first: at("2026-08-01T00:30:00Z"), last: at("2026-12-05T10:00:00Z") },
      new Date("2026-08-01T00:00:00Z"), new Date("2026-12-06T00:00:00Z"), H30, at("2026-12-05T11:00:00Z"))).toBeNull();
  });

  it("flags a missing end of the window", () => {
    expect(edgeGaps({ first: at("2026-08-01T00:00:00Z"), last: at("2026-12-04T16:00:00Z") },
      new Date("2026-08-01T00:00:00Z"), new Date("2026-12-05T00:00:00Z"), H30, at("2026-12-05T11:00:00Z")))
      .toEqual({ missingTo: "2026-12-05T00:00:00.000Z" });
  });

  it("names the requested dates when a finished run covers less", () => {
    const run = { startTime: "2026-08-10T04:00:00.000Z", endTime: "2026-12-04T23:30:00.000Z",
      log: { requestedStartTime: "2026-08-01T00:00:00.000Z", requestedEndTime: "2026-12-05T00:00:00.000Z" } };
    expect(windowShortfall(run, "30m")).toEqual({ requestedStartTime: "2026-08-01T00:00:00.000Z" });
    // A daily bar opening the midnight after a midday start is normal, not a shortfall.
    expect(windowShortfall({ startTime: "2026-08-02T00:00:00.000Z", endTime: "2026-11-30T00:00:00.000Z",
      log: { requestedStartTime: "2026-08-01T12:00:00.000Z", requestedEndTime: "2026-12-01T00:00:00.000Z" } }, "1d")).toBeNull();
    expect(windowShortfall({ startTime: "2026-08-10T00:00:00.000Z", endTime: "2026-11-30T00:00:00.000Z",
      log: { requestedStartTime: "2026-08-01T00:00:00.000Z" } }, "1d")).toEqual({ requestedStartTime: "2026-08-01T00:00:00.000Z" });
  });
});
