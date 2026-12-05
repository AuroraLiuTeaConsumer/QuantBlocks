import { NextRequest, NextResponse } from "next/server";
import { decodeShareCode, ShareCodeError } from "@/lib/strategy/share-code";
import { POST as createStrategy } from "../route";

/**
 * POST { code } — create a new strategy from a share code. The decoded
 * strategy goes through the same checks as creating one by hand (market,
 * timeframe, rules, account rules, setup, custom indicators), so an invalid
 * code is rejected with the reason instead of saved half-working.
 */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body.code !== "string") return NextResponse.json({ error: "Paste a share code first." }, { status: 400 });
  let shared;
  try {
    shared = decodeShareCode(body.code);
  } catch (e) {
    if (e instanceof ShareCodeError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
  const { v: _v, ...definition } = shared;
  void _v;
  const create = new NextRequest(new URL("/api/strategies", req.url), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(definition),
  });
  const res = await createStrategy(create);
  if (!res.ok) {
    const failure = await res.json().catch(() => ({}));
    return NextResponse.json({ error: `This code can't be imported: ${failure.error ?? "the strategy is invalid"}` }, { status: res.status });
  }
  const created = await res.json();
  return NextResponse.json({ id: created.id, name: created.name }, { status: 201 });
}
