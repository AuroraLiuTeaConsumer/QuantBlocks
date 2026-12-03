import { execFile } from "node:child_process";
import { research } from "./research";
import type { CustomIndicator } from "../indicators/custom-schema";

export async function validateGeneratedIndicator(def: CustomIndicator) {
  const periods = Object.values(def.params).filter(
    (v): v is number => typeof v === "number" && Number.isInteger(v) && v > 0,
  );
  const length = Math.min(2048, Math.max(256, ...periods.map((v) => v * 2 + 8)));
  const bars = Array.from({ length }, (_, i) => {
    const close = 100 + i / 12 + Math.sin(i / 4) * 3;
    return {
      time: new Date(1700000000000 + i * 60000).toISOString(),
      open: close - 0.1,
      high: close + 1,
      low: close - 1,
      close,
      volume: 100 + (i % 20),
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
  if (
    rows?.values.length !== input.length ||
    !def.outputs.every((k) => rows.values.some((v) => Number.isFinite(v[k])))
  )
    throw Error(
      "Indicator produced no usable output within " + length + " validation bars: " + def.name,
    );
  if (rows.states.some((state) => JSON.stringify(state).length > 65536))
    throw Error("Indicator state is too large: " + def.name);
}
