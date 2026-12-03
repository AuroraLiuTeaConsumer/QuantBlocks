"use client";

import { useUITranslation } from "@/lib/i18n/I18nProvider";
import { useEffect, useRef, useState } from "react";

/**
 * Starter code. Deliberately implements RSI by hand rather than importing
 * anything: it shows the causal (backward-only) pattern the lookahead probes
 * expect, and it runs for someone with a bare Python install.
 */
export const PYTHON_TEMPLATE = `# Your strategy decides WHAT to do. The engine decides what it costs.
#
# Return one entry per bar — None, a signal dict, or a list of dicts:
#   {"action": "long",  "qty": 0.01}
#   {"action":"long","qty":1,"when_account":{"field":"equity","op":">","value":10000}}
#   {"action": "short", "qty": 0.01}
#   {"action": "close"}
#   {"action": "risk", "stop_pct": 3, "target_pct": 6}
#
# Signals are decided on the bar they sit on and FILLED AT THE NEXT BAR'S
# OPEN. Fees, slippage, stop-loss and take-profit are applied for you, so the
# numbers line up with graph strategies.
#
# Repeating an intent is safe — an open while already in a position, or a
# close while flat, is ignored. But note what that means after a stop-out:
# this template emits "long" on EVERY bar with RSI < 30, so if a stop fires
# while RSI is still low it re-enters on the next bar. The node graph instead
# fires only on the bar the condition BECOMES true, so it waits for RSI to
# leave the zone and come back. Neither is wrong; they are different
# strategies. Track the previous bar's condition yourself if you want the
# graph's behaviour (see "Edge vs level" in the reference).
#
# Only read bars[j] for j <= i. Reading ahead is checked for and reported.


def rsi(closes, period=14):
    """Wilder's RSI. Returns a list the same length as closes; None until warm."""
    out = [None] * len(closes)
    if len(closes) <= period:
        return out

    gains = losses = 0.0
    for i in range(1, period + 1):
        change = closes[i] - closes[i - 1]
        gains += max(change, 0.0)
        losses += max(-change, 0.0)
    avg_gain = gains / period
    avg_loss = losses / period

    def to_rsi(g, l):
        if l == 0:
            return 100.0
        rs = g / l
        return 100.0 - (100.0 / (1.0 + rs))

    out[period] = to_rsi(avg_gain, avg_loss)

    for i in range(period + 1, len(closes)):
        change = closes[i] - closes[i - 1]
        avg_gain = (avg_gain * (period - 1) + max(change, 0.0)) / period
        avg_loss = (avg_loss * (period - 1) + max(-change, 0.0)) / period
        out[i] = to_rsi(avg_gain, avg_loss)

    return out


def generate_signals(bars):
    closes = [b["close"] for b in bars]
    values = rsi(closes, 14)

    signals = []
    for i in range(len(bars)):
        r = values[i]
        if r is None:
            signals.append(None)
        elif r < 30:
            signals.append([
                {"action": "risk", "stop_pct": 3, "target_pct": 6},
                {"action": "long", "qty": 0.01},
            ])
        elif r > 70:
            signals.append({"action": "close"})
        else:
            signals.append(None)

    return signals
`;

type Props = {
  code: string;
  saving: boolean;
  error: string | null;
  onChange: (code: string) => void;
  onSave: () => void;
  onClose: () => void;
};

