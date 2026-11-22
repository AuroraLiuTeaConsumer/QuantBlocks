/**
 * Load .env.local / .env into process.env for CLI scripts.
 *
 * Next.js does this for the app; a plain `tsx scripts/…` run does not, so any
 * script that touches DATABASE_URL has to call this first — before importing a
 * module that reads process.env at load time.
 */
import fs from "fs";
import path from "path";

export function loadEnv(): void {
  for (const file of [".env.local", ".env"]) {
    const p = path.join(process.cwd(), file);
    if (!fs.existsSync(p)) continue;
    for (const line of fs.readFileSync(p, "utf-8").split("\n")) {
      const m = line.match(/^([^#=\s][^=]*)=(.*)$/);
      if (!m) continue;
      const key = m[1].trim();
      const val = m[2].trim().replace(/^"|"$/g, "");
      if (!process.env[key]) process.env[key] = val;
    }
    break;
  }
}
