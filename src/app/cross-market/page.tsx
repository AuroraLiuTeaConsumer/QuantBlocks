import { redirect } from "next/navigation";

/** Legacy entry point: all strategies now live in one workspace. */
export default function CrossMarketPage() {
  redirect("/strategies");
}
