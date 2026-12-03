"use client";

import { useSyncExternalStore } from "react";

/** Phones and narrow tablets in portrait: below Tailwind's `md` breakpoint. */
export const MOBILE_QUERY = "(max-width: 767px)";

function subscribe(onChange: () => void) {
  const mq = window.matchMedia(MOBILE_QUERY);
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}

/**
 * True on phone-sized screens. The server (and the hydration pass) assume
 * desktop; React re-renders right after hydration if the screen is narrow, so
 * there is no hydration mismatch.
 */
export function useIsMobile() {
  return useSyncExternalStore(subscribe, () => window.matchMedia(MOBILE_QUERY).matches, () => false);
}

/** Event the mobile tab bar's ✦ button fires on a strategy page to open its AI builder. */
export const OPEN_AI_EVENT = "qb:open-ai";
