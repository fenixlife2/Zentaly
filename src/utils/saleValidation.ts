export function isAllowedNewSaleStatus(status: unknown): status is 'COMPLETADA' {
  // Anulaciones must go through the audited void endpoint; suspended tickets remain local to the POS.
  return status === 'COMPLETADA';
}
