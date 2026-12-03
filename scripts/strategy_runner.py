"""
Run a user-authored Python strategy and emit per-bar signals.

Protocol (stdin -> stdout, both single-line JSON):

  in : {"code": "<source>", "bars": [...], "lookaheadCheck": true}
  out: {"ok": true,  "signals": [...], "stdout": "...", "warnings": [...]}
       {"ok": false, "error": "...", "traceback": "...", "stdout": "..."}

The user's module must define:

    def generate_signals(bars):
        '''bars: list of dicts, each {time, open, high, low, close, volume}.
           Return a list of the SAME length. Each item is None, a signal
           dict, or a list of signal dicts.'''

Signal dicts:

    {"action": "long",  "qty": 0.01}
    {"action": "short", "qty": 0.01}
    {"action": "close"}
    {"action": "risk", "stop_pct": 3, "target_pct": 6}

There is no edge-triggering here: an open while already in a position, or a
close while flat, is ignored downstream. Emitting the same intent on every
qualifying bar is fine and is usually the simplest thing to write.

Signals are decided from the bar they sit on and filled at the NEXT bar's
open by the TypeScript engine, which also applies fees, slippage, stop-loss
and take-profit. This script never sees money.

Deliberately kept to the standard library and Python 3.8 syntax; the user's
own code may import anything the interpreter has (numpy, pandas, ...).
"""

import os
import runpy
import io
import json
import sys
import traceback
from contextlib import redirect_stdout

# Lookahead probes run on at most this many trailing bars. Lookahead is a
# property of the code, not of how much history you feed it, so probing a
# short window keeps the check cheap on multi-year backtests.
PROBE_WINDOW = 300

# Truncation lengths for the "explicit next-bar indexing" probe.
PROBE_TRIMS = (1, 2, 3, 20)

# Tail scaling for the "reads the whole series" probe.
PROBE_SCALE = 1.07

INDICATORS = []
calculator = runpy.run_path(os.path.join(os.path.dirname(__file__), "indicator_runtime.py"))["calculator"]

VALID_ACTIONS = ("long", "short", "close", "risk")


def _fail(message, tb=None, captured=""):
    json.dump(
        {"ok": False, "error": message, "traceback": tb, "stdout": captured},
        sys.stdout,
    )
    sys.stdout.write("\n")
    sys.stdout.flush()
    sys.exit(0)


def _load_strategy(code):
    """Exec the user's source in a fresh namespace and hand back its callable."""
    namespace = {"__name__": "user_strategy", "indicator": calculator(INDICATORS)}
    exec(compile(code, "<strategy>", "exec"), namespace)  # noqa: S102
    fn = namespace.get("generate_signals")
    if fn is None:
        raise ValueError(
            "Your code must define generate_signals(bars). "
            "Nothing by that name was found."
        )
    if not callable(fn):
        raise ValueError("generate_signals must be a function.")
    return fn


def _normalize_signal(raw, index):
    """Validate one signal dict and return it in canonical form."""
    if not isinstance(raw, dict):
        raise ValueError(
            "bar {}: expected a signal dict, got {}".format(index, type(raw).__name__)
        )

    action = raw.get("action")
    if action not in VALID_ACTIONS:
        raise ValueError(
            "bar {}: action must be one of {}, got {!r}".format(
                index, ", ".join(VALID_ACTIONS), action
            )
        )

    out = {"action": action}
    if "when_account" in raw:
        # Evaluated by the fill engine with the actual ledger on this bar.
        out["when_account"] = raw["when_account"]
        if not isinstance(out["when_account"], dict):
            raise ValueError("when_account must be an account comparison")

    if action in ("long", "short"):
        if "equity_fraction" in raw:
            fraction = raw["equity_fraction"]
            if "qty" in raw or isinstance(fraction, bool) or not isinstance(fraction, (int, float)) or not 0 <= fraction <= 1:
                raise ValueError("Supply either qty or equity_fraction in [0, 1]")
            out["equity_fraction"] = float(fraction)
            return out
        qty = raw.get("qty")
        if not isinstance(qty, (int, float)) or isinstance(qty, bool) or qty <= 0:
            raise ValueError(
                "bar {}: '{}' needs a positive numeric qty".format(index, action)
            )
        out["qty"] = float(qty)

    if action == "risk":
        stop = raw.get("stop_pct")
        target = raw.get("target_pct")
        if stop is None and target is None:
            raise ValueError(
                "bar {}: 'risk' needs stop_pct, target_pct, or both".format(index)
            )
        for name, value in (("stop_pct", stop), ("target_pct", target)):
            if value is None:
                continue
            if not isinstance(value, (int, float)) or isinstance(value, bool) or value <= 0:
                raise ValueError(
                    "bar {}: {} must be a positive number (percent)".format(index, name)
                )
            out[name] = float(value)

    return out


