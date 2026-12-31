import test from 'node:test';
import assert from 'node:assert/strict';
import { findDuplicatePurchaseDocument } from '../src/utils/purchaseValidation.ts';

const purchase = (overrides = {}) => ({
  supplierRif: 'J-12345678-9',
  invoiceNumber: '00001234',
  controlNumber: '00-00004567',
  isFiscal: true,
  ...overrides,
});

test('detects duplicate purchase invoice and control number for the same supplier', () => {
  assert.equal(findDuplicatePurchaseDocument([purchase()], purchase({
    supplierRif: ' j-12345678-9 ',
    invoiceNumber: ' 00001234 ',
    controlNumber: '00-00004567 ',
  })), true);
});

test('allows identical document numbers from a different supplier or document type', () => {
  const existing = [purchase()];
  assert.equal(findDuplicatePurchaseDocument(existing, purchase({ supplierRif: 'J-99999999-1' })), false);
  assert.equal(findDuplicatePurchaseDocument(existing, purchase({ isFiscal: false })), false);
  assert.equal(findDuplicatePurchaseDocument(existing, purchase({ controlNumber: '00-00009999' })), false);
});

test('does not classify incomplete identifiers as an existing purchase document', () => {
  assert.equal(findDuplicatePurchaseDocument([purchase()], purchase({ invoiceNumber: ' ' })), false);
});
