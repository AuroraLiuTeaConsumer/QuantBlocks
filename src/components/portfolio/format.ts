/** Format a number as USD without a sign, e.g. "$5,847.00" */
export function fmtUsd(n: number): string {
  return (
    "$" +
    Math.abs(n).toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
  );
}

/** Format a signed USD amount, e.g. "+$847.00" or "-$166.00" */
export function fmtSigned(n: number): string {
  const abs = Math.abs(n).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return (n >= 0 ? "+$" : "-$") + abs;
}

/** Format a signed percentage, e.g. "+16.94%" or "-8.30%" */
export function fmtPct(n: number): string {
  return (n >= 0 ? "+" : "") + n.toFixed(2) + "%";
}