def _normalize(result, expected_len):
    """Coerce the user's return value into a list of lists of signals."""
    if result is None:
        raise ValueError(
            "generate_signals returned None. Return a list with one entry per bar."
        )
    try:
        result = list(result)
    except TypeError:
        raise ValueError(
            "generate_signals must return a list, got {}".format(type(result).__name__)
        )
    if len(result) != expected_len:
        raise ValueError(
            "generate_signals returned {} items for {} bars — the lists must "
            "line up one-to-one.".format(len(result), expected_len)
        )

    out = []
    for i, item in enumerate(result):
        if item is None:
            out.append([])
        elif isinstance(item, dict):
            out.append([_normalize_signal(item, i)])
        elif isinstance(item, (list, tuple)):
            out.append([_normalize_signal(s, i) for s in item])
        else:
            raise ValueError(
                "bar {}: expected None, a dict, or a list of dicts — got {}".format(
                    i, type(item).__name__
                )
            )
    return out


def _probe_window(bars):
    return bars[-PROBE_WINDOW:] if len(bars) > PROBE_WINDOW else list(bars)


def _whole_series_probe(fn, window, ref):
    """
    Scale every price from the midpoint onward and re-run.

    Signals before the midpoint read only bars that did not move, so a
    backward-looking strategy returns exactly what it did before. Any change
    means the early bars were influenced by later ones — the signature of a
    whole-series calculation (normalising by the full max, fitting a model on
    all the data, a non-causal filter). This is the dangerous kind, because
    nothing in the code looks obviously wrong.
    """
    n = len(window)
    split = n // 2
    perturbed = []
    for idx, bar in enumerate(window):
        copy = dict(bar)
        if idx >= split:
            for key in ("open", "high", "low", "close"):
                if isinstance(copy.get(key), (int, float)):
                    copy[key] = copy[key] * PROBE_SCALE
        perturbed.append(copy)

    try:
        alt = _normalize(fn(perturbed), n)
    except Exception:
        return None

    for i in range(split):
        if alt[i] != ref[i]:
            return (
                "Lookahead detected: changing prices in the second half of the "
                "series changed the signal on bar {} in the first half. Your "
                "strategy is deriving early signals from later bars — usually a "
                "calculation over the whole series rather than a rolling one. "
                "Results from it are not trustworthy.".format(i)
            )
    return None


def _truncation_probe(fn, window, ref):
    """
    Drop a few bars off the end and re-run.

    Catches the explicit form — indexing `bars[i + 1]` and friends — which
    only shows up right at the boundary, so several trim lengths are tried.
    """
    n = len(window)
    for trim in PROBE_TRIMS:
        m = n - trim
        if m < 5:
            continue
        try:
            short = _normalize(fn(window[:m]), m)
        except Exception:
            # A strategy that cannot handle a shorter series is not
            # necessarily peeking; skip this trim.
            continue
        for i in range(m):
            if short[i] != ref[i]:
                return (
                    "Lookahead detected: with the last {} bar(s) removed, the "
                    "signal on bar {} changes. Your strategy is reading bars "
                    "that had not happened yet — check for indexing past the "
                    "current bar. Results from it are not trustworthy."
                    .format(trim, i)
                )
    return None


def _lookahead_warning(fn, bars):
    """
    Heuristic, not a proof. It catches the two common ways a strategy ends up
    using the future; it cannot catch every one. A clean result means the
    probes found nothing, not that the strategy is causal.
    """
    window = _probe_window(bars)
    if len(window) < 30:
        return None
    try:
        ref = _normalize(fn(window), len(window))
    except Exception:
        return None

    return _whole_series_probe(fn, window, ref) or _truncation_probe(fn, window, ref)


def main():
    try:
        payload = json.load(sys.stdin)
    except Exception as exc:
        _fail("Could not read input: {}".format(exc))

    global INDICATORS
    INDICATORS = payload.get("indicators", [])
    code = payload.get("code") or ""
    bars = payload.get("bars") or []
    want_lookahead_check = bool(payload.get("lookaheadCheck", True))

    if not code.strip():
        _fail("No Python code to run.")
    if not bars:
        _fail("No bars supplied.")

    captured = io.StringIO()
    warnings = []

    try:
        with redirect_stdout(captured):
            fn = _load_strategy(code)
            signals = _normalize(fn(bars), len(bars))
            if want_lookahead_check:
                warning = _lookahead_warning(fn, bars)
                if warning:
                    warnings.append(warning)
    except Exception as exc:
        _fail(
            "{}: {}".format(type(exc).__name__, exc),
            tb=traceback.format_exc(limit=12),
            captured=captured.getvalue(),
        )

    json.dump(
        {
            "ok": True,
            "signals": signals,
            "stdout": captured.getvalue(),
            "warnings": warnings,
        },
        sys.stdout,
    )
    sys.stdout.write("\n")
    sys.stdout.flush()


if __name__ == "__main__":
    main()
