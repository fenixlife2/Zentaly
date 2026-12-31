import type { Product, ProductSupplierAssociation } from '../types.ts';

const OPTIONAL_TEXT_FIELDS = [
  'supplierRif', 'supplierBarcode', 'catalogReference', 'brand',
  'purchaseUnit', 'lastUpdatedAt', 'notes',
] as const;
const OPTIONAL_NUMBER_FIELDS = [
  'referenceCost', 'minimumPurchaseQuantity', 'leadTimeDays', 'lastPurchaseCostUsd',
] as const;

export function normalizeProductSupplierAssociations(value: unknown): ProductSupplierAssociation[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 100) {
    throw new TypeError('La lista de proveedores asociados no es válida.');
  }

  const seenSuppliers = new Set<string>();
  const seenIds = new Set<string>();
  let preferredCount = 0;
  return value.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new TypeError('Cada asociación de proveedor debe ser un objeto válido.');
    }
    const item = entry as Record<string, unknown>;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    const supplierName = typeof item.supplierName === 'string' ? item.supplierName.trim() : '';
    const supplierProductCode = typeof item.supplierProductCode === 'string' ? item.supplierProductCode.trim() : '';
    if (!id || !supplierName || !supplierProductCode) {
      throw new TypeError('Cada proveedor debe tener identificador, nombre y código propio de producto.');
    }
    if (seenIds.has(id)) throw new TypeError('El identificador de asociación del proveedor está duplicado.');
    seenIds.add(id);
    const supplierKey = String(item.supplierRif || supplierName).trim().toLowerCase();
    if (seenSuppliers.has(supplierKey)) {
      throw new TypeError('Un proveedor solo puede estar asociado una vez al mismo producto.');
    }
    seenSuppliers.add(supplierKey);

    const currency = item.currency === undefined ? 'USD' : item.currency;
    if (!['USD', 'VES', 'EUR'].includes(String(currency))) {
      throw new TypeError('La moneda del costo del proveedor no es válida.');
    }
    const active = item.active === undefined ? true : item.active;
    const preferred = item.preferred === true;
    if (typeof active !== 'boolean') {
      throw new TypeError('El estado de la asociación del proveedor no es válido.');
    }
    if (preferred && !active) {
      throw new TypeError('Un proveedor inactivo no puede ser el proveedor preferido.');
    }
    const normalized: Record<string, unknown> = {
      id, supplierName, supplierProductCode, currency, active, preferred,
    };
    if (normalized.preferred) preferredCount += 1;

    for (const key of OPTIONAL_TEXT_FIELDS) {
      const raw = item[key];
      if (raw !== undefined && raw !== null && typeof raw !== 'string') {
        throw new TypeError('El campo ' + key + ' de la asociación del proveedor no es válido.');
      }
      if (typeof raw === 'string' && raw.trim()) normalized[key] = raw.trim();
    }
    for (const key of OPTIONAL_NUMBER_FIELDS) {
      const raw = item[key];
      if (raw !== undefined && raw !== null && raw !== '') {
        const number = Number(raw);
        if (!Number.isFinite(number) || number < 0) {
          throw new TypeError('El campo ' + key + ' debe ser un número válido no negativo.');
        }
        normalized[key] = number;
      }
    }
    return normalized as unknown as ProductSupplierAssociation;
  }).map((association) => {
    if (preferredCount > 1) throw new TypeError('Solo puede existir un proveedor preferido por producto.');
    return association;
  });
}

export function findDuplicateSupplierProductCode(
  products: Product[],
  currentProductId: string | undefined,
  associations: ProductSupplierAssociation[],
): string | undefined {
  for (const association of associations) {
    if (!association.active) continue;
    const supplierName = association.supplierName.trim().toLowerCase();
    const supplierRif = (association.supplierRif || '').trim().toUpperCase();
    const code = association.supplierProductCode.trim().toLowerCase();
    const duplicate = products.some((product) =>
      product.active && product.id !== currentProductId &&
      (product.supplierAssociations || []).some((existing) => {
        if (!existing.active || existing.supplierProductCode.trim().toLowerCase() !== code) return false;
        const existingRif = (existing.supplierRif || '').trim().toUpperCase();
        const existingName = existing.supplierName.trim().toLowerCase();
        const sameSupplier = supplierRif && existingRif
          ? supplierRif === existingRif
          : supplierName === existingName;
        return sameSupplier;
      })
    );
    if (duplicate) return association.supplierProductCode;
  }
  return undefined;
}

export function findDuplicateSupplierBarcode(
  products: Product[],
  currentProductId: string | undefined,
  associations: ProductSupplierAssociation[],
): string | undefined {
  for (const association of associations) {
    if (!association.active || !association.supplierBarcode?.trim()) continue;
    const supplierName = association.supplierName.trim().toLowerCase();
    const supplierRif = (association.supplierRif || '').trim().toUpperCase();
    const barcode = association.supplierBarcode.trim().toLowerCase();
    const duplicate = products.some((product) =>
      product.active && product.id !== currentProductId &&
      (product.supplierAssociations || []).some((existing) => {
        if (!existing.active || !existing.supplierBarcode ||
            existing.supplierBarcode.trim().toLowerCase() !== barcode) return false;
        const existingRif = (existing.supplierRif || '').trim().toUpperCase();
        const existingName = existing.supplierName.trim().toLowerCase();
        const sameSupplier = supplierRif && existingRif
          ? supplierRif === existingRif
          : supplierName === existingName;
        return sameSupplier;
      })
    );
    if (duplicate) return association.supplierBarcode;
  }
  return undefined;
}
