"use client";

import { useCallback, useSyncExternalStore } from "react";
import { DEFAULT_PREFS, parsePrefs, type ChartPrefs } from "@/lib/chart/display-indicators";

/** Per-browser chart preferences, shared by every strategy and chart. */
const KEY = "qb:chartPrefs";
const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cached: ChartPrefs = DEFAULT_PREFS;

function read(): ChartPrefs {
  let raw: string | null = null;
  try { raw = localStorage.getItem(KEY); } catch { /* storage blocked */ }
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cached = parsePrefs(raw);
  }
  return cached;
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  const onStorage = (e: StorageEvent) => { if (e.key === KEY) fn(); };
  window.addEventListener("storage", onStorage);
  return () => { listeners.delete(fn); window.removeEventListener("storage", onStorage); };
}

export function useChartPrefs(): [ChartPrefs, (update: (p: ChartPrefs) => ChartPrefs) => void] {
  const prefs = useSyncExternalStore(subscribe, read, () => DEFAULT_PREFS);
  const update = useCallback((fn: (p: ChartPrefs) => ChartPrefs) => {
    const next = fn(read());
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* storage blocked: keep in memory */ }
    cachedRaw = undefined;
    cached = next;
    try { cachedRaw = localStorage.getItem(KEY); } catch { cachedRaw = null; }
    for (const l of listeners) l();
  }, []);
  return [prefs, update];
}
