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
