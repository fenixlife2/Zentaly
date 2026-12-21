import { useMemo, useState } from 'react';
import { ArrowRight, Calculator, Delete, Percent, X } from 'lucide-react';
import type { TaxRateType } from '../types.ts';
import { formatBs, formatUsd } from '../utils/formatters.ts';

interface ProductCalculatorPanelProps {
  exchangeRate: number;
  taxType: TaxRateType;
  currentCostUsd: string;
  currentPriceUsd: string;
  packFactor: number;
  onApplyCost: (val: string) => void;
  onApplyPrice: (val: string) => void;
  onApplyPackPrice: (val: string) => void;
  onApplyStock?: (val: string) => void;
  onClose?: () => void;
}

// Safe arithmetic expression parser (supports +, -, *, /, %, decimals, parens)
function evaluateSafeExpression(expr: string): number | null {
  const sanitized = expr.replace(/×/g, '*').replace(/÷/g, '/').replace(/,/g, '.').replace(/\s+/g, '');
  if (!sanitized || !/^[0-9+\-*/().%]+$/.test(sanitized)) return null;

  let pos = 0;
  const peek = () => sanitized[pos];
  const consume = () => sanitized[pos++];

  const parseNumber = (): number => {
    let start = pos;
    if (peek() === '+' || peek() === '-') consume();
    while (peek() && /[0-9.]/.test(peek())) consume();
    const numStr = sanitized.slice(start, pos);
    const val = Number(numStr);
    if (!Number.isFinite(val)) throw new Error('Invalid number');
    return val;
  };

  const parseFactor = (): number => {
    let val: number;
    if (peek() === '(') {
      consume();
      val = parseExpression();
      if (peek() === ')') consume();
    } else if (peek() === '-') {
      consume();
      val = -parseFactor();
    } else if (peek() === '+') {
      consume();
      val = parseFactor();
    } else {
      val = parseNumber();
    }
    while (peek() === '%') {
      consume();
      val = val / 100;
    }
    return val;
  };

  const parseTerm = (): number => {
    let left = parseFactor();
    while (peek() === '*' || peek() === '/') {
      const op = consume();
      const right = parseFactor();
      if (op === '*') left *= right;
      else {
        if (right === 0) throw new Error('Division by zero');
        left /= right;
      }
    }
    return left;
  };

  const parseExpression = (): number => {
    let left = parseTerm();
    while (peek() === '+' || peek() === '-') {
      const op = consume();
      const right = parseTerm();
      if (op === '+') left += right;
      else left -= right;
    }
    return left;
  };

  try {
    const result = parseExpression();
    if (pos !== sanitized.length || !Number.isFinite(result)) return null;
    return result;
  } catch {
    return null;
  }
}

