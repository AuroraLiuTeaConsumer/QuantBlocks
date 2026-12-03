import type { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { liveRoute, jsonBody } from "@/lib/live/http";
import { createAccount, publicAccount } from "@/lib/live/service";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return liveRoute(req, async () => {
    const accounts = await prisma.liveAccount.findMany({ orderBy: { createdAt: "asc" } });
    return { accounts: accounts.map(publicAccount) };
  });
}

export async function POST(req: NextRequest) {
  return liveRoute(req, async () => ({ account: await createAccount(await jsonBody(req)) }));
}
