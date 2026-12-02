import { customSeries } from "@/lib/indicators/custom-series";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { universeSchema } from "@/lib/strategy/cross-market/config";
import { loadStoredUniverse } from "@/lib/market-data/universe";
import { getTimescaleRepo } from "@/lib/market-data/storage/timescale.repo";
import { resolveStrategyBars } from "@/lib/market-data/strategy-bars";
import { TIMEFRAME_MS } from "@/lib/market-data/types";
import { indicatorRegistry } from "@/lib/indicators/registry";
import { paneFor, colorFor, seriesTypeFor } from "@/lib/indicators/display";
import { customIndicatorsSchema } from "@/lib/indicators/custom-schema";
import type { IndicatorSeriesGroup } from "../indicators/route";
const schema = z.object({
  symbol: z.string().max(150).optional(),
  universe: universeSchema.optional(),
  builtins: z.array(z.string()).max(12).default(["sma", "rsi"]),
  customIndicators: customIndicatorsSchema.optional(),
});
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const body = schema.parse(await req.json());
    const strategy = await prisma.strategy.findFirst({
      where: { id: (await params).id, deletedAt: null },
    });
    if (!strategy) return NextResponse.json({ error: "Strategy not found" }, { status: 404 });
    let bars: {
      time: number;
      open: number;
      high: number;
      low: number;
      close: number;
      volume?: number;
    }[] = [];
    let symbols = [strategy.instrument],
      symbol = strategy.instrument,
      source = "",
      timeframe = strategy.timeframe;
    if (strategy.language === "cross_market") {
      const u = universeSchema.parse(body.universe ?? strategy.universe);
      const stored = (await loadStoredUniverse(u)).slice(0, u.maxSymbols);
      symbols = stored.map((s) => s.symbol);
      symbol = body.symbol && symbols.includes(body.symbol) ? body.symbol : symbols[0];
      timeframe = u.timeframe;
      const selected = stored.find((s) => s.symbol === symbol);
      if (selected) {
        const end = Math.min(
          selected.lastBar.getTime() + TIMEFRAME_MS[u.timeframe],
          Math.floor(Date.now() / TIMEFRAME_MS[u.timeframe]) * TIMEFRAME_MS[u.timeframe],
        );
        const rows = await getTimescaleRepo().queryCandles({
          exchange: u.exchange,
          symbol,
          timeframe: u.timeframe,
          startTime: new Date(end - 500 * TIMEFRAME_MS[u.timeframe]),
          endTime: new Date(end),
          limit: 500,
        });
        bars = rows.map((b) => ({
          time: b.openTime.getTime() / 1000,
          open: b.open,
          high: b.high,
          low: b.low,
          close: b.close,
          volume: b.volume,
        }));
      }
      source = "Stored candles · latest 500 closed slots";
    } else {
      const resolved = await resolveStrategyBars(strategy, { timeframe, limit: 500 });
      bars = resolved.bars;
      source = resolved.source;
    }
    const groups: IndicatorSeriesGroup[] = [];
    const warnings: string[] = [];
    for (const id of body.builtins) {
      const def = indicatorRegistry.get(id);
      if (!def) throw new Error("Unknown built-in indicator: " + id);
      const config = Object.fromEntries(def.parameters.map((p) => [p.name, p.default]));
      let state = def.createState(config);
      const rows = bars.map((b) => {
        const result = def.step({ bar: { ...b, timeSec: b.time }, params: config, state });
        state = result.nextState;
        return result.outputs;
      });
      groups.push({
        nodeId: id,
        indicatorId: id,
        name: def.name,
        category: def.category,
        pane: paneFor(def),
        fields: def.outputs.map((f, i) => ({
          seriesId: `${id}:${f.name}`,
          fieldName: f.name,
          label: f.label,
          seriesType: seriesTypeFor(def, f),
          color: colorFor(def, f, i),
          values: rows.map((r) => r[f.name]),
        })),
      });
    }
    const custom = customIndicatorsSchema.parse(
      body.customIndicators ?? strategy.customIndicators ?? [],
    );
    if (custom.length && bars.length) {
      try {
        groups.push(
          ...(await customSeries(
            custom,
            bars,
            TIMEFRAME_MS[timeframe as keyof typeof TIMEFRAME_MS],
          )),
        );
      } catch (e) {
        warnings.push(e instanceof Error ? e.message : "Custom indicator execution failed");
      }
    }
    return NextResponse.json({
      bars,
      symbols,
      symbol,
      timeframe,
      source,
      indicators: groups,
      warnings,
    });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Chart load failed" },
      { status: 422 },
    );
  }
}
