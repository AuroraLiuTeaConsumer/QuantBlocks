// PLACEHOLDER — replace with GET /api/market/tickers (see TODO.md)

export type MarketRow = {
  sym: string;
  name: string;
  price: number;
  chg: number;
  vol: string;
  volNum: number;
  funding: number;
  spark: number[];
};

export const COIN_COLORS: Record<string, string> = {
  BTC: "#f7931a",
  ETH: "#627eea",
  SOL: "#14f195",
  DOGE: "#c2a633",
  AVAX: "#e84142",
  LINK: "#2a5ada",
  ARB: "#28a0f0",
  XRP: "#23292f",
};

/**
 * Pure deterministic LCG pseudo-random walk for sparkline data.
 * Produces n values centered around 100 with optional drift.
 */
export function series(seed: number, n = 24, drift = 0): number[] {
  const out: number[] = [];
  let v = 100;
  // Park-Miller LCG for reproducibility
  let s = ((seed * 48271) % 2147483647) || 1;
  for (let i = 0; i < n; i++) {
    s = (s * 48271) % 2147483647;
    const delta = ((s % 1000) / 1000 - 0.48) * 6 + drift;
    v = Math.max(60, Math.min(140, v + delta));
    out.push(Math.round(v * 10) / 10);
  }
  return out;
}

/** Format a price with commas and 2 decimal places (4dp for sub-$1). */
export function fmtPrice(p: number): string {
  if (p >= 1) {
    return p.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }
  return p.toFixed(4);
}

/** Format a signed percentage change, e.g. "+2.34%" or "-1.12%". */
export function fmtSigned(n: number): string {
  return (n >= 0 ? "+" : "") + n.toFixed(2) + "%";
}

// PLACEHOLDER — replace with GET /api/market/tickers (see TODO.md)
export const MARKETS: MarketRow[] = [
  {
    sym: "BTC",
    name: "Bitcoin",
    price: 67423.5,
    chg: 2.34,
    vol: "4.2B",
    volNum: 4200000000,
    funding: 0.0012,
    spark: series(1),
  },
  {
    sym: "ETH",
    name: "Ethereum",
    price: 3521.8,
    chg: -1.12,
    vol: "2.8B",
    volNum: 2800000000,
    funding: -0.0003,
    spark: series(2),
  },
  {
    sym: "SOL",
    name: "Solana",
    price: 182.45,
    chg: 5.67,
    vol: "890M",
    volNum: 890000000,
    funding: 0.0021,
    spark: series(3),
  },
  {
    sym: "DOGE",
    name: "Dogecoin",
    price: 0.1823,
    chg: -3.21,
    vol: "445M",
    volNum: 445000000,
    funding: 0.0008,
    spark: series(4),
  },
  {
    sym: "AVAX",
    name: "Avalanche",
    price: 38.92,
    chg: 1.89,
    vol: "312M",
    volNum: 312000000,
    funding: 0.0005,
    spark: series(5),
  },
  {
    sym: "LINK",
    name: "Chainlink",
    price: 14.67,
    chg: -0.54,
    vol: "198M",
    volNum: 198000000,
    funding: -0.0002,
    spark: series(6),
  },
  {
    sym: "ARB",
    name: "Arbitrum",
    price: 1.234,
    chg: 4.12,
    vol: "156M",
    volNum: 156000000,
    funding: 0.0015,
    spark: series(7),
  },
  {
    sym: "XRP",
    name: "XRP",
    price: 0.5821,
    chg: -2.08,
    vol: "134M",
    volNum: 134000000,
    funding: 0.0003,
    spark: series(8),
  },
];
