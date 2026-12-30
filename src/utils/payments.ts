import type { PaymentBreakdown } from '../types.ts';
import { roundOfficial } from './formatters.ts';

const PAYMENT_FIELDS: (keyof PaymentBreakdown)[] = [
  'efectivoUsd',
  'efectivoBs',
  'puntoDebitoBs',
  'biopagoBs',
  'transferenciaBs',
  'pagoMovilBs',
  'zelleUsd',
  'casheaUsd',
  'creditoUsd',
];

/** Fill fields introduced by newer app versions without changing valid historical amounts. */
export function normalizePaymentBreakdown(
  payment?: Partial<PaymentBreakdown> | null,
): PaymentBreakdown {
  const normalized = {} as PaymentBreakdown;
  for (const field of PAYMENT_FIELDS) {
    const value = payment?.[field];
    normalized[field] = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  }
  return normalized;
}

const REFUNDABLE_FIELDS: (keyof PaymentBreakdown)[] = [
  'efectivoUsd',
  'efectivoBs',
  'puntoDebitoBs',
  'biopagoBs',
  'transferenciaBs',
  'pagoMovilBs',
  'zelleUsd',
  'casheaUsd',
];

function assertValidRate(rate: number): void {
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
    throw new RangeError('La tasa de cambio debe ser un número positivo.');
  }
}

export function calculatePaymentUsdEquivalent(payment: PaymentBreakdown, rate: number): number {
  assertValidRate(rate);
  return roundOfficial(
    (payment.efectivoUsd || 0) +
    (payment.zelleUsd || 0) +
    (payment.casheaUsd || 0) +
    (payment.creditoUsd || 0) +
    ((payment.efectivoBs || 0) +
      (payment.puntoDebitoBs || 0) +
      (payment.biopagoBs || 0) +
      (payment.transferenciaBs || 0) +
      (payment.pagoMovilBs || 0)) / rate,
    2,
  );
}

export function calculateRefundUsdEquivalent(refund: PaymentBreakdown, rate: number): number {
  assertValidRate(rate);
  return roundOfficial(
    (refund.efectivoUsd || 0) +
    (refund.zelleUsd || 0) +
    (refund.casheaUsd || 0) +
    ((refund.efectivoBs || 0) +
      (refund.puntoDebitoBs || 0) +
      (refund.biopagoBs || 0) +
      (refund.transferenciaBs || 0) +
      (refund.pagoMovilBs || 0)) / rate,
    2,
  );
}

export function getPaidUsdAmount(totalUsd: number, creditUsd: number): number {
  return roundOfficial(totalUsd - creditUsd, 2);
}

export function refundDoesNotExceedOriginal(
  refund: PaymentBreakdown,
  original: PaymentBreakdown,
): boolean {
  return REFUNDABLE_FIELDS.every((field) =>
    Number.isFinite(refund[field]) &&
    refund[field] >= 0 &&
    refund[field] <= (original[field] || 0) + 0.01,
  );
}

export function refundMatchesPaidAmount(
  refund: PaymentBreakdown,
  totalUsd: number,
  creditUsd: number,
  rate: number,
): boolean {
  return Math.abs(
    calculateRefundUsdEquivalent(refund, rate) - getPaidUsdAmount(totalUsd, creditUsd),
  ) <= 0.02;
}
