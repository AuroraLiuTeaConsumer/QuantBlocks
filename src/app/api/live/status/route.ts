import { NextResponse } from "next/server";
import { liveTradingEnabled, mainnetAllowed } from "@/lib/live/config";

export const dynamic = "force-dynamic";

/** Public feature flags only; no token needed and nothing secret returned. */
export async function GET() {
  return NextResponse.json({
    enabled: liveTradingEnabled(),
    mainnetAllowed: mainnetAllowed(),
    tokenConfigured: (process.env.LIVE_TRADING_TOKEN ?? "").length >= 16,
    secretsKeyConfigured: Boolean(process.env.LIVE_SECRETS_KEY),
  });
}
