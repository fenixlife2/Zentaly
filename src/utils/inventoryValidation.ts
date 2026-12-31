export function areInventoryBalancesValid(stockFiscal: number, stockNoFiscal: number): boolean {
  return Number.isFinite(stockFiscal) && stockFiscal >= 0 &&
    Number.isFinite(stockNoFiscal) && stockNoFiscal >= 0;
}

export function getRestoredInventoryBalance(
  currentBalance: number,
  quantities: number[],
): number | undefined {
  if (!Number.isFinite(currentBalance) || currentBalance < 0 || currentBalance > 1000000000 ||
      !Array.isArray(quantities) || quantities.length === 0 ||
      quantities.some((quantity) => !Number.isFinite(quantity) || quantity <= 0)) {
    return undefined;
  }
  const totalIncoming = quantities.reduce((sum, quantity) => sum + quantity, 0);
  if (!Number.isFinite(totalIncoming)) return undefined;
  const projected = Number((currentBalance + totalIncoming).toFixed(4));
  return Number.isFinite(projected) && projected >= 0 && projected <= 1000000000
    ? projected
    : undefined;
}
