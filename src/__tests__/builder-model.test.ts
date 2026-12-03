import { expect, it } from "vitest";
import { builderModel } from "../lib/ai/builder-model";

it("keeps ordinary two-market rules on Sonnet", () => {
  expect(builderModel("BTC close above SMA and ETH body above zero: target 25% ETH")).toBe("claude-sonnet-5-5");
});
it("routes advanced methods and interacting portfolio rules to Opus", () => {
  for (const request of ["按协方差计算风险平价仓位", "Rank by momentum, volatility-size and rebalance weekly"]) {
    expect(builderModel(request)).toBe("claude-opus-5-5");
  }
});
it("recognizes complex logic in the saved implementation during a follow-up", () => {
  expect(builderModel("缩短窗口", "weights = risk_parity(covariance)")).toBe("claude-opus-5-5");
});
