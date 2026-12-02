import { redirect } from "next/navigation";

/** The coverage dashboard now lives on Markets → Data coverage. */
export default function MarketDataPage() {
  redirect("/markets?tab=coverage");
}
