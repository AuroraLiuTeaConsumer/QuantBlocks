import { NextResponse, type NextRequest } from "next/server";
import { ZodError } from "zod";
import { guardLiveRequest } from "./config";
import { LiveError } from "./service";

/** Wrap a live route: operator token guard plus uniform error responses. */
export async function liveRoute(req: NextRequest, handler: () => Promise<unknown>): Promise<NextResponse> {
  const refused = guardLiveRequest(req);
  if (refused) return refused;
  try {
    return NextResponse.json(await handler());
  } catch (err) {
    if (err instanceof ZodError) {
      return NextResponse.json({ error: err.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ") }, { status: 400 });
    }
    if (err instanceof LiveError) return NextResponse.json({ error: err.message }, { status: err.status });
    const message = err instanceof Error ? err.message : String(err);
    console.error("[live api]", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function jsonBody(req: NextRequest): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    throw new LiveError("Request body must be JSON.");
  }
}
