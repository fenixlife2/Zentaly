import { useState } from 'react';
import { ArrowDownCircle, ArrowUpCircle, Calculator, CheckCircle2, Lock, Unlock, X } from 'lucide-react';
import type { CashMovement, CashRegister, RegisterSession } from '../types.ts';
import { formatBs, formatDateTime, formatUsd } from '../utils/formatters.ts';

interface RegisterControlModalProps {
  register: CashRegister;
  activeSession?: RegisterSession;
  cashMovements?: CashMovement[];
  exchangeRate: number;
  onOpenRegister: (openingUsd: number, openingBs: number) => Promise<void>;
  onCloseRegister: (countedUsd: number, countedBs: number, notes: string) => Promise<void>;
  onAddCashMovement?: (payload: {
    type: 'INGRESO_EFECTIVO' | 'RETIRO_BOVEDA' | 'GASTO_CAJA_CHICA';
    currency: 'USD' | 'VES';
    amount: number;
    reason: string;
  }) => Promise<void>;
  onPrintXReport: () => void;
  onClose: () => void;
}

export function RegisterControlModal({
  register,
  activeSession,
  cashMovements = [],
  exchangeRate,
  onOpenRegister,
  onCloseRegister,
  onAddCashMovement,
  onPrintXReport,
  onClose,
}: RegisterControlModalProps) {
  const isOpen = register.status === 'ABIERTA';
  const [tab, setTab] = useState<'ARQUEO' | 'MOVIMIENTOS'>('ARQUEO');
  const [openingUsd, setOpeningUsd] = useState('150.00');
  const [openingBs, setOpeningBs] = useState('3000.00');
  const [countedUsd, setCountedUsd] = useState(activeSession ? activeSession.expectedUsd.toFixed(2) : '0.00');
  const [countedBs, setCountedBs] = useState(activeSession ? activeSession.expectedBs.toFixed(2) : '0.00');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Cash movement form
  const [movType, setMovType] = useState<'INGRESO_EFECTIVO' | 'RETIRO_BOVEDA' | 'GASTO_CAJA_CHICA'>('RETIRO_BOVEDA');
  const [movCurrency, setMovCurrency] = useState<'USD' | 'VES'>('USD');
  const [movAmount, setMovAmount] = useState('');
  const [movReason, setMovReason] = useState('');

  const handleOpen = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await onOpenRegister(Number(openingUsd || 0), Number(openingBs || 0));
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  const handleCloseReg = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await onCloseRegister(Number(countedUsd || 0), Number(countedBs || 0), notes);
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddMov = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onAddCashMovement || !movAmount) return;
    setSubmitting(true);
    try {
      await onAddCashMovement({
        type: movType,
        currency: movCurrency,
        amount: Number(movAmount || 0),
        reason: movReason.trim() || 'Movimiento de efectivo en caja',
      });
      setMovAmount('');
      setMovReason('');
    } finally {
      setSubmitting(false);
    }
  };

  const diffUsd = activeSession ? Number(countedUsd || 0) - activeSession.expectedUsd : 0;
  const diffBs = activeSession ? Number(countedBs || 0) - activeSession.expectedBs : 0;
  const regMovements = cashMovements.filter((m) => m.registerId === register.id);

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
      <div className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-xl overflow-hidden">
        <div className="px-5 py-3.5 bg-[#1E293B] text-white flex items-center justify-between">
          <div className="flex items-center gap-2">
            {isOpen ? <Unlock className="w-4 h-4 text-emerald-400" /> : <Lock className="w-4 h-4 text-amber-400" />}
            <h3 className="text-sm font-semibold">
              Control de {register.code} — {register.name}
            </h3>
          </div>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-slate-700 text-slate-300">
            <X className="w-4 h-4" />
          </button>
        </div>

        {isOpen && (
          <div className="px-5 pt-3 border-b border-slate-200 flex gap-2 bg-slate-50">
            <button
              type="button"
              onClick={() => setTab('ARQUEO')}
              className={`px-3 py-2 text-xs font-semibold border-b-2 transition-colors ${
                tab === 'ARQUEO' ? 'border-[#EA580C] text-[#EA580C]' : 'border-transparent text-slate-600'
              }`}
            >
              Arqueo, Cierre y Reporte X
            </button>
            <button
              type="button"
              onClick={() => setTab('MOVIMIENTOS')}
              className={`px-3 py-2 text-xs font-semibold border-b-2 transition-colors ${
                tab === 'MOVIMIENTOS' ? 'border-[#EA580C] text-[#EA580C]' : 'border-transparent text-slate-600'
              }`}
            >
              Movimientos de Efectivo ({regMovements.length})
            </button>
          </div>
        )}

        <div className="p-5 max-h-[78vh] overflow-y-auto">
          {!isOpen ? (
            <form onSubmit={handleOpen} className="space-y-4">
              <p className="text-xs text-slate-600">
                La caja se encuentra <span className="font-semibold text-red-700">CERRADA</span>. Ingrese el fondo inicial de efectivo para iniciar el turno.
              </p>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Fondo Inicial (USD)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={openingUsd}
                    onChange={(e) => setOpeningUsd(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono-num border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Fondo Inicial (Bs.)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={openingBs}
                    onChange={(e) => setOpeningBs(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono-num border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={onClose} className="px-4 py-2 text-xs font-medium text-slate-600 border border-slate-200 rounded-lg">
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 text-xs font-semibold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-lg flex items-center gap-1.5"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>{submitting ? 'Abriendo...' : 'Abrir Caja y Turno'}</span>
                </button>
              </div>
            </form>
          ) : tab === 'ARQUEO' ? (
            <form onSubmit={handleCloseReg} className="space-y-4">
              {activeSession && (
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 text-xs space-y-2">
                  <div className="flex justify-between">
                    <span className="text-slate-500">Cajero en turno:</span>
                    <span className="font-semibold text-slate-900">{activeSession.cashierName}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Apertura:</span>
                    <span className="font-mono-num text-slate-700">{formatDateTime(activeSession.openedAt)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Ventas registradas ({activeSession.salesCount}):</span>
                    <span className="font-mono-num font-semibold text-slate-900">
                      {formatUsd(activeSession.totalSalesUsd)} ({formatBs(activeSession.totalSalesUsd * exchangeRate)})
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-200">
                    <div>
                      <span className="text-slate-500 block">Efectivo Esperado USD</span>
                      <span className="font-mono-num font-bold text-slate-900">{formatUsd(activeSession.expectedUsd)}</span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Efectivo Esperado Bs.</span>
                      <span className="font-mono-num font-bold text-slate-900">{formatBs(activeSession.expectedBs)}</span>
                    </div>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Arqueo Contado (USD)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={countedUsd}
                    onChange={(e) => setCountedUsd(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono-num border border-slate-300 rounded-lg"
                  />
                  <span className={`text-[11px] font-mono-num mt-1 block ${Math.abs(diffUsd) < 0.01 ? 'text-emerald-700' : 'text-amber-700'}`}>
                    Diferencia: {diffUsd >= 0 ? '+' : ''}{formatUsd(diffUsd)}
                  </span>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Arqueo Contado (Bs.)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={countedBs}
                    onChange={(e) => setCountedBs(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono-num border border-slate-300 rounded-lg"
                  />
                  <span className={`text-[11px] font-mono-num mt-1 block ${Math.abs(diffBs) < 0.01 ? 'text-emerald-700' : 'text-amber-700'}`}>
                    Diferencia: {diffBs >= 0 ? '+' : ''}{formatBs(diffBs)}
                  </span>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Observaciones de Cierre</label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Ej: Cuadre exacto, lote punto de venta cerrado"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={onPrintXReport}
                  className="px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg flex items-center gap-1.5"
                >
                  <Calculator className="w-3.5 h-3.5" />
                  <span>Emitir Reporte X (Corte Parcial)</span>
                </button>
                <div className="flex items-center gap-2">
                  <button type="button" onClick={onClose} className="px-4 py-2 text-xs font-medium text-slate-600 border border-slate-200 rounded-lg">
                    Volver
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-4 py-2 text-xs font-semibold text-white bg-[#1E293B] hover:bg-slate-800 rounded-lg"
                  >
                    {submitting ? 'Cerrando...' : 'Cerrar Turno y Caja'}
                  </button>
                </div>
              </div>
            </form>
          ) : (
            <div className="space-y-4 text-xs">
              {onAddCashMovement && (
                <form onSubmit={handleAddMov} className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-3">
                  <div className="font-bold text-slate-800">Registrar Ingreso o Retiro de Efectivo</div>
                  <div className="grid grid-cols-3 gap-2">
                    <select
                      value={movType}
                      onChange={(e) => setMovType(e.target.value as typeof movType)}
                      className="px-2.5 py-2 border border-slate-300 rounded-lg bg-white"
                    >
                      <option value="INGRESO_EFECTIVO">Ingreso / Refuerzo (+)</option>
                      <option value="RETIRO_BOVEDA">Retiro a Bóveda (-)</option>
                      <option value="GASTO_CAJA_CHICA">Gasto / Vale (-)</option>
                    </select>
                    <select
                      value={movCurrency}
                      onChange={(e) => setMovCurrency(e.target.value as 'USD' | 'VES')}
                      className="px-2.5 py-2 border border-slate-300 rounded-lg bg-white"
                    >
                      <option value="USD">Dólares (USD)</option>
                      <option value="VES">Bolívares (Bs.)</option>
                    </select>
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      required
                      value={movAmount}
                      onChange={(e) => setMovAmount(e.target.value)}
                      placeholder="Monto"
                      className="px-2.5 py-2 font-mono-num border border-slate-300 rounded-lg bg-white"
                    />
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      required
                      value={movReason}
                      onChange={(e) => setMovReason(e.target.value)}
                      placeholder="Concepto (ej: Retiro parcial a bóveda, cambio de sencillo)"
                      className="flex-1 px-3 py-2 border border-slate-300 rounded-lg bg-white"
                    />
                    <button
                      type="submit"
                      disabled={submitting}
                      className="px-4 py-2 bg-[#EA580C] text-white font-semibold rounded-lg whitespace-nowrap"
                    >
                      Registrar
                    </button>
                  </div>
                </form>
              )}

              <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                {regMovements.length === 0 ? (
                  <div className="p-4 text-center text-slate-500">Sin movimientos de efectivo o reembolsos en esta caja.</div>
                ) : (
                  regMovements.map((m) => (
                    <div key={m.id} className="p-3 flex items-center justify-between gap-3">
                      <div className="flex items-start gap-2">
                        {m.type === 'INGRESO_EFECTIVO' ? (
                          <ArrowUpCircle className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                        ) : (
                          <ArrowDownCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                        )}
                        <div>
                          <div className="font-semibold text-slate-900">{m.reason}</div>
                          <div className="text-[11px] text-slate-500">
                            {m.type.replace(/_/g, ' ')} · {m.userName} · {formatDateTime(m.date)}
                          </div>
                        </div>
                      </div>
                      <div className={`font-mono-num font-bold ${m.type === 'INGRESO_EFECTIVO' ? 'text-emerald-700' : 'text-red-700'}`}>
                        {m.type === 'INGRESO_EFECTIVO' ? '+' : '-'}
                        {m.currency === 'USD' ? formatUsd(m.amount) : formatBs(m.amount)}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
