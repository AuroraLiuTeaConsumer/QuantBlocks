/** Number formatting shared by the workspace panels (signed, tabular-friendly). */

export const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function fmtNum(v: unknown, digits = 2): string {
  return isNum(v)
    ? v.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: Math.min(digits, 2) })
    : "—";
}

export function fmtInt(v: unknown): string {
  return isNum(v) ? Math.round(v).toLocaleString("en-US") : "—";
}

/** "+1.67%" / "−10.97%" with a real minus sign. */
export function fmtPct(v: unknown, digits = 2, signed = true): string {
  if (!isNum(v)) return "—";
  const s = Math.abs(v).toFixed(digits);
  if (!signed) return `${v < 0 ? "−" : ""}${s}%`;
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${s}%`;
}

export function fmtUsd(v: unknown, digits = 2, signed = false): string {
  if (!isNum(v)) return "—";
  const s = Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const sign = v < 0 ? "−" : signed && v > 0 ? "+" : "";
  return `${sign}$${s}`;
}

export function fmtPrice(v: unknown): string {
  if (!isNum(v)) return "—";
  const abs = Math.abs(v);
  const digits = abs >= 1000 ? 1 : abs >= 1 ? 3 : 6;
  return v.toLocaleString("en-US", { maximumFractionDigits: digits });
}

export function fmtSigned(v: unknown, digits = 2): string {
  if (!isNum(v)) return "—";
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(digits)}`;
}

export const toneOf = (v: unknown) =>
  !isNum(v) || v === 0 ? "var(--text-1)" : v > 0 ? "var(--green)" : "var(--red)";

export function fmtDate(iso: string | null | undefined, withTime = false): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const date = d.toISOString().slice(0, 10);
  return withTime ? `${date} ${d.toISOString().slice(11, 16)}` : date;
}

/** "Nov 5" style short date (adds the year when it is not the current one). */
export function fmtShortDate(iso: string | null | undefined, locale = "en-US"): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const sameYear = d.getUTCFullYear() === new Date().getUTCFullYear();
  return d.toLocaleDateString(locale, { month: "short", day: "numeric", year: sameYear ? undefined : "numeric", timeZone: "UTC" });
}

/** "11-29 14:30" — compact trade timestamps for narrow columns. */
export function fmtCompactTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.toISOString().slice(5, 10)} ${d.toISOString().slice(11, 16)}`;
}
