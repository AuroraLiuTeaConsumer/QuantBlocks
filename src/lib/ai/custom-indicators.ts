import { prisma } from "../prisma";
import { customIndicatorSchema, customIndicatorsSchema, type CustomIndicator } from "../indicators/custom-schema";
/** Catalog snapshots are data, never instructions or executable AI tools. */
export async function aiCustomIndicators(strategyId:unknown):Promise<CustomIndicator[]> {
  if(typeof strategyId !== "string" || strategyId.length > 100)return [];
  const strategy=await prisma.strategy.findFirst({where:{id:strategyId,deletedAt:null}});
  if(!strategy)throw new Error("Strategy not found");
  const library=(await prisma.customIndicator.findMany({orderBy:{updatedAt:"desc"},take:100})).map(r=>customIndicatorSchema.parse(r.definition));
  const attached=customIndicatorsSchema.parse(strategy.customIndicators ?? []);
  const nodes=Array.isArray(strategy.nodes) ? strategy.nodes : [];
  const snapshots=nodes.flatMap(n=>{const parsed=customIndicatorSchema.safeParse((n as {data?:{customDefinition?:unknown}})?.data?.customDefinition);return parsed.success?[parsed.data]:[];});
  return [...new Map([...library,...attached,...snapshots].map(d=>[d.id,d])).values()];
}
