import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculatePaymentUsdEquivalent,
  calculateRefundUsdEquivalent,
  getPaidUsdAmount,
  refundDoesNotExceedOriginal,
  refundMatchesPaidAmount,
} from '../src/utils/payments.ts';

const empty = () => ({
  efectivoUsd: 0,
  efectivoBs: 0,
  puntoDebitoBs: 0,
  biopagoBs: 0,
  transferenciaBs: 0,
  pagoMovilBs: 0,
  zelleUsd: 0,
  casheaUsd: 0,
  creditoUsd: 0,
});

test('suma todos los medios de pago en su equivalente USD', () => {
  const payment = {
    ...empty(),
    efectivoUsd: 1.5,
    efectivoBs: 100,
    puntoDebitoBs: 100,
    biopagoBs: 50,
    transferenciaBs: 25,
    pagoMovilBs: 25,
    zelleUsd: 2,
    casheaUsd: 0.5,
    creditoUsd: 1,
  };
  assert.equal(calculatePaymentUsdEquivalent(payment, 100), 8);
});

test('convierte pagos en bolívares con la tasa aplicada a la venta', () => {
  const payment = { ...empty(), efectivoBs: 1250, biopagoBs: 250 };
  assert.equal(calculatePaymentUsdEquivalent(payment, 100), 15);
});

test('el reembolso excluye el crédito ya revertido por separado', () => {
  const refund = { ...empty(), efectivoUsd: 5, transferenciaBs: 500, creditoUsd: 0 };
  assert.equal(calculateRefundUsdEquivalent(refund, 100), 10);
  assert.equal(getPaidUsdAmount(14, 4), 10);
});

test('no permite devolver por un medio más de lo cobrado originalmente', () => {
  const original = { ...empty(), efectivoUsd: 5, efectivoBs: 1000 };
  assert.equal(refundDoesNotExceedOriginal({ ...empty(), efectivoUsd: 5, efectivoBs: 1000 }, original), true);
  assert.equal(refundDoesNotExceedOriginal({ ...empty(), efectivoUsd: 5.02, efectivoBs: 1000 }, original), false);
});

test('rechaza una tasa de cambio inválida', () => {
  assert.throws(() => calculatePaymentUsdEquivalent(empty(), 0), RangeError);
});

test('exige que el reembolso cubra lo pagado y no el crédito revertido', () => {
  const fullRefund = { ...empty(), efectivoUsd: 8, creditoUsd: 0 };
  const shortRefund = { ...empty(), efectivoUsd: 7.97, creditoUsd: 0 };
  assert.equal(refundMatchesPaidAmount(fullRefund, 10, 2, 100), true);
  assert.equal(refundMatchesPaidAmount(shortRefund, 10, 2, 100), false);
});


test('normaliza registros históricos que no tenían los nuevos medios de pago', async () => {
  const { normalizePaymentBreakdown } = await import('../src/utils/payments.ts');
  const legacy = normalizePaymentBreakdown({
    efectivoUsd: 12,
    efectivoBs: 500,
    puntoDebitoBs: 100,
    pagoMovilBs: 0,
    zelleUsd: 2,
    creditoUsd: 3,
  });
  assert.equal(legacy.efectivoUsd, 12);
  assert.equal(legacy.efectivoBs, 500);
  assert.equal(legacy.biopagoBs, 0);
  assert.equal(legacy.transferenciaBs, 0);
  assert.equal(legacy.casheaUsd, 0);
  assert.equal(legacy.zelleUsd, 2);
  assert.equal(normalizePaymentBreakdown(undefined).efectivoUsd, 0);
});

test('normalizar no borra importes históricos válidos ni convierte números finitos en cero', async () => {
  const { normalizePaymentBreakdown } = await import('../src/utils/payments.ts');
  const normalized = normalizePaymentBreakdown({ efectivoUsd: 0.01, casheaUsd: 9.75 });
  assert.equal(normalized.efectivoUsd, 0.01);
  assert.equal(normalized.casheaUsd, 9.75);
});


test('los movimientos de caja suman ingresos y rechazan retiros que exceden el efectivo', async () => {
  const { applyCashMovement } = await import('../src/utils/cashReconciliation.ts');
  assert.equal(applyCashMovement(20, 5.25, 'IN'), 25.25);
  assert.equal(applyCashMovement(20, 5.25, 'OUT'), 14.75);
  assert.throws(() => applyCashMovement(2, 2.01, 'OUT'), /supera el efectivo disponible/i);
  assert.throws(() => applyCashMovement(-1, 1, 'IN'), /números válidos/i);
});

test('una venta offline posterior al cierre conserva el conteo físico y recalcula la diferencia', async () => {
  const { reconcileClosedSessionAfterOfflineCash } = await import('../src/utils/cashReconciliation.ts');
  const result = reconcileClosedSessionAfterOfflineCash(50, 52, 7.5);
  assert.equal(result.expected, 57.5);
  assert.equal(result.difference, -5.5);
});

test('una sesión sin conteo previo reconcilia efectivo sin inventar una diferencia', async () => {
  const { reconcileClosedSessionAfterOfflineCash } = await import('../src/utils/cashReconciliation.ts');
  const result = reconcileClosedSessionAfterOfflineCash(10, undefined, 3);
  assert.equal(result.expected, 13);
  assert.equal(result.difference, undefined);
});


test('abonos y devoluciones en efectivo aplican deltas de caja con redondeo monetario', async () => {
  const { applyCashMovement } = await import('../src/utils/cashReconciliation.ts');
  const afterCustomerPayment = applyCashMovement(15.10, 4.90, 'IN');
  assert.equal(afterCustomerPayment, 20);
  const afterCashRefund = applyCashMovement(afterCustomerPayment, 6.35, 'OUT');
  assert.equal(afterCashRefund, 13.65);
  assert.throws(() => applyCashMovement(0, 0.01, 'OUT'), /supera el efectivo disponible/i);
});

test('rechaza saldos de inventario no finitos o negativos antes de registrar movimientos', async () => {
  const { areInventoryBalancesValid } = await import('../src/utils/inventoryValidation.ts');
  assert.equal(areInventoryBalancesValid(0, 0), true);
  assert.equal(areInventoryBalancesValid(12.5, 8), true);
  assert.equal(areInventoryBalancesValid(Number.NaN, 8), false);
  assert.equal(areInventoryBalancesValid(8, Number.POSITIVE_INFINITY), false);
  assert.equal(areInventoryBalancesValid(-0.01, 8), false);
});


test('valida la restitución acumulada de inventario al anular una venta', async () => {
  const { getRestoredInventoryBalance } = await import('../src/utils/inventoryValidation.ts');
  assert.equal(getRestoredInventoryBalance(10, [2, 3]), 15);
  assert.equal(getRestoredInventoryBalance(999999999, [0.5, 0.5]), 1000000000);
  assert.equal(getRestoredInventoryBalance(999999999.5, [0.5001, 0.5001]), undefined);
  assert.equal(getRestoredInventoryBalance(-1, [1]), undefined);
  assert.equal(getRestoredInventoryBalance(10, [1, Number.NaN]), undefined);
  assert.equal(getRestoredInventoryBalance(Number.POSITIVE_INFINITY, [1]), undefined);
});
