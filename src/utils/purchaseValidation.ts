import type { PurchaseRecord } from '../types.ts';

type PurchaseDocumentIdentity = Pick<PurchaseRecord, 'supplierRif' | 'invoiceNumber' | 'controlNumber' | 'isFiscal'>;

export function findDuplicatePurchaseDocument(
  purchases: PurchaseDocumentIdentity[],
  candidate: PurchaseDocumentIdentity,
): boolean {
  const supplierRif = candidate.supplierRif.trim().toUpperCase();
  const invoiceNumber = candidate.invoiceNumber.trim().toUpperCase();
  const controlNumber = candidate.controlNumber.trim().toUpperCase();
  if (!supplierRif || !invoiceNumber || !controlNumber) return false;

  return purchases.some((purchase) =>
    purchase.isFiscal === candidate.isFiscal &&
    purchase.supplierRif.trim().toUpperCase() === supplierRif &&
    purchase.invoiceNumber.trim().toUpperCase() === invoiceNumber &&
    purchase.controlNumber.trim().toUpperCase() === controlNumber
  );
}
