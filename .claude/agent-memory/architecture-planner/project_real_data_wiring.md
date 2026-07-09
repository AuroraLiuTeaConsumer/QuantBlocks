---
name: real-data-wiring
description: Decisions for replacing UI mock/placeholder data with real backend (portfolio, strategy classification, instrument-on-create, i18n) — 2026-06/07
metadata:
  type: project
---

Wiring the redesigned UI to real data, finishing TODO.md except two carve-outs. See [[ui-redesign-2026-06]].

**Scope carve-outs (user, 2026-06-30):** leave live-capital launching and multi-symbol market data (Markets ticker page, funding, non-BTC ingestion) as-is. Only BTC is ingested. Everything else in TODO.md is in scope.

**Strategy classification (derived, not stored):**
- launched = has a PaperSession with status="running"
- testing  = no running session but has a completed BacktestRun OR a stopped PaperSession
- draft    = no runs at all
Portfolio home shows launched + testing tables; drafts excluded there. Strategies page Testing tab shows testing+draft (draft keeps its badge).

**Per-strategy metrics sources:**
- launched: from the running PaperSession via toSnapshot()/computePaperMetrics. allocated = engineState.initialEquity (INITIAL_EQUITY=10000). equity/realizedPnl live on the row. pnl = equity - allocated; roi = pnl/allocated*100.
- testing: from latest completed BacktestRun.metrics (BacktestMetrics JSON) or a stopped session.
- **winRate scale gotcha:** metrics.winRate is a 0-1 fraction; StratTable/portfolio render whole numbers — API must ×100. maxDrawdownPct/totalReturnPct are already percents.
- sparkline: backtest from log.equityCurve downsampled to 24 pts; paper best-effort from PaperTrade cumulative pnl; empty array => flat.

**Portfolio aggregates:** computed client-side in src/app/page.tsx by summing enriched launched rows (already does this with mock). No separate /api/portfolio/summary — single source of truth is the enriched GET /api/strategies.

**Portfolio equity time-series (Account Value/PnL chart):** the one weak-data area — no stored portfolio equity history. Approach: GET /api/portfolio/equity?window builds a realized-equity step curve per launched session from PaperTrade cumsum, bucketed and summed. Explicitly realized-PnL-based approximation.

**i18n decision:** NO next-intl (not installed; its App-Router model wants /en /fr route segments + server components, but every page here is "use client" with a localStorage qb_lang switch already). Use a lightweight client Context provider + useT() hook + en/fr/zh dictionaries. Wrap children in layout via a client provider; GlobalNav consumes context instead of local state; sets <html lang>.

**Instrument-on-create:** POST /api/strategies currently hard-codes instrument:"BTC-PERP". Accept+validate `instrument` against INSTRUMENT_MAP (resolveInstrument !== null), default BTC-PERP. Markets "+ Strategy" passes ?instrument=<SYM>-PERP; Strategies create form reads the query param and offers INSTRUMENT_MAP keys. Non-BTC will auto-ingest on first backtest/paper run (existing behavior).
</content>
</invoke>
<invoke name="Read">
<parameter name="file_path">/Users/liuhaiyang/Borealis studio/Projects/QuantBlocks/.claude/agent-memory/architecture-planner/MEMORY.md