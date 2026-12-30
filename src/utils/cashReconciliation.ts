import { roundOfficial } from './formatters.ts';

export type CashDirection = 'IN' | 'OUT';

/** Applies a cash movement without allowing invalid or negative drawer balances. */
export function applyCashMovement(current: number, amount: number, direction: CashDirection): number {
  if (!Number.isFinite(current) || current < 0 || !Number.isFinite(amount) || amount < 0) {
    throw new RangeError('El saldo y el movimiento de efectivo deben ser números válidos y no negativos.');
  }
  const next = roundOfficial(current + (direction === 'IN' ? amount : -amount), 2);
  if (next < 0) throw new RangeError('El movimiento supera el efectivo disponible.');
  return next;
}

/** Reconciles a late offline cash sale against the session that originally accepted it. */
export function reconcileClosedSessionAfterOfflineCash(
  expected: number,
  counted: number | undefined,
  additionalCash: number,
): { expected: number; difference?: number } {
  const nextExpected = applyCashMovement(expected, additionalCash, 'IN');
  if (counted === undefined) return { expected: nextExpected };
  if (!Number.isFinite(counted) || counted < 0) {
    throw new RangeError('El efectivo contado de la sesión cerrada no es válido.');
  }
  return {
    expected: nextExpected,
    difference: roundOfficial(counted - nextExpected, 2),
  };
}
