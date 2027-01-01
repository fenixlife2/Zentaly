import test from 'node:test';
import assert from 'node:assert/strict';
import { withRollbackSnapshot } from '../src/utils/transaction.ts';

test('restores all in-memory state when an online sale operation fails after mutations', () => {
  const state = {
    product: { stockFiscal: 8, stockNoFiscal: 3 },
    client: { balanceUsd: 12 },
    session: { expectedUsd: 25, salesCount: 4 },
    sales: [{ id: 'sale-existing' }],
    kardex: [{ id: 'movement-existing' }],
  };
  const original = structuredClone(state);

  assert.throws(() => withRollbackSnapshot(
    state,
    (snapshot) => {
      Object.keys(state).forEach((key) => delete state[key]);
      Object.assign(state, snapshot);
    },
    () => {
      state.product.stockFiscal -= 2;
      state.client.balanceUsd += 7;
      state.session.expectedUsd += 7;
      state.session.salesCount += 1;
      state.sales.unshift({ id: 'sale-partial' });
      state.kardex.unshift({ id: 'movement-partial' });
      throw new Error('cash reconciliation failed');
    },
  ), /cash reconciliation failed/);

  assert.deepEqual(state, original);
});

test('keeps state changes when an online sale operation succeeds', () => {
  const state = { stock: 5, sales: [] };
  const result = withRollbackSnapshot(
    state,
    (snapshot) => Object.assign(state, snapshot),
    () => {
      state.stock = 4;
      state.sales.push({ id: 'sale-1' });
      return 'saved';
    },
  );
  assert.equal(result, 'saved');
  assert.equal(state.stock, 4);
  assert.deepEqual(state.sales, [{ id: 'sale-1' }]);
});

test('restores customer, cash session and movement history when persistence fails', () => {
  const state = {
    client: { balanceUsd: 80, paymentHistory: [] },
    session: { expectedUsd: 20 },
    cashMovements: [],
  };
  assert.throws(() => withRollbackSnapshot(
    state,
    (snapshot) => {
      Object.keys(state).forEach((key) => delete state[key]);
      Object.assign(state, snapshot);
    },
    () => {
      state.client.balanceUsd = 60;
      state.client.paymentHistory.unshift({ amountUsd: 20 });
      state.session.expectedUsd = 40;
      state.cashMovements.unshift({ amount: 20 });
      throw new Error('simulated SQLite persistence failure');
    },
  ), /simulated SQLite persistence failure/);
  assert.deepEqual(state, {
    client: { balanceUsd: 80, paymentHistory: [] },
    session: { expectedUsd: 20 },
    cashMovements: [],
  });
});

test('restores an open register session when closing cannot be persisted', () => {
  const state = {
    register: { status: 'ABIERTA', currentSessionId: 'session-1' },
    session: { status: 'ABIERTA', countedUsd: undefined, closedAt: undefined },
  };
  assert.throws(() => withRollbackSnapshot(
    state,
    (snapshot) => {
      Object.keys(state).forEach((key) => delete state[key]);
      Object.assign(state, snapshot);
    },
    () => {
      state.session.status = 'CERRADA';
      state.session.countedUsd = 125;
      state.session.closedAt = '2027-01-01T12:00:00.000Z';
      state.register.status = 'CERRADA';
      state.register.currentSessionId = undefined;
      throw new Error('simulated SQLite persistence failure');
    },
  ), /simulated SQLite persistence failure/);
  assert.equal(state.register.status, 'ABIERTA');
  assert.equal(state.register.currentSessionId, 'session-1');
  assert.equal(state.session.status, 'ABIERTA');
  assert.equal(state.session.countedUsd, undefined);
  assert.equal(state.session.closedAt, undefined);
});

test('restores purchase, stock, supplier cost, Kardex and cash movement state on persistence failure', () => {
  const state = {
    product: { stockFiscal: 4, costUsd: 3, updatedAt: 'before' },
    supplier: { lastPurchaseCostUsd: 3 },
    purchases: [],
    kardex: [],
    register: { status: 'CERRADA' },
    cashMovements: [],
  };
  const original = structuredClone(state);
  assert.throws(() => withRollbackSnapshot(
    state,
    (snapshot) => {
      Object.keys(state).forEach((key) => delete state[key]);
      Object.assign(state, snapshot);
    },
    () => {
      state.product.stockFiscal = 9;
      state.product.costUsd = 5;
      state.product.updatedAt = 'after';
      state.supplier.lastPurchaseCostUsd = 5;
      state.purchases.unshift({ id: 'purchase-partial' });
      state.kardex.unshift({ id: 'kardex-partial' });
      state.register.status = 'ABIERTA';
      state.cashMovements.unshift({ id: 'movement-partial' });
      throw new Error('simulated SQLite persistence failure');
    },
  ), /simulated SQLite persistence failure/);
  assert.deepEqual(state, original);
});

test('restores product catalog and supplier associations when persistence fails', () => {
  const state = {
    products: [{
      id: 'product-1',
      name: 'Filtro',
      priceUsd: 12,
      supplierAssociations: [{ id: 'supplier-link-1', supplierName: 'Proveedor A', active: true }],
    }],
  };
  const original = structuredClone(state);

  assert.throws(() => withRollbackSnapshot(
    state,
    (snapshot) => {
      Object.keys(state).forEach((key) => delete state[key]);
      Object.assign(state, snapshot);
    },
    () => {
      state.products[0].name = 'Filtro modificado';
      state.products[0].priceUsd = 15;
      state.products[0].supplierAssociations[0].active = false;
      state.products.push({ id: 'product-partial', name: 'Producto parcial' });
      throw new Error('simulated SQLite persistence failure');
    },
  ), /simulated SQLite persistence failure/);

  assert.deepEqual(state, original);
});
