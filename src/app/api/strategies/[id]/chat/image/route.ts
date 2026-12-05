import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { storedImages } from "@/lib/ai/chat-images";

/** GET ?key=<message key>&i=<index> — an image sent with a chat message. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const key = req.nextUrl.searchParams.get("key") ?? "";
  const i = Number(req.nextUrl.searchParams.get("i") ?? "0");
  const turn = await prisma.builderTurn.findUnique({ where: { strategyId_requestKey: { strategyId: id, requestKey: key } }, select: { attachments: true } });
  const image = turn ? storedImages(turn.attachments)[i] : undefined;
  if (!image) return NextResponse.json({ error: "Image not found" }, { status: 404 });
  return new NextResponse(Buffer.from(image.data, "base64"), {
    headers: { "Content-Type": image.mediaType, "Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" },
  });
}
