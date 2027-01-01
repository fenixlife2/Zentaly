import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialDesktopData } from '../server/sqliteDb.ts';

test('fresh desktop database contains no demo users or operational records', () => {
  const data = createInitialDesktopData();
  assert.equal(data.settings.companyName, 'ZENTALY POS');
  assert.equal(data.settings.companyRif, '');
  assert.deepEqual(data.users, []);
  assert.deepEqual(data.printers, []);
  assert.deepEqual(data.registers, []);
  assert.deepEqual(data.sessions, []);
  assert.deepEqual(data.products, []);
  assert.deepEqual(data.clients, []);
  assert.deepEqual(data.sales, []);
  assert.deepEqual(data.purchases, []);
  assert.deepEqual(data.kardex, []);
  assert.deepEqual(data.zReports, []);
  assert.deepEqual(data.cashMovements, []);
  assert.equal(data.rates.bcvUsd, 0);
  assert.equal(data.rates.bcvEur, 0);
  assert.equal(data.rates.referentialUsd, 0);
  assert.deepEqual(data.rates.history, []);
  assert.ok(data.rubros.length > 0, 'built-in rubro templates should remain available');
});
