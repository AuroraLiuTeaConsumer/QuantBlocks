import type { NextRequest } from "next/server";
import { liveRoute } from "@/lib/live/http";
import { deleteAccount } from "@/lib/live/service";

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return liveRoute(req, async () => {
    await deleteAccount(id);
    return { deleted: true };
  });
}
