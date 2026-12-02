import { Suspense } from "react";
import { UiText } from "@/lib/i18n/I18nProvider";
import { MarketsView } from "./MarketsView";
import { DataCoverage } from "./DataCoverage";

export const dynamic = "force-dynamic";

/** Markets: live watchlist plus the stored-history coverage (formerly /market-data). */
export default function MarketsPage() {
  return (
    <MarketsView
      coverage={
        <Suspense fallback={<p className="rounded-lg bg-surface p-8 text-center text-[12.5px] text-ink-3"><UiText text="Reading stored coverage…" /></p>}>
          <DataCoverage />
        </Suspense>
      }
    />
  );
}