export function PythonEditorOverlay({
  code,
  saving,
  error,
  onChange,
  onSave,
  onClose,
}: Props) {
  const tr = useUITranslation();
  const taRef = useRef<HTMLTextAreaElement>(null);
  const [helpOpen, setHelpOpen] = useState(true);

  useEffect(() => {
    taRef.current?.focus();
  }, []);

  // Cmd/Ctrl+S saves; Escape closes. Escape is safe because the code lives in
  // the parent's state — closing does not discard what was typed.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        onSave();
      } else if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onSave, onClose]);

  /** Tab inserts four spaces instead of leaving the editor. */
  const handleTab = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== "Tab") return;
    e.preventDefault();
    const ta = e.currentTarget;
    const { selectionStart: start, selectionEnd: end } = ta;
    const next = code.slice(0, start) + "    " + code.slice(end);
    onChange(next);
    requestAnimationFrame(() => {
      ta.selectionStart = ta.selectionEnd = start + 4;
    });
  };

  const lines = code.split("\n").length;

  return (
    <div className="fixed inset-0 z-[1000] flex animate-fade-in flex-col bg-[var(--bg)]">
      <header className="flex h-[46px] shrink-0 items-center gap-3 border-b border-line bg-surface px-4">
        <span className="text-[16px] text-ink-2">◈</span>
        <span className="text-[14px] font-bold text-ink-1">{tr("Edit Python Strategy")}</span>
        <span className="ml-1 text-[11.5px] text-ink-3">
          {lines} {tr("lines · ⌘S saves · Esc closes")}
        </span>
        <div className="flex-1" />
        <button
          type="button"
          onClick={() => setHelpOpen((v) => !v)}
          className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-[12px] font-semibold text-ink-2 transition hover:bg-surface-alt"
        >
          {helpOpen ? tr("Hide reference") : tr("Reference")}
        </button>
        <button
          type="button"
          onClick={() => onChange(PYTHON_TEMPLATE)}
          className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-[12px] font-semibold text-ink-2 transition hover:bg-surface-alt"
        >
          {tr("Reset to template")}
        </button>
        <button
          type="button"
          onClick={onSave}
          disabled={saving}
          className="rounded-md bg-accent px-3.5 py-1.5 text-[12px] font-semibold text-ink-1 transition hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {saving ? tr("Saving…") : tr("Save")}
        </button>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md border border-line-strong bg-surface px-3.5 py-1.5 text-[12px] font-semibold text-ink-2 transition hover:bg-surface-alt"
        >
          {tr("Done")}
        </button>
      </header>

      {code.includes("def build_strategy(") && <p className="px-4 py-2 text-xs text-ink-2">{tr("Edit rule parameters in build_strategy(qb), then save to sync the graph.")}</p>}
      {error && (
        <div className="shrink-0 border-b border-loss/30 bg-loss-bg px-4 py-2 text-xs text-loss">
          {tr(error)}
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <textarea
          ref={taRef}
          value={code}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleTab}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          aria-label={tr("Python strategy source")}
          className="min-h-0 flex-1 resize-none bg-surface p-4 font-code text-[12.5px] leading-[1.55] text-ink-1 outline-none"
        />

        {helpOpen && (
          <aside className="w-[340px] shrink-0 overflow-auto border-l border-line bg-surface-alt px-4 py-3 text-[11.5px] leading-relaxed text-ink-2">
            <h3 className="mb-1.5 text-[12px] font-bold text-ink-1">{tr("The contract")}</h3>
            <p className="mb-3">
              {tr("Define")} <code className="font-code text-ink-1">generate_signals(bars)</code>{tr(". It receives every bar as a dict with")}{" "}
              <code className="font-code">time, open, high, low, close, volume</code> {tr("and must return a list of the")} <strong>{tr("same length")}</strong>.
            </p>

            <h3 className="mb-1.5 text-[12px] font-bold text-ink-1">{tr("Signals")}</h3>
            <pre className="mb-3 overflow-x-auto rounded-md border border-line bg-surface p-2 font-code text-[11px] text-ink-1">
{`None                      # do nothing
{"action": "long",  "qty": 0.01}
{"action": "short", "qty": 0.01}
{"action": "close"}
{"action": "risk", "stop_pct": 3,
                   "target_pct": 6}

# several on one bar:
[{"action": "risk", "stop_pct": 2},
 {"action": "long", "qty": 0.01}]`}
            </pre>

            <h3 className="mb-1.5 text-[12px] font-bold text-ink-1">{tr("What you don't do")}</h3>
            <p className="mb-3">
              {tr("No position tracking, no fees, no fills. An open while already in a position is ignored, as is a close while flat — so you can emit the same intent on every qualifying bar. Orders fill at the")}{" "}
              <strong>{tr("next bar's open")}</strong>{tr(", and stop/target are checked intrabar by the engine.")}
            </p>

            <h3 className="mb-1.5 text-[12px] font-bold text-ink-1">{tr("Edge vs level")}</h3>
            <p className="mb-3">
              {tr("This matters more than it sounds. Emitting on every bar the condition holds is")} <em>{tr("level")}</em> {tr("triggering: after a stop-out it re-enters immediately while the condition is still true. Node graphs are")} <em>{tr("edge")}</em> {tr("triggered — they fire only on the bar the condition becomes true, so they wait for it to reset. On one BTC test that was 63 trades versus 53. For edge behaviour, keep the previous bar's condition and fire on")}{" "}
              <code className="font-code">cond and not prev</code>.
            </p>

            <h3 className="mb-1.5 text-[12px] font-bold text-ink-1">{tr("Lookahead")}</h3>
            <p className="mb-3">
              {tr("Only read")} <code className="font-code">bars[j]</code> {tr("for")}{" "}
              <code className="font-code">j &lt;= i</code>{tr(". Each run is probed for future-reading — both explicit")}{" "}
              <code className="font-code">bars[i+1]</code> {tr("indexing and whole-series maths like")} <code className="font-code">max(all closes)</code>{tr(". It is a heuristic, not a proof: a clean result means the probes found nothing.")}
            </p>

            <h3 className="mb-1.5 text-[12px] font-bold text-ink-1">{tr("Debugging")}</h3>
            <p className="mb-3">
              <code className="font-code">print()</code> {tr("output is captured and shown under the backtest results. Imports work — numpy and pandas included, if they are installed for the interpreter running the server.")}
            </p>

            <h3 className="mb-1.5 text-[12px] font-bold text-ink-1">{tr("Paper trading")}</h3>
            <p className="mb-3">
              {tr("Works the same way. Because paper feeds bars a few at a time, your script is re-run over the trailing")} <strong>{tr("1500 bars")}</strong> {tr("each time new ones arrive, and only the new bars' signals are used — identical to a backtest for a causal strategy. A strategy needing more warmup than that will see a shorter series here.")}
            </p>

            <h3 className="mb-1.5 text-[12px] font-bold text-ink-1">{tr("Limits")}</h3>
            <p>
              {tr("Scripts are killed after 30s in a backtest, 10s per paper poll. A script that raises stops the paper session with the error rather than failing quietly.")}
            </p>
          </aside>
        )}
      </div>
    </div>
  );
}
