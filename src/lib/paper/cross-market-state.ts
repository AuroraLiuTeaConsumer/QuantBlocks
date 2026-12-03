import type { CrossMarketCheckpoint, CrossMarketResult } from "../backtest/cross-market";
import type { CrossMarketStrategyConfig } from "../strategy/cross-market/config";

export interface CrossMarketPaperState {
  kind: "cross-market-paper-v1";
  initialEquity: number;
  accountRules?:import("../strategy/account-rules").AccountRules;
  config: CrossMarketStrategyConfig;
  historyFrom: string;
  feeBps: number;
  slippageBps: number;
  includeFunding: boolean;
  checkpoint: CrossMarketCheckpoint;
  /** Exact JS number text for the mutable book; JSON database adapters may
   * round a double by one ULP on a structured JSON read/write. */
  resumeBook?: string;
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
