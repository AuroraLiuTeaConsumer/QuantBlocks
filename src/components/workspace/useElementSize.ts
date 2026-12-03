"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * Tracks an element's content box size (for charts that need explicit pixel
 * heights). `ref` is a callback ref, so it follows the element when it is
 * remounted, e.g. when the phone layout swaps tabs.
 */
export function useElementSize<T extends HTMLElement>() {
  const [el, setEl] = useState<T | null>(null);
  const ref = useCallback((node: T | null) => setEl(node), []);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setSize((s) => (Math.abs(s.width - width) < 1 && Math.abs(s.height - height) < 1 ? s : { width, height }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return { ref, ...size };
}
