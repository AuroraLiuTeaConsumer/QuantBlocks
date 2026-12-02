import { NextResponse } from "next/server";
import { readSnapshot } from "@/lib/market-data/live/store";
export const dynamic = "force-dynamic";
// Shared short cache coalesces browser polls; requests never call exchanges directly.
let cache: { at: number; data: Awaited<ReturnType<typeof readSnapshot>> } | undefined;
let pending: Promise<Awaited<ReturnType<typeof readSnapshot>>> | undefined;
export async function GET() {
  try {
    if (!cache || Date.now() - cache.at > 2000) {
      pending ??= readSnapshot()
        .then((data) => {
          cache = { at: Date.now(), data };
          return data;
        })
        .finally(() => {
          pending = undefined;
        });
      await pending;
    }
    return NextResponse.json(cache!.data, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("[live markets]", e instanceof Error ? e.message : e);
    return NextResponse.json(
      { error: "Live market data unavailable. Check the collector and database." },
      { status: 503 },
    );
  }
}
