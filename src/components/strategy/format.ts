export function formatInstrumentLabel(instrument: string | undefined): string {
  if (!instrument) return "BTC / USDT";
  const normalized = instrument.toUpperCase();
  if (normalized.endsWith("-PERP")) {
    return `${normalized.replace("-PERP", "")} / USDT`;
  }
  if (normalized.includes("/")) return normalized.replace("/", " / ");
  if (normalized.includes(":")) return normalized.split(":")[0].replace("/", " / ");
  return normalized;
}
