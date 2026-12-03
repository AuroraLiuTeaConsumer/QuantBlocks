import { isTimeframe, TIMEFRAME_MS } from "./types";

export const CHART_PAGE_SIZE = 2000;

/** Pages count backwards from the final candle. Input timestamps are inclusive. */
export function chartWindow(start: string, end: string, timeframe: string, page: number) {
  if (!isTimeframe(timeframe)) return null;
  const step = TIMEFRAME_MS[timeframe];
  const first = Math.floor(Date.parse(start) / step) * step;
  const last = Math.floor(Date.parse(end) / step) * step;
  if (!Number.isFinite(first + last) || last < first) return null;

  const span = CHART_PAGE_SIZE * step;
  const pages = Math.floor((last - first) / span) + 1;
  const index = Math.max(0, Math.min(pages - 1, page));
  const pageEnd = last - index * span;
  return {
    index, pages,
    start: new Date(Math.max(first, pageEnd - span + step)).toISOString(),
    end: new Date(Math.min(Date.parse(end), pageEnd + step - 1)).toISOString(),
  };
}
