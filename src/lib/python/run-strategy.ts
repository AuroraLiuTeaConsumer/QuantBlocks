import {accountPredicate,type AccountPredicate} from "../strategy/account-rules";
/**
 * Run a user-authored Python strategy and turn its output into engine actions.
 *
 * The Python side only ever decides *intent* — open long, close, arm a stop.
 * Fills, fees, slippage, stop-loss/take-profit and every metric stay in the
 * TypeScript engine, so a Python strategy and a graph strategy are scored by
 * exactly the same code and their results are comparable.
 *
 * ── Security ──────────────────────────────────────────────────────────────
 * This executes arbitrary code on the machine running the server. That is
 * fine for local research — it is no more dangerous than the user running
 * `python my_strategy.py` themselves — and unacceptable on any shared or
 * deployed instance, where it is straightforward remote code execution.
 * It is therefore OFF unless QUANTBLOCKS_ENABLE_PYTHON=1 is set explicitly,
 * and it refuses to run when NODE_ENV is "production".
 */

import type { CustomIndicator } from "@/lib/indicators/custom-schema";
import { spawn } from "node:child_process";
import path from "node:path";
import {isolatedJob} from "./isolated";
import type { Action } from "@/lib/strategy/engine";
import type { Candle } from "@/lib/backtest/backtest";

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

/** Wall-clock budget for the user's script, including the lookahead probes. */
const DEFAULT_TIMEOUT_MS = 30_000;

/** Guard against a runaway script filling memory with stdout. */
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

const RUNNER = path.join(process.cwd(), "scripts", "strategy_runner.py");

export function pythonInterpreter(): string {
  return process.env.QUANTBLOCKS_PYTHON || "python3";
}

export function pythonEnabled(): boolean {
  return !!process.env.QB_PYTHON_SOCKET || (
    process.env.QUANTBLOCKS_ENABLE_PYTHON === "1" &&
    process.env.NODE_ENV !== "production"
  );
}

export class PythonDisabledError extends Error {
  constructor() {
    super(
      "Python strategies are disabled. They execute arbitrary code on the " +
        "server, so they are opt-in: set QUANTBLOCKS_ENABLE_PYTHON=1 in .env " +
        "and restart the dev server. They are refused outright in production.",
    );
    this.name = "PythonDisabledError";
  }
}

export class PythonStrategyError extends Error {
  constructor(
    message: string,
    readonly traceback?: string,
    readonly stdout?: string,
  ) {
    super(message);
    this.name = "PythonStrategyError";
  }
}

// ---------------------------------------------------------------------------
// Wire types
// ---------------------------------------------------------------------------

type PySignal = {when_account?:AccountPredicate} & (
  | { action: "long" | "short"; qty: number }
  | { action: "long" | "short"; equity_fraction: number }
  | { action: "close" }
  | { action: "risk"; stop_pct?: number; target_pct?: number });

type RunnerResponse =
  | { ok: true; signals: PySignal[][]; stdout: string; warnings: string[] }
  | { ok: false; error: string; traceback?: string | null; stdout?: string };

export interface PythonRunResult {
  /** One entry per candle: the orders decided on that bar. */
  actions: Action[][];
  /** Anything the script printed, surfaced so users can debug with print(). */
  stdout: string;
  /** Lookahead findings and similar advisories. */
  warnings: string[];
}

// ---------------------------------------------------------------------------
// Mapping
// ---------------------------------------------------------------------------

