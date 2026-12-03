import { indicatorTimeInstructions } from "@/lib/ai/indicator-time";
import { builderModel } from "@/lib/ai/builder-model";
import { NextRequest, NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { parseLLMJsonObject } from "@/lib/ai/parse-llm-json";
import { customIndicatorSchema } from "@/lib/indicators/custom-schema";
const requestSchema = z.object({
  prompt: z.string().min(1).max(10000),
  current: customIndicatorSchema.optional(),
});
export async function POST(req: NextRequest) {
  const parsed = requestSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      { error: "Describe the indicator to generate (max 10,000 characters)." },
      { status: 400 },
    );
  if (!process.env.ANTHROPIC_API_KEY)
    return NextResponse.json({ error: "ANTHROPIC_API_KEY is not configured" }, { status: 503 });
  try {
    const response = await new Anthropic().messages.create({
      model: builderModel(parsed.data.prompt, parsed.data.current?.code),
      max_tokens: 4096,
      system: `Generate a custom Python indicator for QuantBlocks. Return ONLY JSON {message:string,indicator:{id,name,code,pane,outputs,params}}. Match the user's language in message. id is lowercase [a-z][a-z0-9_]{0,63}, outputs is 1..8 unique lowercase identifiers <=32 chars. pane is overlay or separate. params is a dict of finite numeric or string defaults. code defines update(bar, state, params) returning (outputs_dict, next_state). Called once per closed OHLCV bar; bar contains time,open,high,low,close,volume; initial state {}. ${indicatorTimeInstructions} Output keys MUST equal declared outputs, values finite numeric or None during warmup. State should contain only bounded JSON-compatible data. Use Python standard library only, no files/network/process/environment access, no external dependencies. No future bars, no code outside the function except safe imports. Handle zero division and insufficient history. Explain parameters, warmup and output units. Preserve id on edits. Do not execute code. If impossible with OHLCV, return {message:string,indicator:null} explaining what data is missing.`,
      messages: [{ role: "user", content: JSON.stringify(parsed.data) }],
    });
    if (response.stop_reason === "max_tokens")
      throw new Error("Generated code was truncated; please simplify the request and retry.");
    const data = parseLLMJsonObject(
      response.content
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join(""),
    );
    if (!data) throw new Error("Invalid AI response; no indicator was changed.");
    return NextResponse.json({
      message:
        typeof data.message === "string" ? data.message : "Review generated source before saving.",
      indicator: data.indicator == null ? null : customIndicatorSchema.parse(data.indicator),
    });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Generation failed" },
      { status: 422 },
    );
  }
}
