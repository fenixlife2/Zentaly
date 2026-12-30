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