/** Python signal → engine Action. Node id is cosmetic; it labels the trade. */
function toAction(sig: PySignal): Action | null {
  const guard=sig.when_account?{whenAccount:accountPredicate.parse(sig.when_account)}:{};
  switch (sig.action) {
    case "long":
    case "short":
      return {
        type: "OPEN",
        side: sig.action === "long" ? "long" : "short",
        ...("equity_fraction" in sig ? { qtyType: "fullEquity" as const, equityFraction: sig.equity_fraction } : { qty: sig.qty }),
        sourceNodeId: "python", ...guard,
      };
    case "close":
      return {
        type: "CLOSE",
        reason: "signal",
        sourceNodeId: "python", ...guard,
        exitPrice: 0, // set by the engine at fill time
      };
    case "risk":
      return {
        type: "SET_RISK",
        slPct: sig.stop_pct,
        tpPct: sig.target_pct,
        sourceNodeId: "python", ...guard,
      };
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

export interface RunPythonOptions {
  indicators?: CustomIndicator[];
  timeoutMs?: number;
  /** Run the lookahead probes. Costs a few extra passes over a short window. */
  lookaheadCheck?: boolean;
}

/**
 * Execute `code` against `candles` and return per-bar engine actions.
 *
 * @throws PythonDisabledError when the feature flag is off.
 * @throws PythonStrategyError for anything the user can fix: a syntax error,
 *         an exception in their code, a malformed return value, a timeout, or
 *         a missing interpreter.
 */
export async function runPythonStrategy(
  code: string,
  candles: Candle[],
  opts: RunPythonOptions = {},
): Promise<PythonRunResult> {
  if (!pythonEnabled()) throw new PythonDisabledError();

  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const payload = JSON.stringify({
    code,
    indicators: opts.indicators ?? [],
    // The script sees plain OHLCV dicts; no engine or position state. Keeping
    // the surface this small is what lets the TS side own all the accounting.
    bars: candles.map((c) => ({
      time: c.time,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
    })),
    lookaheadCheck: opts.lookaheadCheck ?? true,
  });

  const raw = await execRunner(payload, timeoutMs);

  let parsed: RunnerResponse;
  try {
    parsed = JSON.parse(raw) as RunnerResponse;
  } catch {
    throw new PythonStrategyError(
      "The strategy runner returned output that was not valid JSON. This " +
        "usually means the script crashed outside the handler.",
      raw.slice(0, 4000),
    );
  }

  if (!parsed.ok) {
    throw new PythonStrategyError(
      parsed.error,
      parsed.traceback ?? undefined,
      parsed.stdout,
    );
  }

  if (parsed.signals.length !== candles.length) {
    throw new PythonStrategyError(
      `Expected ${candles.length} signal entries, got ${parsed.signals.length}.`,
    );
  }

  return {
    actions: parsed.signals.map((perBar) =>
      perBar.map(toAction).filter((a): a is Action => a !== null),
    ),
    stdout: parsed.stdout ?? "",
    warnings: parsed.warnings ?? [],
  };
}

export function execRunner(payload: string, timeoutMs: number, runner = RUNNER, args: string[] = []): Promise<string> {
  const socket=process.env.QB_PYTHON_SOCKET;
  if(socket && (runner===RUNNER || path.basename(runner)==="research_runner.py"))return isolatedJob(socket,runner===RUNNER?"strategy":"research",payload,timeoutMs);
  return new Promise((resolve, reject) => {
    // -I isolates the interpreter: no user site-packages, no cwd on sys.path,
    // no PYTHON* env influence. Installed libraries (numpy, pandas) still
    // import normally; a stray module next to the project does not.
    const child = spawn(pythonInterpreter(), ["-I", runner, ...args], {
      stdio: ["pipe", "pipe", "pipe"],
    });

    let out = "";
    let err = "";
    let bytes = 0;
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(
        new PythonStrategyError(
          `Strategy timed out after ${Math.round(timeoutMs / 1000)}s. An ` +
            `infinite loop, or a calculation too slow for this many bars.`,
        ),
      );
    }, timeoutMs);

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };

    child.stdout.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_OUTPUT_BYTES) {
        child.kill("SIGKILL");
        finish(() =>
          reject(new PythonStrategyError("Strategy produced too much output.")),
        );
        return;
      }
      out += chunk.toString();
    });

    child.stderr.on("data", (chunk: Buffer) => {
      err = (err + chunk.toString()).slice(-4000);
    });

    child.on("error", (e: NodeJS.ErrnoException) => {
      finish(() =>
        reject(
          new PythonStrategyError(
            e.code === "ENOENT"
              ? `Python interpreter "${pythonInterpreter()}" not found. Install ` +
                `Python 3, or set QUANTBLOCKS_PYTHON to its full path.`
              : `Could not start Python: ${e.message}`,
          ),
        ),
      );
    });

    child.on("close", (codeOut) => {
      finish(() => {
        if (codeOut !== 0 && out.trim() === "") {
          reject(
            new PythonStrategyError(
              `Python exited with code ${codeOut}.`,
              err.slice(0, 4000) || undefined,
            ),
          );
          return;
        }
        resolve(out);
      });
    });

    child.stdin.on("error", () => {
      /* killed before the payload finished writing; handled above */
    });
    child.stdin.write(payload);
    child.stdin.end();
  });
}