export function ProductCalculatorPanel({
  exchangeRate,
  taxType,
  currentCostUsd,
  currentPriceUsd,
  packFactor,
  onApplyCost,
  onApplyPrice,
  onApplyPackPrice,
  onApplyStock,
  onClose,
}: ProductCalculatorPanelProps) {
  const safeRate = exchangeRate > 0 ? exchangeRate : 1;
  const ivaRate = taxType === 'general_16' ? 0.16 : taxType === 'reduced_8' ? 0.08 : 0;

  const [tab, setTab] = useState<'MARGEN' | 'ESTANDAR'>('MARGEN');

  // Margin calculator state
  const [inputCurrency, setInputCurrency] = useState<'USD' | 'VES'>('USD');
  const [rawBulkCost, setRawBulkCost] = useState(currentCostUsd || '10.00');
  const [unitsInBulk, setUnitsInBulk] = useState('1');
  const [freightPct, setFreightPct] = useState('0');
  const [marginPct, setMarginPct] = useState('30');
  const [marginMode, setMarginMode] = useState<'MARKUP' | 'MARGIN'>('MARKUP');
  const [appliedHint, setAppliedHint] = useState<string | null>(null);

  // Standard calculator state
  const [expr, setExpr] = useState(currentPriceUsd || '0');
  const [lastResult, setLastResult] = useState<number | null>(
    currentPriceUsd ? Number(currentPriceUsd) || 0 : 0,
  );

  const calc = useMemo(() => {
    const bulkVal = Math.max(0, Number(rawBulkCost || 0));
    const bulkUsd = inputCurrency === 'VES' ? bulkVal / safeRate : bulkVal;
    const units = Math.max(0.0001, Number(unitsInBulk || 1));
    const baseUnitCostUsd = bulkUsd / units;
    const freight = Math.max(0, Number(freightPct || 0)) / 100;
    const landedCostUsd = baseUnitCostUsd * (1 + freight);

    const m = Math.max(0, Number(marginPct || 0)) / 100;
    let pvpNetUsd = landedCostUsd;
    if (marginMode === 'MARKUP') {
      pvpNetUsd = landedCostUsd * (1 + m);
    } else {
      pvpNetUsd = m < 0.99 ? landedCostUsd / (1 - m) : landedCostUsd;
    }
    const profitUsd = pvpNetUsd - landedCostUsd;
    const ivaUsd = pvpNetUsd * ivaRate;
    const pvpWithIvaUsd = pvpNetUsd + ivaUsd;
    const packPriceSuggested = pvpNetUsd * (packFactor > 1 ? packFactor : 1);

    return {
      landedCostUsd,
      profitUsd,
      pvpNetUsd,
      ivaUsd,
      pvpWithIvaUsd,
      packPriceSuggested,
    };
  }, [rawBulkCost, inputCurrency, safeRate, unitsInBulk, freightPct, marginPct, marginMode, ivaRate, packFactor]);

  const flashHint = (msg: string) => {
    setAppliedHint(msg);
    setTimeout(() => setAppliedHint(null), 1800);
  };

  const stdResultValue = useMemo(() => {
    const parsed = evaluateSafeExpression(expr);
    if (parsed !== null) return parsed;
    return lastResult ?? 0;
  }, [expr, lastResult]);

  const pressKey = (k: string) => {
    if (k === 'C') {
      setExpr('0');
      setLastResult(0);
      return;
    }
    if (k === 'BACK') {
      setExpr((prev) => (prev.length <= 1 ? '0' : prev.slice(0, -1)));
      return;
    }
    if (k === '=') {
      const val = evaluateSafeExpression(expr);
      if (val !== null) {
        const rounded = Number(val.toFixed(4));
        setLastResult(rounded);
        setExpr(String(rounded));
      }
      return;
    }
    setExpr((prev) => (prev === '0' && /[0-9]/.test(k) ? k : prev + k));
  };

  return (
    <div className="bg-slate-50 border border-slate-300 rounded-xl flex flex-col overflow-hidden h-full">
      {/* Header */}
      <div className="px-3.5 py-2.5 bg-[#26323E] text-white flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Calculator className="w-4 h-4 text-[#EA580C] shrink-0" />
          <span className="text-xs font-bold truncate">Calculadora de Producto</span>
        </div>
        {onClose && (
          <button type="button" onClick={onClose} className="text-slate-300 hover:text-white p-0.5">
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* Tabs */}
      <div className="p-2 border-b border-slate-200 bg-white flex gap-1 shrink-0">
        <button
          type="button"
          onClick={() => setTab('MARGEN')}
          className={`flex-1 py-1.5 px-2 text-[11px] font-semibold rounded-md flex items-center justify-center gap-1 transition-colors ${
            tab === 'MARGEN' ? 'bg-[#EA580C] text-white' : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          <Percent className="w-3 h-3" />
          <span>Costos y Margen</span>
        </button>
        <button
          type="button"
          onClick={() => setTab('ESTANDAR')}
          className={`flex-1 py-1.5 px-2 text-[11px] font-semibold rounded-md flex items-center justify-center gap-1 transition-colors ${
            tab === 'ESTANDAR' ? 'bg-[#EA580C] text-white' : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          <Calculator className="w-3 h-3" />
          <span>Estándar</span>
        </button>
      </div>

      {/* Body */}
      <div className="p-3 space-y-3 text-xs overflow-y-auto flex-1">
        {appliedHint && (
          <div className="px-2.5 py-1.5 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-md text-[11px] font-semibold text-center">
            {appliedHint}
          </div>
        )}

        {tab === 'MARGEN' ? (
          <>
            {/* Cost input + Currency + Bulk divisor */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="font-semibold text-slate-700 text-[11px]">Costo Compra / Bulto</label>
                <div className="inline-flex rounded border border-slate-300 overflow-hidden text-[10px] font-bold">
                  <button
                    type="button"
                    onClick={() => setInputCurrency('USD')}
                    className={`px-2 py-0.5 ${inputCurrency === 'USD' ? 'bg-[#1E293B] text-white' : 'bg-white text-slate-600'}`}
                  >
                    USD
                  </button>
                  <button
                    type="button"
                    onClick={() => setInputCurrency('VES')}
                    className={`px-2 py-0.5 ${inputCurrency === 'VES' ? 'bg-[#1E293B] text-white' : 'bg-white text-slate-600'}`}
                  >
                    Bs.
                  </button>
                </div>
              </div>
              <input
                type="number"
                step="any"
                min="0"
                value={rawBulkCost}
                onChange={(e) => setRawBulkCost(e.target.value)}
                className="w-full px-2.5 py-1.5 font-mono-num bg-white border border-slate-300 rounded-lg text-xs font-semibold"
              />
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">Unid. en Bulto (÷)</label>
                  <input
                    type="number"
                    step="any"
                    min="0.01"
                    value={unitsInBulk}
                    onChange={(e) => setUnitsInBulk(e.target.value)}
                    className="w-full px-2 py-1 font-mono-num bg-white border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">Flete / Gastos (%)</label>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    value={freightPct}
                    onChange={(e) => setFreightPct(e.target.value)}
                    className="w-full px-2 py-1 font-mono-num bg-white border border-slate-300 rounded-md"
                  />
                </div>
              </div>
            </div>

            {/* Margin Mode & Presets */}
            <div className="space-y-2 border-t border-slate-200 pt-2.5">
              <div className="flex items-center justify-between gap-2">
                <label className="font-semibold text-slate-700 text-[11px]">Ganancia (%)</label>
                <select
                  value={marginMode}
                  onChange={(e) => setMarginMode(e.target.value as 'MARKUP' | 'MARGIN')}
                  className="px-1.5 py-0.5 text-[10px] font-semibold border border-slate-300 rounded bg-white"
                >
                  <option value="MARKUP">Sobre Costo</option>
                  <option value="MARGIN">Sobre Venta</option>
                </select>
              </div>
              <input
                type="number"
                step="0.5"
                min="0"
                value={marginPct}
                onChange={(e) => setMarginPct(e.target.value)}
                className="w-full px-2.5 py-1.5 font-mono-num bg-white border border-slate-300 rounded-lg font-semibold"
              />
              <div className="grid grid-cols-4 gap-1">
                {['15', '20', '25', '30', '35', '40', '50', '100'].map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    onClick={() => setMarginPct(pct)}
                    className={`py-1 rounded text-[10px] font-mono-num font-bold border transition-colors ${
                      marginPct === pct
                        ? 'bg-[#26323E] text-white border-[#26323E]'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                    }`}
                  >
                    {pct}%
                  </button>
                ))}
              </div>
            </div>

            {/* Breakdown */}
            <div className="bg-white border border-slate-200 rounded-lg p-2.5 space-y-1.5 text-[11px]">
              <div className="flex justify-between font-mono-num">
                <span className="font-sans text-slate-600">Costo Unit. Real:</span>
                <span className="font-bold text-slate-900">{formatUsd(calc.landedCostUsd)}</span>
              </div>
              <div className="flex justify-between font-mono-num text-[10px] text-slate-500">
                <span className="font-sans">Equiv. BCV ({safeRate.toFixed(2)}):</span>
                <span>{formatBs(calc.landedCostUsd * safeRate)}</span>
              </div>
              <div className="flex justify-between font-mono-num border-t border-slate-100 pt-1">
                <span className="font-sans text-emerald-700 font-medium">Ganancia Neta:</span>
                <span className="font-bold text-emerald-700">+{formatUsd(calc.profitUsd)}</span>
              </div>
              <div className="flex justify-between font-mono-num">
                <span className="font-sans text-slate-700">PVP Sin IVA:</span>
                <span className="font-bold text-slate-900">{formatUsd(calc.pvpNetUsd)}</span>
              </div>
              <div className="flex justify-between font-mono-num text-[10px] text-slate-500">
                <span className="font-sans">IVA ({(ivaRate * 100).toFixed(0)}%):</span>
                <span>+{formatUsd(calc.ivaUsd)}</span>
              </div>
              <div className="flex justify-between font-mono-num border-t border-slate-200 pt-1.5 text-xs">
                <span className="font-sans font-bold text-slate-900">Final c/IVA:</span>
                <span className="font-bold text-[#EA580C]">{formatUsd(calc.pvpWithIvaUsd)}</span>
              </div>
              <div className="text-right font-mono-num text-[10px] text-slate-500">
                {formatBs(calc.pvpWithIvaUsd * safeRate)}
              </div>
            </div>

            {/* 1-Click Apply Buttons */}
            <div className="space-y-1.5">
              <button
                type="button"
                onClick={() => {
                  onApplyCost(calc.landedCostUsd.toFixed(2));
                  flashHint(`Costo aplicado: ${formatUsd(calc.landedCostUsd)}`);
                }}
                className="w-full py-1.5 px-2.5 bg-white hover:bg-slate-100 border border-slate-300 rounded-lg text-[11px] font-semibold text-slate-800 flex items-center justify-between"
              >
                <span>Aplicar Costo Unit.</span>
                <span className="font-mono-num flex items-center gap-1 text-[#1E293B]">
                  {formatUsd(calc.landedCostUsd)} <ArrowRight className="w-3 h-3" />
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onApplyPrice(calc.pvpNetUsd.toFixed(2));
                  flashHint(`PVP sin IVA aplicado: ${formatUsd(calc.pvpNetUsd)}`);
                }}
                className="w-full py-1.5 px-2.5 bg-[#EA580C] hover:bg-[#C2410C] text-white rounded-lg text-[11px] font-semibold flex items-center justify-between"
              >
                <span>Aplicar PVP (Sin IVA)</span>
                <span className="font-mono-num flex items-center gap-1">
                  {formatUsd(calc.pvpNetUsd)} <ArrowRight className="w-3 h-3" />
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onApplyPrice(calc.pvpWithIvaUsd.toFixed(2));
                  flashHint(`PVP c/IVA aplicado: ${formatUsd(calc.pvpWithIvaUsd)}`);
                }}
                className="w-full py-1.5 px-2.5 bg-[#1E293B] hover:bg-slate-800 text-white rounded-lg text-[11px] font-semibold flex items-center justify-between"
              >
                <span>Aplicar PVP (Con IVA)</span>
                <span className="font-mono-num flex items-center gap-1">
                  {formatUsd(calc.pvpWithIvaUsd)} <ArrowRight className="w-3 h-3" />
                </span>
              </button>
              {packFactor > 1 && (
                <button
                  type="button"
                  onClick={() => {
                    onApplyPackPrice(calc.packPriceSuggested.toFixed(2));
                    flashHint(`Empaque aplicado: ${formatUsd(calc.packPriceSuggested)}`);
                  }}
                  className="w-full py-1.5 px-2.5 bg-white hover:bg-slate-100 border border-slate-300 rounded-lg text-[11px] font-semibold text-slate-700 flex items-center justify-between"
                >
                  <span>Empaque (×{packFactor})</span>
                  <span className="font-mono-num flex items-center gap-1">
                    {formatUsd(calc.packPriceSuggested)} <ArrowRight className="w-3 h-3" />
                  </span>
                </button>
              )}
            </div>
          </>
        ) : (
          /* STANDARD KEYPAD CALCULATOR */
          <div className="space-y-2.5">
            <div className="bg-[#1E293B] text-white rounded-lg p-3 text-right space-y-1">
              <input
                type="text"
                value={expr}
                onChange={(e) => setExpr(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    pressKey('=');
                  }
                }}
                className="w-full bg-transparent text-right font-mono-num text-xs text-slate-300 outline-none"
                aria-label="Expresión de calculadora"
              />
              <div className="font-mono-num text-xl font-bold tracking-tight truncate">
                {new Intl.NumberFormat('es-VE', { maximumFractionDigits: 4 }).format(stdResultValue)}
              </div>
              <div className="font-mono-num text-[10px] text-slate-300 flex justify-between pt-1 border-t border-slate-700">
                <span>Bs.→USD: {formatUsd(stdResultValue / safeRate)}</span>
                <span>USD→Bs.: {formatBs(stdResultValue * safeRate)}</span>
              </div>
            </div>

            <div className="grid grid-cols-4 gap-1.5">
              {[
                { label: 'C', val: 'C', cls: 'bg-red-50 text-red-700 border-red-200 hover:bg-red-100' },
                { label: '(', val: '(', cls: 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100' },
                { label: ')', val: ')', cls: 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100' },
                { label: '÷', val: '÷', cls: 'bg-slate-200 text-slate-900 border-slate-300 hover:bg-slate-300' },
                { label: '7', val: '7', cls: 'bg-white text-slate-900 border-slate-300 hover:bg-slate-100' },
                { label: '8', val: '8', cls: 'bg-white text-slate-900 border-slate-300 hover:bg-slate-100' },
                { label: '9', val: '9', cls: 'bg-white text-slate-900 border-slate-300 hover:bg-slate-100' },
                { label: '×', val: '×', cls: 'bg-slate-200 text-slate-900 border-slate-300 hover:bg-slate-300' },
                { label: '4', val: '4', cls: 'bg-white text-slate-900 border-slate-300 hover:bg-slate-100' },
                { label: '5', val: '5', cls: 'bg-white text-slate-900 border-slate-300 hover:bg-slate-100' },
                { label: '6', val: '6', cls: 'bg-white text-slate-900 border-slate-300 hover:bg-slate-100' },
                { label: '-', val: '-', cls: 'bg-slate-200 text-slate-900 border-slate-300 hover:bg-slate-300' },
                { label: '1', val: '1', cls: 'bg-white text-slate-900 border-slate-300 hover:bg-slate-100' },
                { label: '2', val: '2', cls: 'bg-white text-slate-900 border-slate-300 hover:bg-slate-100' },
                { label: '3', val: '3', cls: 'bg-white text-slate-900 border-slate-300 hover:bg-slate-100' },
                { label: '+', val: '+', cls: 'bg-slate-200 text-slate-900 border-slate-300 hover:bg-slate-300' },
                { label: '0', val: '0', cls: 'bg-white text-slate-900 border-slate-300 hover:bg-slate-100' },
                { label: '.', val: '.', cls: 'bg-white text-slate-900 border-slate-300 hover:bg-slate-100' },
                { label: '%', val: '%', cls: 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100' },
                { label: '=', val: '=', cls: 'bg-[#EA580C] text-white border-[#EA580C] hover:bg-[#C2410C]' },
              ].map((b) => (
                <button
                  key={b.label}
                  type="button"
                  onClick={() => pressKey(b.val)}
                  className={`py-2 rounded-lg font-mono-num text-sm font-bold border transition-colors ${b.cls}`}
                >
                  {b.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => pressKey('BACK')}
              className="w-full py-1.5 bg-white hover:bg-slate-100 border border-slate-300 rounded-lg text-[11px] font-semibold text-slate-600 flex items-center justify-center gap-1"
            >
              <Delete className="w-3.5 h-3.5" />
              <span>Borrar último dígito</span>
            </button>

            <div className="space-y-1.5 pt-1 border-t border-slate-200">
              <div className="text-[10px] font-bold uppercase text-slate-500">Enviar resultado al formulario</div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    onApplyCost(Math.max(0, stdResultValue).toFixed(2));
                    flashHint(`Costo USD: ${Math.max(0, stdResultValue).toFixed(2)}`);
                  }}
                  className="py-1.5 px-2 bg-white hover:bg-slate-100 border border-slate-300 rounded-md text-[11px] font-semibold text-slate-800"
                >
                  → Costo ($)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onApplyPrice(Math.max(0, stdResultValue).toFixed(2));
                    flashHint(`PVP USD: ${Math.max(0, stdResultValue).toFixed(2)}`);
                  }}
                  className="py-1.5 px-2 bg-[#EA580C] hover:bg-[#C2410C] text-white rounded-md text-[11px] font-semibold"
                >
                  → PVP ($)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const usd = Math.max(0, stdResultValue / safeRate);
                    onApplyCost(usd.toFixed(2));
                    flashHint(`Bs.→Costo USD: ${usd.toFixed(2)}`);
                  }}
                  className="py-1.5 px-2 bg-white hover:bg-slate-100 border border-slate-300 rounded-md text-[10px] font-semibold text-slate-700"
                >
                  Bs→Costo ($)
                </button>
                {onApplyStock && (
                  <button
                    type="button"
                    onClick={() => {
                      const s = Math.max(0, stdResultValue);
                      onApplyStock(String(Number(s.toFixed(2))));
                      flashHint(`Stock Fiscal: ${Number(s.toFixed(2))}`);
                    }}
                    className="py-1.5 px-2 bg-white hover:bg-slate-100 border border-slate-300 rounded-md text-[10px] font-semibold text-slate-700"
                  >
                    → Stock Fiscal
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
