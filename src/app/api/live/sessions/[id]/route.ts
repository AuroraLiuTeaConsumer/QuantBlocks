import type { NextRequest } from "next/server";
import { liveRoute } from "@/lib/live/http";
import { sessionDetail } from "@/lib/live/service";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return liveRoute(req, () => sessionDetail(id));
}
