"use client";

import { I18nProvider } from "@/lib/i18n/I18nProvider";
import type { ReactNode } from "react";

/**
 * Root client-side provider tree.
 * Wrap `<body>` children here so layout.tsx stays a server component.
 */
export function Providers({ children }: { children: ReactNode }) {
  return <I18nProvider>{children}</I18nProvider>;
}
