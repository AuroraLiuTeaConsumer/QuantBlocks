import { NextResponse, type NextRequest } from "next/server";
import { readSnapshot } from "@/lib/market-data/live/store";
export const dynamic = "force-dynamic";
// Shared short cache coalesces browser polls; requests never call exchanges directly.
let cache: { at: number; data: Awaited<ReturnType<typeof readSnapshot>> } | undefined;
let pending: Promise<Awaited<ReturnType<typeof readSnapshot>>> | undefined;
// `?only=feeds` returns just the feed health (a few hundred bytes) for the
// status bar, instead of every market row (~2 MB). `?only=quotes` is below.
export async function GET(req: NextRequest) {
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
    const data = cache!.data;
    const only = req.nextUrl.searchParams.get("only");
    if (only === "feeds")
      return NextResponse.json({ feeds: data.feeds, now: data.now }, { headers: { "Cache-Control": "no-store" } });
    // `?only=quotes` is the 5 s price poll: rows without their 7-day sparkline
    // and no collector series status. Both change at most once a minute and
    // make up nearly all of the full ~2 MB snapshot.
    if (only === "quotes")
      return NextResponse.json(
        { now: data.now, marketCount: data.marketCount, feeds: data.feeds, rows: data.rows.map(({ spark: _spark, ...q }) => q) },
        { headers: { "Cache-Control": "no-store" } },
      );
    return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("[live markets]", e instanceof Error ? e.message : e);
    return NextResponse.json(
      { error: "Live market data unavailable. Check the collector and database." },
      { status: 503 },
    );
  }
}
