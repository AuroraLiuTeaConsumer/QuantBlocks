import type { NextRequest } from "next/server";
import { liveRoute, jsonBody } from "@/lib/live/http";
import { requestAction } from "@/lib/live/service";

/** Queue pause / resume / stop / kill. The live worker carries it out on its next cycle. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return liveRoute(req, async () => requestAction(id, await jsonBody(req)));
}
