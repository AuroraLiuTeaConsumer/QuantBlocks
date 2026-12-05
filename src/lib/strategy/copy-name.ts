/** "<name> (copy)", then "(copy 2)", "(copy 3)"… so copies stay distinguishable. */
export function copyName(name: string, taken: string[]): string {
  const base = name.replace(/\s+\(copy(?: \d+)?\)$/, "");
  const used = new Set(taken);
  const first = `${base} (copy)`;
  if (!used.has(first)) return first;
  for (let n = 2; ; n++) if (!used.has(`${base} (copy ${n})`)) return `${base} (copy ${n})`;
}
