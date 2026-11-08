# Code Review / Debugger Memory — QuantBlocks

- [Duplicate QualityReport types](project_quality-report-duplication.md) — two structurally-identical QualityReport interfaces exist; assignments compile by structural typing only.
- [Backtest dataQuality two paths](project_backtest-dataquality-paths.md) — dataQuality populated from two non-identical sources (cached full-window check vs per-page ingest aggregate).
- [Paper replay barCursor boundary](project_paper-replay-barcursor-boundary.md) — chart seed (exclusive <barCursor) and live replay (start=barCursor+1ms) leave a one-bar gap at the seam.
- [AI Builder status round-trip](project_ai-builder-status-roundtrip.md) — client-only conversation statuses (e.g. "revising") get clobbered each turn by the server's narrow status set.
- [Draft<->Graph round-trip lossy](project_draft-graph-roundtrip-lossy.md) — intentional losses (entry/confirm merge, NOT skip) vs real risks (compare input ordering, fabricated SMA20).
- [validate-draft warning duplication](project_validate-draft-warning-duplication.md) — structural warnings seeded from draft.warnings + pushed undeduped; no-risk warning ignores exitConditions.
- [graph-to-draft lossy traversal](project_graph-to-draft-lossy-traversal.md) — importer: order-dependent compare source, dropped series thresholds, AND/OR flattened, multi set_risk overwritten.
- [Phase D round-trip naming](project_phase-d-roundtrip-naming.md) — display-name written back can't re-map (prev_hl), price field dropped; engine itself is round-trip-safe.
- [LLM-JSON parsing](project_llm-json-parsing.md) — "non-JSON output" has TWO causes: fence/preamble (parser) AND truncation (max_tokens too low, stop_reason=max_tokens).
- [Generate Graph button gating](project_generate-graph-button-gating.md) — canGenerate must gate on isDraftReady alone, not the LLM's nextAction hint (revision-mode never enabled).
- [Paper advance concurrency](project_paper-advance-concurrency.md) — advanceSession optimistic-lock + cursor pre-filter contract; regression risks when refactoring the poll path.
- [Paper snapshot type divergence](project_paper-snapshot-type-divergence.md) — engine SessionSnapshot (no lastBar) vs PaperTradingPanel local type; SSE path casts across them, drops candles.
- [lightweight-charts crosshair null](project_lightweight-charts-crosshair-null.md) — setCrosshairPosition throws "Value is null" internally (empty series firstValue / time off scale); wrap in try/finally.
- [Replay pump live-edge](project_replay-pump-liveedge.md) — accelerated replay pump; replayUntil frozen at session start, catch-up nulls replay fields then hands off to live WS bars.
- [Bars route ranged truncation](project_bars-route-ranged-truncation.md) — queryCandles ASC+LIMIT drops NEWEST candles; ranged chart queries must use in-DB time_bucket aggregation.
- [MultiPaneChart memo contract](project_multipanechart-memo-contract.md) — effects key on priceOverlays/indicatorPanes identity; consumers MUST useMemo derived chart props or the chart rebuilds every render.
