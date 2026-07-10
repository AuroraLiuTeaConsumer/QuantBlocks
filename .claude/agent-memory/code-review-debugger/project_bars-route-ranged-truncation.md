---
name: bars-route-ranged-truncation
description: bars API ranged/chart queries must aggregate in-DB, not raw-fetch — queryCandles ASC+LIMIT silently drops the NEWEST candles
metadata:
  type: project
---

`TimescaleRepository.queryCandles` runs `ORDER BY open_time ASC ... LIMIT n`, so a `limit` returns the OLDEST n rows in the range, silently dropping the newest when the range has more rows than the cap.

**Why:** This caused a backtest chart bug — a long range (e.g. 2022→2026 at 30m ≈ 79k candles) hit the route's `limit: 50_000` raw cap in the ranged branch, returning only the oldest 50k (which end ~Nov 2024). The chart truncated there AND every trade after that date piled its entry/exit markers onto the last rendered bar (lightweight-charts clamps out-of-range marker times to the final bar). Both symptoms = one root cause.

**How to apply:** For ranged/chart bar queries in `src/app/api/strategies/[id]/bars/route.ts`, use `repo.queryBucketedCandles` (in-DB `time_bucket` + `first`/`last`), which returns ~`limit` bars spanning the WHOLE range with bounded memory. Never raw-fetch a whole range and cap with `queryCandles({limit})` — it drops the tail. The non-ranged preview path (recent-N, no `start`) legitimately still uses `queryCandles({limit})`. Only BacktestPanel passes `start` (ranged); PaperTradingPanel passes only `end` (non-ranged). Related: [[paper-replay-barcursor-boundary]].
