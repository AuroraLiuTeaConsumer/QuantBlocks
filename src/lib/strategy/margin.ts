// Linear, quote-currency settled contracts. Simulated cross margin is shared
// by positions within one strategy account.
export const MAX_LEVERAGE = 20;
export const MAINTENANCE_RATE = 0.005;

export function marginSnapshot(equity: number, gross: number, leverage: number) {
  const initialMargin = gross / leverage;
  return { leverage, initialMargin, availableMargin: equity - initialMargin, maintenanceMargin: gross * MAINTENANCE_RATE };
}

export function liquidationPrice(balance: number, entry: number, signedQty: number) {
  // balance + signedQty * (mark - entry) = maintenanceRate * abs(qty) * mark
  const price = (signedQty * entry - balance) / (signedQty - Math.abs(signedQty) * MAINTENANCE_RATE);
  return price > 0 && Number.isFinite(price) ? price : undefined;
}
