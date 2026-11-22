import { prisma } from "@/lib/prisma";
import { GlobalNav } from "@/components/nav/GlobalNav";
import {
  CrossMarketWorkspace,
  type ExistingStrategy,
} from "@/components/cross-market/CrossMarketWorkspace";

export const dynamic = "force-dynamic";

/**
 * Cross-market research page.
 *
 * Cross-sectional strategies get their own surface rather than the strategy
 * workspace: that page is built around one instrument — one chart, one graph,
 * one paper session — and a strategy that holds 200 instruments at once has
 * nothing to put in it.
 */
export default async function CrossMarketPage() {
  let existing: ExistingStrategy[] = [];

  try {
    const rows = await prisma.strategy.findMany({
      where: { language: "cross_market", deletedAt: null },
      orderBy: { updatedAt: "desc" },
      select: {
        id: true,
        name: true,
        crossMarketKind: true,
        params: true,
        universe: true,
      },
    });
    existing = rows as ExistingStrategy[];
  } catch {
    // The page is still usable with no saved strategies — the form creates one
    // on the first run — so a database hiccup here should not blank it.
  }

  return (
    <div className="min-h-screen bg-canvas">
      <GlobalNav active="cross-market" />
      <CrossMarketWorkspace existing={existing} />
    </div>
  );
}
