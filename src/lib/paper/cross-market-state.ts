import type { CrossMarketCheckpoint, CrossMarketResult } from "../backtest/cross-market";
import type { CrossMarketStrategyConfig } from "../strategy/cross-market/config";

export interface CrossMarketPaperState {
  kind: "cross-market-paper-v1";
  initialEquity: number;
  config: CrossMarketStrategyConfig;
  historyFrom: string;
  feeBps: number;
  slippageBps: number;
  includeFunding: boolean;
  checkpoint: CrossMarketCheckpoint;
  metrics: CrossMarketResult["metrics"];
  openPositions: CrossMarketResult["openPositions"];
  costs: CrossMarketResult["costs"];
}

export function isCrossMarketPaperState(value: unknown): value is CrossMarketPaperState {
  return (
    value != null &&
    typeof value === "object" &&
    (value as { kind?: string }).kind === "cross-market-paper-v1"
  );
}
