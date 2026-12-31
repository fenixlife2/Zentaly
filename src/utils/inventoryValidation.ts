export function areInventoryBalancesValid(stockFiscal: number, stockNoFiscal: number): boolean {
  return Number.isFinite(stockFiscal) && stockFiscal >= 0 &&
    Number.isFinite(stockNoFiscal) && stockNoFiscal >= 0;
}
