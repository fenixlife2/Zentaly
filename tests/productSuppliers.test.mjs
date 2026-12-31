import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeProductSupplierAssociations } from '../src/utils/productSuppliers.ts';

const supplier = (overrides = {}) => ({
  id: 'association-1',
  supplierName: 'Distribuidora A',
  supplierRif: 'J-123',
  supplierProductCode: 'REP-4582',
  active: true,
  ...overrides,
});

test('permite asociar varios proveedores al mismo producto con códigos y costos distintos', () => {
  const result = normalizeProductSupplierAssociations([
    supplier({ referenceCost: 12, preferred: true }),
    supplier({ id: 'association-2', supplierName: 'Distribuidora B', supplierRif: 'J-456', supplierProductCode: '008745-X', referenceCost: 11.5, preferred: false }),
  ]);
  assert.equal(result.length, 2);
  assert.equal(result[0].supplierProductCode, 'REP-4582');
  assert.equal(result[1].supplierProductCode, '008745-X');
  assert.equal(result[1].referenceCost, 11.5);
});

test('rechaza dos asociaciones del mismo proveedor para un producto', () => {
  assert.throws(() => normalizeProductSupplierAssociations([
    supplier(),
    supplier({ id: 'association-2', supplierProductCode: 'OTRO-CODIGO' }),
  ]), /una vez/i);
});

test('rechaza asociaciones incompletas y costos inválidos', () => {
  assert.throws(() => normalizeProductSupplierAssociations([supplier({ supplierProductCode: '' })]), /código propio/i);
  assert.throws(() => normalizeProductSupplierAssociations([supplier({ referenceCost: -1 })]), /no negativo/i);
});

test('permite cero o un proveedor preferido y rechaza dos', () => {
  assert.equal(normalizeProductSupplierAssociations([supplier({ preferred: false })]).length, 1);
  assert.throws(() => normalizeProductSupplierAssociations([
    supplier({ preferred: true }),
    supplier({ id: 'association-2', supplierName: 'Distribuidora B', supplierRif: 'J-456', supplierProductCode: 'B-1', preferred: true }),
  ]), /preferido/i);
});

test('normaliza campos opcionales y acepta una lista vacía para productos históricos', () => {
  assert.deepEqual(normalizeProductSupplierAssociations(undefined), []);
  const result = normalizeProductSupplierAssociations([supplier({ supplierName: '  Distribuidora A  ', supplierProductCode: ' REP-1 ' })]);
  assert.equal(result[0].supplierName, 'Distribuidora A');
  assert.equal(result[0].supplierProductCode, 'REP-1');
});
