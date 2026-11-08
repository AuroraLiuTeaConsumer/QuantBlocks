---
name: multipanechart-memo-contract
description: MultiPaneChart effects key on priceOverlays/indicatorPanes identity — consumers MUST memoize derived chart props
metadata:
  type: project
---

MultiPaneChart (src/components/strategy/MultiPaneChart.tsx) lists `priceOverlays` and `indicatorPanes` in its effect dependency arrays: the streaming effect `[streaming, priceOverlays, indicatorPanes, mode]` and the static main effect `[bars, equity, ..., priceOverlays, indicatorPanes]`.

**Why:** These props are arrays built by each parent's `deriveChartProps(indicators, activeIds)` helper, which returns fresh array references on every call. If a consumer calls it inline in render, the effect re-runs on every parent re-render. In streaming/paper mode that tears down and rebuilds every indicator pane each poll tick (wipes live-streamed points, flickers, leaked timescale subscriptions); in static/backtest mode it recreates the whole chart and drops zoom/crosshair.

**How to apply:** Any component rendering MultiPaneChart must wrap the derived `{ priceOverlays, indicatorPanes }` in `useMemo(..., [indicators, activeIndicatorIds])`. BacktestPanel and PaperTradingPanel were fixed this way during the Phase 1 indicator-panes review (2026-07-10). When reviewing a new MultiPaneChart consumer, verify this memoization exists. Related: the streaming effect must also unsubscribe the timescale handlers it adds to the long-lived top/equity charts. See [[lightweight-charts-crosshair-null]].
