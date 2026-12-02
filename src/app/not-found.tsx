import Link from "next/link";
import { UiText } from "@/lib/i18n/I18nProvider";

export default function NotFound() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4">
      <h1 className="text-xl font-bold">404 · <UiText text="Page not found" /></h1>
      <Link className="text-accent-ink" href="/strategies"><UiText text="Back to strategies" /></Link>
    </main>
  );
}
