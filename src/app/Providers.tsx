"use client";

import { I18nProvider } from "@/lib/i18n/I18nProvider";
import { NewStrategyProvider } from "@/components/new-strategy/NewStrategyProvider";
import type { ReactNode } from "react";

/**
 * Root client-side provider tree.
 * Wrap `<body>` children here so layout.tsx stays a server component.
 */
export function Providers({ children }: { children: ReactNode }) {
  return (
    <I18nProvider>
      <NewStrategyProvider>{children}</NewStrategyProvider>
    </I18nProvider>
  );
}
