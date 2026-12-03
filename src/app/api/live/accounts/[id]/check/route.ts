import type { NextRequest } from "next/server";
import { liveRoute } from "@/lib/live/http";
import { checkAccount } from "@/lib/live/service";

/** Read-only exchange check: credentials work, balance readable, account mode tradable. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return liveRoute(req, () => checkAccount(id));
}
