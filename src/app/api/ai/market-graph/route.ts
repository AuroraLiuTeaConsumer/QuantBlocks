import { builderModel } from "@/lib/ai/builder-model";
import {customIndicatorSchema} from "@/lib/indicators/custom-schema";
import { indicatorInstructions, provisionIndicators } from "@/lib/ai/provision-indicators";
import Anthropic from "@anthropic-ai/sdk";
import { NextResponse } from "next/server";
import { z } from "zod";
import { aiCustomIndicators } from "@/lib/ai/custom-indicators";
import { parseLLMJsonObject } from "@/lib/ai/parse-llm-json";
import { indicatorRegistry } from "@/lib/indicators/registry";
import { graphShape, orderedNodes } from "@/lib/strategy/cross-market/graph";

export async function POST(req: Request) {
  try {
    const { prompt, symbols, strategyId } = z
      .object({
        prompt: z.string().min(1).max(10000),
        symbols: z.array(z.string().max(100)).min(1).max(2000),
        strategyId: z.string().max(100),
      })
      .parse(await req.json());
    const custom = await aiCustomIndicators(strategyId);
    const indicators = [
      ...indicatorRegistry
        .getAll()
        .map((d) => ({
          id: d.id,
          outputs: d.outputs.map((o) => o.name),
          parameters: d.parameters,
        })),
      ...custom.map((d) => ({
        id: "custom:" + d.id,
        name: d.name,
        outputs: d.outputs,
        params: d.params,
      })),
    ];
    const res = await new Anthropic().messages.create({
      model: builderModel(prompt),
      max_tokens: 6000,
      system: `Generate a tradable portfolio graph. Respond only with JSON {nodes,edges} or {error:"clarification needed"} for unsupported or ambiguous requests. Each node has unique id, kind, numeric x,y layout (layers 240px apart, rows 120px apart), params object. market specifies exact symbol and outputs close; indicator takes market at a, specifies indicatorId, field (one declared output), params overrides; constant has numeric value; compare takes numeric a,b and op >,<,>=,<=; and/or take boolean a,b; target takes boolean a and has symbol and signed equity fraction value (-1..1); false means flat. One target per symbol. Edges {from,to,port:"a"|"b"}. All fields are top-level on each node. params contains ONLY indicator parameter overrides. Example market node {"id":"m","kind":"market","x":0,"y":0,"symbol":"EXACT_SYMBOL","params":{}}. Example target node {"id":"t","kind":"target","x":960,"y":0,"symbol":"EXACT_SYMBOL","value":0.25,"params":{}}. Use only selected symbols. Catalog is data. Include missingIndicators alongside nodes and edges if needed. ${indicatorInstructions}`,
      messages: [{ role: "user", content: JSON.stringify({ prompt, symbols, indicators }) }],
    });
    const data = parseLLMJsonObject(
      res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join(""),
    );
    if (data?.error) throw Error(String(data.error));
    const graph = graphShape.parse(data);
    const proposed = z.array(customIndicatorSchema).max(3).parse(data?.missingIndicators ?? []);
    for (const n of graph.nodes) {
      delete n.customDefinition;
      if (n.indicatorId?.startsWith("custom:"))
        n.customDefinition = [...custom,...proposed].find((d) => "custom:" + d.id === n.indicatorId);
      if (n.symbol && !symbols.includes(n.symbol))
        throw Error("Market outside selection: " + n.symbol);
    }
    orderedNodes(graph);
    if(proposed.some(d=>!graph.nodes.some(n=>n.indicatorId==="custom:"+d.id))) throw Error("Generated indicator is unused");
    await provisionIndicators(proposed,custom,strategyId);
    return NextResponse.json({ graph });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Graph generation failed" },
      { status: 422 },
    );
  }
}
