import test from 'node:test';
import assert from 'node:assert/strict';
import { isAllowedNewSaleStatus } from '../src/utils/saleValidation.ts';

test('allows only completed transactions through the sale creation endpoint', () => {
  assert.equal(isAllowedNewSaleStatus('COMPLETADA'), true);
  assert.equal(isAllowedNewSaleStatus('ANULADA'), false);
  assert.equal(isAllowedNewSaleStatus('SUSPENDIDA'), false);
  assert.equal(isAllowedNewSaleStatus(undefined), false);
  assert.equal(isAllowedNewSaleStatus('COMPLETADA '), false);
});
