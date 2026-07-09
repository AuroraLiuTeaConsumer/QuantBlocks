---
name: lightweight-charts-crosshair-null
description: lightweight-charts v5 setCrosshairPosition throws "Value is null" from internal ensureNotNull, not from JS-level null args
metadata:
  type: project
---

`ISeriesApi`/`IChartApi.setCrosshairPosition(price, time, series)` in lightweight-charts v5.1.0 throws `Error: "Value is null"` from its internal `ensureNotNull` (minified `a()`), NOT because the JS arguments are null.

Two internal null sources in `setAndSaveSyntheticPosition` (`zd`):
- the target series' **firstValue** is null — series has no data yet (empty data array, or mid `setData([])`)
- **timePointToIndex(time)** is null — the passed `time` isn't present on the target pane's time scale

**Why:** crosshair-sync effects (e.g. TwoPaneChart.tsx `subscribeCrosshairMove`) pass a valid chart/series/time but the target pane's series may be empty or on a different time domain, so a plain `if (series && time)` guard does not prevent the throw.

**How to apply:** wrap `setCrosshairPosition` in try/catch (this codebase already does the same for `setVisibleRange` "between setData([]) and next update"). Also use try/**finally** to reset any `isSyncingRef`-style sync-guard flag — an uncaught throw between setting the flag true and false permanently wedges range/crosshair sync. Related: [[project_paper-snapshot-type-divergence]].
