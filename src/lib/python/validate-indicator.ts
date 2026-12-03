import { execFile } from "node:child_process";
import { research } from "./research";
import type { CustomIndicator } from "../indicators/custom-schema";

export async function validateGeneratedIndicator(def: CustomIndicator) {
  const periods = Object.values(def.params).filter(
    (v): v is number => typeof v === "number" && Number.isInteger(v) && v > 0,
  );
  const length = Math.min(2048, Math.max(512, ...periods.map((v) => v * 2 + 8)));
  // Start on a Monday and span the next week, quarter and year boundary.
  const start = Date.UTC(2023, 11, 25);
  const bars = Array.from({ length }, (_, i) => {
    // Alternate high-volume excursions and reclaims against a ranging market.
    const phase = i % 48;
    const level = 100 + Math.sin(i / 4) * 8;
    const close = phase === 20 ? level - 25 : phase === 44 ? level + 25 : level;
    const open = close + (phase >= 24 ? 1 : -1);
    return {
      time: new Date(start + i * 30 * 60000).toISOString(),
      open,
      high: Math.max(open, close) + 1,
      low: Math.min(open, close) - 1,
      close,
      volume: phase === 20 || phase === 44 ? 450 : 100 + (i % 20),
    };
  });
  const input = [...bars.slice(0, 32), null, ...bars];
  const job = { mode: "graph", indicators: [def], bars: input };
  let result: unknown;
  if (process.env.QB_PYTHON_SOCKET) result = await research(job);
  else if (process.env.NODE_ENV === "production")
    throw Error("Automatic indicator validation requires the isolated Python runner.");
  else {
    // Docker Desktop does not expose Linux Unix sockets to a macOS host.
    // Run the same seccomp-restricted child in the local Compose service.
    const output = await new Promise<string>((resolve, reject) => {
      const child = execFile(
        "docker",
        [
          "compose",
          "exec",
          "-T",
          "python-runner",
          "python3",
          "-I",
          "scripts/isolated_python.py",
          "research",
        ],
        { timeout: 30000, maxBuffer: 16 * 1024 * 1024 },
        (err, stdout) => {
          if (err)
            reject(
              Error(
                "Isolated validation failed. Check the indicator or start the local runner with docker compose up -d python-runner.",
              ),
            );
          else resolve(stdout);
        },
      );
      child.stdin?.on("error", () => {});
      child.stdin?.end(JSON.stringify(job));
    });
    const data = JSON.parse(output);
    if (!data.ok) throw Error(data.error ?? "Indicator validation failed");
    result = data.result;
  }
  const rows = (
    result as Record<string, { values: Record<string, number | null>[]; states: unknown[] }>
  )[def.id];
  if (rows?.values.length !== input.length || rows.states.length !== input.length)
    throw Error("Indicator validation results are misaligned: " + def.name);
  // Python checks the output schema and numeric values. An entire window of None is valid.
  if (rows.states.some((state) => JSON.stringify(state).length > 65536))
    throw Error("Indicator state is too large: " + def.name);
}
