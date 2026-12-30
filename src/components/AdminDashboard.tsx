import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownCircle,
  ArrowUpCircle,
  Calendar,
  Download,
  Eye,
  MonitorCheck,
  Printer,
  RotateCcw,
  TrendingUp,
  Wallet,
  X,
} from 'lucide-react';
import type {
  BusinessSettings,
  CashMovement,
  CashRegister,
  ExchangeRatesState,
  PrinterConfig,
  Product,
  PaymentBreakdown,
  RegisterSession,
  SaleRecord,
} from '../types.ts';
import { exportCsvForAccountant, formatBs, formatDateTime, formatUsd } from '../utils/formatters.ts';
import { ReceiptPrintModal } from './ReceiptPrintModal.tsx';

interface AdminDashboardProps {
  settings: BusinessSettings;
  rates: ExchangeRatesState;
  registers: CashRegister[];
  sessions: RegisterSession[];
  sales: SaleRecord[];
  products: Product[];
  printers: PrinterConfig[];
  cashMovements?: CashMovement[];
  onVoidSale: (saleId: string) => Promise<void>;
  onRefundSale: (saleId: string, refundBreakdown: PaymentBreakdown) => Promise<void>;
  onOpenRegisterControl: (registerId: string) => void;
}

export function AdminDashboard({
  settings,
  rates,
  registers,
  sessions,
  sales,
  products,
  printers,
  cashMovements = [],
  onVoidSale,
  onRefundSale,
  onOpenRegisterControl,
}: AdminDashboardProps) {
  const [selectedRegisterFilter, setSelectedRegisterFilter] = useState<string>('ALL');
  const [periodFilter, setPeriodFilter] = useState<'HOY' | 'SEMANA' | 'MES' | 'TODO'>('TODO');
  const [docTypeFilter, setDocTypeFilter] = useState<'ALL' | 'FISCAL' | 'NO_FISCAL'>('ALL');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [previewSale, setPreviewSale] = useState<SaleRecord | null>(null);
  const [detailSale, setDetailSale] = useState<SaleRecord | null>(null);
  const [refundTarget, setRefundTarget] = useState<SaleRecord | null>(null);
  const [refundBusy, setRefundBusy] = useState(false);
  const [refundError, setRefundError] = useState('');
  const [refundAmounts, setRefundAmounts] = useState<PaymentBreakdown>({
    efectivoUsd: 0, efectivoBs: 0, puntoDebitoBs: 0, biopagoBs: 0,
    transferenciaBs: 0, pagoMovilBs: 0, zelleUsd: 0, casheaUsd: 0, creditoUsd: 0,
  });
  const openRefundDialog = (sale: SaleRecord) => {
    setRefundTarget(sale);
    setRefundError('');
    setRefundAmounts({
      efectivoUsd: sale.paymentBreakdown.efectivoUsd || 0,
      efectivoBs: sale.paymentBreakdown.efectivoBs || 0,
      puntoDebitoBs: sale.paymentBreakdown.puntoDebitoBs || 0,
      biopagoBs: sale.paymentBreakdown.biopagoBs || 0,
      transferenciaBs: sale.paymentBreakdown.transferenciaBs || 0,
      pagoMovilBs: sale.paymentBreakdown.pagoMovilBs || 0,
      zelleUsd: sale.paymentBreakdown.zelleUsd || 0,
      casheaUsd: sale.paymentBreakdown.casheaUsd || 0,
      creditoUsd: 0,
    });
  };
  const submitRefund = async () => {
    if (!refundTarget) return;
    setRefundBusy(true);
    setRefundError('');
    try {
      await onRefundSale(refundTarget.id, refundAmounts);
      setRefundTarget(null);
    } catch (error) {
      setRefundError(error instanceof Error ? error.message : 'No se pudo registrar el reembolso.');
    } finally {
      setRefundBusy(false);
    }
  };

  const filteredSales = useMemo(() => {
    const now = Date.now();
    return sales.filter((s) => {
      if (s.documentKind === 'COTIZACION') return false;
      if (selectedRegisterFilter !== 'ALL' && s.registerId !== selectedRegisterFilter) return false;
      if (docTypeFilter === 'FISCAL' && !s.isFiscal) return false;
      if (docTypeFilter === 'NO_FISCAL' && s.isFiscal) return false;

      const t = new Date(s.date).getTime();
      if (periodFilter === 'HOY') {
        if (s.date.slice(0, 10) !== new Date().toISOString().slice(0, 10)) return false;
      } else if (periodFilter === 'SEMANA') {
        if (now - t > 7 * 86400 * 1000) return false;
      } else if (periodFilter === 'MES') {
        if (now - t > 30 * 86400 * 1000) return false;
      }
      if (dateFrom && s.date.slice(0, 10) < dateFrom) return false;
      if (dateTo && s.date.slice(0, 10) > dateTo) return false;
      return true;
    });
  }, [sales, selectedRegisterFilter, periodFilter, docTypeFilter, dateFrom, dateTo]);

  const metrics = useMemo(() => {
    const valid = filteredSales.filter((s) => s.status === 'COMPLETADA');
    const totalUsd = valid.reduce((a, s) => a + s.totalUsd, 0);
    const fiscalUsd = valid.filter((s) => s.isFiscal).reduce((a, s) => a + s.totalUsd, 0);
    const noFiscalUsd = valid.filter((s) => !s.isFiscal).reduce((a, s) => a + s.totalUsd, 0);
    const totalIvaUsd = valid.reduce((a, s) => a + s.iva16Usd + s.iva8Usd, 0);
    const totalIgtfUsd = valid.reduce((a, s) => a + s.igtf3Usd, 0);

    const payTotals = valid.reduce(
      (acc, s) => {
        const p = s.paymentBreakdown;
        acc.efectivoUsd += p.efectivoUsd || 0;
        acc.efectivoBs += p.efectivoBs || 0;
        acc.puntoBs += p.puntoDebitoBs || 0;
        acc.biopagoBs += p.biopagoBs || 0;
        acc.transferenciaBs += p.transferenciaBs || 0;
        acc.pagoMovilBs += p.pagoMovilBs || 0;
        acc.zelleUsd += p.zelleUsd || 0;
        acc.casheaUsd += p.casheaUsd || 0;
        acc.creditoUsd += p.creditoUsd || 0;
        return acc;
      },
      { efectivoUsd: 0, efectivoBs: 0, puntoBs: 0, biopagoBs: 0, transferenciaBs: 0, pagoMovilBs: 0, zelleUsd: 0, casheaUsd: 0, creditoUsd: 0 },
    );

    return {
      count: valid.length,
      totalUsd,
      totalVes: totalUsd * rates.bcvUsd,
      fiscalUsd,
      noFiscalUsd,
      totalIvaUsd,
      totalIgtfUsd,
      payTotals,
    };
  }, [filteredSales, rates.bcvUsd]);

  const registerBreakdown = useMemo(() => {
    return registers.map((reg) => {
      const regSales = filteredSales.filter((s) => s.registerId === reg.id && s.status === 'COMPLETADA');
      const fiscal = regSales.filter((s) => s.isFiscal).reduce((a, s) => a + s.totalUsd, 0);
      const noFiscal = regSales.filter((s) => !s.isFiscal).reduce((a, s) => a + s.totalUsd, 0);
      return {
        register: reg,
        count: regSales.length,
        fiscal,
        noFiscal,
        total: fiscal + noFiscal,
      };
    });
  }, [registers, filteredSales]);

  const lowStockProducts = useMemo(() => {
    return products.filter((p) => p.stockFiscal + p.stockNoFiscal <= p.minStock);
  }, [products]);

  const filteredSessions = useMemo(() => {
    return sessions.filter((s) => selectedRegisterFilter === 'ALL' || s.registerId === selectedRegisterFilter);
  }, [sessions, selectedRegisterFilter]);

  const filteredCashMovements = useMemo(() => {
    return cashMovements.filter(
      (m) => selectedRegisterFilter === 'ALL' || m.registerId === selectedRegisterFilter,
    );
  }, [cashMovements, selectedRegisterFilter]);

  const handleExportSalesCsv = () => {
    exportCsvForAccountant(
      `ventas_cajas_${new Date().toISOString().slice(0, 10)}.csv`,
      [
        'Fecha',
        'Caja',
        'Cajero',
        'Documento',
        'Nro Factura',
        'Nro Control',
        'RIF/CI',
        'Cliente',
        'Tipo',
        'Tasa BCV',
        'Subtotal USD',
        'IVA USD',
        'IGTF USD',
        'Total USD',
        'Total Bs',
        'Recibido USD',
        'Vuelto USD',
        'Recibido Bs',
        'Vuelto Bs',
        'Método de Pago',
        'Efectivo USD',
        'Efectivo Bs',
        'Tarjeta / Punto Bs',
        'Biopago Bs',
        'Transferencia Bs',
        'Pago Móvil Bs',
        'Zelle USD',
        'Cashea USD',
        'Crédito USD',
        'Estado',
        'Estado Reembolso',
        'Fecha Reembolso',
        'Responsable Reembolso',
      ],
      filteredSales.map((s) => [
        formatDateTime(s.date),
        s.registerName,
        s.cashierName,
        s.documentKind,
        s.invoiceNumber,
        s.controlNumber,
        s.clientRif,
        s.clientName,
        s.isFiscal ? 'FISCAL' : 'NO FISCAL',
        s.exchangeRateUsed.toFixed(2),
        s.subtotalUsd.toFixed(2),
        (s.iva16Usd + s.iva8Usd).toFixed(2),
        s.igtf3Usd.toFixed(2),
        s.totalUsd.toFixed(2),
        s.totalVes.toFixed(2),
        s.amountReceivedUsd.toFixed(2),
        s.changeUsd.toFixed(2),
        (s.amountReceivedBs || 0).toFixed(2),
        (s.changeBs || 0).toFixed(2),
        s.paymentMethod,
        (s.paymentBreakdown.efectivoUsd || 0).toFixed(2),
        (s.paymentBreakdown.efectivoBs || 0).toFixed(2),
        (s.paymentBreakdown.puntoDebitoBs || 0).toFixed(2),
        (s.paymentBreakdown.biopagoBs || 0).toFixed(2),
        (s.paymentBreakdown.transferenciaBs || 0).toFixed(2),
        (s.paymentBreakdown.pagoMovilBs || 0).toFixed(2),
        (s.paymentBreakdown.zelleUsd || 0).toFixed(2),
        (s.paymentBreakdown.casheaUsd || 0).toFixed(2),
        (s.paymentBreakdown.creditoUsd || 0).toFixed(2),
        s.status,
        s.refundStatus || 'SIN TRAZABILIDAD',
        s.refundedAt || '',
        s.refundedByName || '',
      ]),
    );
  };

  return (
    <div className="w-full p-3 sm:p-4 lg:p-5 2xl:p-6 max-w-[2400px] mx-auto space-y-5">
      {/* Header & Global Period/Caja Filters */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Panel de Ventas, Cajas y Control en Tiempo Real</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Consulte ventas, cierres de caja por período, arqueos, movimientos de efectivo e inventario dual en toda la red de cajas.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={selectedRegisterFilter}
            onChange={(e) => setSelectedRegisterFilter(e.target.value)}
            className="px-3 py-2 text-xs font-semibold bg-white border border-slate-300 rounded-lg text-slate-800"
          >
            <option value="ALL">Todas las Cajas</option>
            {registers.map((r) => (
              <option key={r.id} value={r.id}>
                {r.code} — {r.name}
              </option>
            ))}
          </select>

          <div className="flex items-center bg-slate-200/70 p-0.5 rounded-lg border border-slate-300">
            {(['HOY', 'SEMANA', 'MES', 'TODO'] as const).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setPeriodFilter(p)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                  periodFilter === p ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {p === 'HOY' ? 'Hoy' : p === 'SEMANA' ? '7 Días' : p === 'MES' ? '30 Días' : 'Todo'}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleExportSalesCsv}
            className="px-3.5 py-2 bg-[#1E293B] hover:bg-slate-800 text-white text-xs font-semibold rounded-lg flex items-center gap-1.5 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Exportar Ventas (Contador)</span>
          </button>
        </div>
      </div>

      {/* Custom Date & Fiscal Scope Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <span className="font-semibold text-slate-700 flex items-center gap-1.5">
            <Calendar className="w-3.5 h-3.5 text-slate-400" />
            <span>Rango exacto:</span>
          </span>
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            className="px-2.5 py-1.5 border border-slate-300 rounded-md font-mono-num text-xs"
          />
          <span className="text-slate-400">a</span>
          <input
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            className="px-2.5 py-1.5 border border-slate-300 rounded-md font-mono-num text-xs"
          />
          {(dateFrom || dateTo) && (
            <button
              type="button"
              onClick={() => {
                setDateFrom('');
                setDateTo('');
              }}
              className="text-xs text-[#EA580C] font-medium hover:underline"
            >
              Limpiar fechas
            </button>
          )}
        </div>

        <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-lg border border-slate-200">
          {([
            { id: 'ALL', label: 'Fiscal + No Fiscal' },
            { id: 'FISCAL', label: 'Solo Fiscal' },
            { id: 'NO_FISCAL', label: 'Solo No Fiscal' },
          ] as const).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setDocTypeFilter(opt.id)}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                docTypeFilter === opt.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">Ventas Totales ({metrics.count} docs)</div>
          <div className="font-mono-num text-2xl font-bold text-slate-900 mt-1">{formatUsd(metrics.totalUsd)}</div>
          <div className="font-mono-num text-xs text-slate-500 mt-0.5">{formatBs(metrics.totalVes)}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">Facturación Fiscal SENIAT</div>
          <div className="font-mono-num text-2xl font-bold text-[#1E293B] mt-1">{formatUsd(metrics.fiscalUsd)}</div>
          <div className="font-mono-num text-xs text-slate-500 mt-0.5">
            IVA: {formatUsd(metrics.totalIvaUsd)} · IGTF: {formatUsd(metrics.totalIgtfUsd)}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">Notas de Entrega No Fiscales</div>
          <div className="font-mono-num text-2xl font-bold text-[#EA580C] mt-1">{formatUsd(metrics.noFiscalUsd)}</div>
          <div className="font-mono-num text-xs text-slate-500 mt-0.5">{formatBs(metrics.noFiscalUsd * rates.bcvUsd)}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">Alertas Stock Mínimo</div>
          <div className="font-mono-num text-2xl font-bold text-slate-900 mt-1">{lowStockProducts.length}</div>
          <div className="text-xs text-slate-500 mt-0.5">
            {lowStockProducts.length === 0 ? 'Inventario óptimo en tiempo real' : 'Productos requieren reposición'}
          </div>
        </div>
      </div>

      {/* Comparative Summary by Register + Payment Methods Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900">Resumen Comparativo por Caja (Período Seleccionado)</h2>
            <span className="text-[11px] text-slate-500">{registers.length} cajas configuradas</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {registerBreakdown.map(({ register: reg, count, fiscal, noFiscal, total }) => (
              <div
                key={reg.id}
                onClick={() => setSelectedRegisterFilter((prev) => (prev === reg.id ? 'ALL' : reg.id))}
                className={`p-3.5 rounded-lg border cursor-pointer transition-colors ${
                  selectedRegisterFilter === reg.id
                    ? 'border-[#EA580C] bg-orange-50/40'
                    : 'border-slate-200 hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-900">{reg.code}</span>
                  <span
                    className={`text-[10px] font-bold ${
                      reg.status === 'ABIERTA' ? 'text-emerald-700' : 'text-slate-500'
                    }`}
                  >
                    {reg.status}
                  </span>
                </div>
                <div className="font-mono-num text-lg font-bold text-slate-900 mt-1">{formatUsd(total)}</div>
                <div className="text-[11px] text-slate-500 mt-1 space-y-0.5 font-mono-num">
                  <div className="flex justify-between">
                    <span>Fiscal:</span>
                    <span className="text-slate-800">{formatUsd(fiscal)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>No Fiscal:</span>
                    <span className="text-[#EA580C]">{formatUsd(noFiscal)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Docs emitidos:</span>
                    <span>{count}</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Wallet className="w-4 h-4 text-[#EA580C]" />
              <span>Recaudación por Método de Pago</span>
            </h2>
          </div>
          <div className="space-y-2 text-xs">
            <div className="flex items-center justify-between py-1.5 border-b border-slate-100">
              <span className="text-slate-600">Efectivo USD ($)</span>
              <span className="font-mono-num font-bold text-slate-900">{formatUsd(metrics.payTotals.efectivoUsd)}</span>
            </div>
            <div className="flex items-center justify-between py-1.5 border-b border-slate-100">
              <span className="text-slate-600">Efectivo Bolívares (Bs.)</span>
              <span className="font-mono-num font-bold text-slate-900">{formatBs(metrics.payTotals.efectivoBs)}</span>
            </div>
            <div className="flex items-center justify-between py-1.5 border-b border-slate-100">
              <span className="text-slate-600">Tarjeta / Punto de pago (Bs.)</span>
              <span className="font-mono-num font-bold text-slate-900">{formatBs(metrics.payTotals.puntoBs)}</span>
            </div>
            <div className="flex items-center justify-between py-1.5 border-b border-slate-100">
              <span className="text-slate-600">Biopago (Bs.)</span>
              <span className="font-mono-num font-bold text-slate-900">{formatBs(metrics.payTotals.biopagoBs)}</span>
            </div>
            <div className="flex items-center justify-between py-1.5 border-b border-slate-100">
              <span className="text-slate-600">Transferencia (Bs.)</span>
              <span className="font-mono-num font-bold text-slate-900">{formatBs(metrics.payTotals.transferenciaBs)}</span>
            </div>
            <div className="flex items-center justify-between py-1.5 border-b border-slate-100">
              <span className="text-slate-600">Pago Móvil (Bs.)</span>
              <span className="font-mono-num font-bold text-slate-900">{formatBs(metrics.payTotals.pagoMovilBs)}</span>
            </div>
            <div className="flex items-center justify-between py-1.5 border-b border-slate-100">
              <span className="text-slate-600">Zelle ($)</span>
              <span className="font-mono-num font-bold text-slate-900">{formatUsd(metrics.payTotals.zelleUsd)}</span>
            </div>
            <div className="flex items-center justify-between py-1.5 border-b border-slate-100">
              <span className="text-slate-600">Cashea ($ equivalente)</span>
              <span className="font-mono-num font-bold text-slate-900">{formatUsd(metrics.payTotals.casheaUsd)}</span>
            </div>
            <div className="flex items-center justify-between py-1.5">
              <span className="text-slate-600">Crédito del cliente ($)</span>
              <span className="font-mono-num font-bold text-slate-900">{formatUsd(metrics.payTotals.creditoUsd)}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Cajas Status & Arqueos */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <MonitorCheck className="w-4 h-4 text-[#EA580C]" />
              <span>Estado de Cajas en Tiempo Real</span>
            </h2>
          </div>
          <div className="divide-y divide-slate-200">
            {registers.map((reg) => {
              const sess = sessions.find((s) => s.id === reg.currentSessionId);
              const prt = printers.find((p) => p.id === reg.printerId);
              return (
                <div key={reg.id} className="p-4 flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-slate-900">{reg.code}</span>
                      <span
                        className={`text-[11px] font-semibold ${
                          reg.status === 'ABIERTA' ? 'text-emerald-700' : 'text-slate-500'
                        }`}
                      >
                        · {reg.status}
                      </span>
                    </div>
                    <div className="text-xs text-slate-500 mt-0.5 truncate">
                      {reg.status === 'ABIERTA'
                        ? `Cajero: ${reg.currentCashierName} · Turno: ${formatUsd(sess?.totalSalesUsd || 0)}`
                        : 'Sin turno activo'}
                    </div>
                    <div className="text-[11px] text-slate-400 truncate mt-0.5">
                      Impresora: {prt?.brandLabel || 'Sin asignar'}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenRegisterControl(reg.id)}
                    className="px-3 py-1.5 text-xs font-semibold border border-slate-300 hover:bg-slate-50 rounded-lg text-slate-700 whitespace-nowrap shrink-0"
                  >
                    {reg.status === 'ABIERTA' ? 'Arqueo / Movs' : 'Abrir Caja'}
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        {/* Historial de Turnos / Cierres por Caja */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-[#EA580C]" />
              <span>Turnos y Cierres por Caja</span>
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-500 uppercase">
                  <th className="py-2.5 px-4">Caja / Cajero</th>
                  <th className="py-2.5 px-3">Apertura / Cierre</th>
                  <th className="py-2.5 px-3 text-right">Fiscal</th>
                  <th className="py-2.5 px-3 text-right">No Fiscal</th>
                  <th className="py-2.5 px-3 text-right">Total Turno</th>
                  <th className="py-2.5 px-4 text-right">Estado / Dif.</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredSessions.map((sess) => (
                  <tr key={sess.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4">
                      <div className="font-semibold text-slate-900">{sess.registerCode}</div>
                      <div className="text-[11px] text-slate-500">{sess.cashierName}</div>
                    </td>
                    <td className="py-2.5 px-3 font-mono-num text-[11px] text-slate-600">
                      <div>A: {formatDateTime(sess.openedAt)}</div>
                      {sess.closedAt && <div>C: {formatDateTime(sess.closedAt)}</div>}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono-num text-slate-800">
                      {formatUsd(sess.totalFiscalUsd)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono-num text-slate-800">
                      {formatUsd(sess.totalNoFiscalUsd)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono-num font-bold text-slate-900">
                      {formatUsd(sess.totalSalesUsd)}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono-num">
                      {sess.status === 'ABIERTA' ? (
                        <span className="text-emerald-700 font-semibold">Abierta</span>
                      ) : (
                        <span className="text-slate-700">
                          Cerrada ({(sess.differenceUsd || 0) >= 0 ? '+' : ''}
                          {formatUsd(sess.differenceUsd || 0)})
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Movimientos de Efectivo en Gaveta */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <h2 className="text-sm font-bold text-slate-900">Movimientos de Efectivo en Gavetas (Ingresos / Retiros / Gastos / Reembolsos)</h2>
          <span className="text-xs text-slate-500">{filteredCashMovements.length} movimientos</span>
        </div>
        {filteredCashMovements.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            No hay movimientos de efectivo ni reembolsos registrados para las cajas seleccionadas. Puede registrar ingresos y retiros desde &quot;Arqueo / Movs&quot; de cada caja.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-500 uppercase">
                  <th className="py-2.5 px-4">Fecha</th>
                  <th className="py-2.5 px-3">Caja</th>
                  <th className="py-2.5 px-3">Tipo</th>
                  <th className="py-2.5 px-3">Motivo</th>
                  <th className="py-2.5 px-3">Usuario</th>
                  <th className="py-2.5 px-4 text-right">Monto</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredCashMovements.map((m) => (
                  <tr key={m.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4 font-mono-num text-[11px] text-slate-600">{formatDateTime(m.date)}</td>
                    <td className="py-2.5 px-3 font-semibold text-slate-800">{m.registerCode}</td>
                    <td className="py-2.5 px-3">
                      <span
                        className={`inline-flex items-center gap-1 font-semibold ${
                          m.type === 'INGRESO_EFECTIVO' ? 'text-emerald-700' : 'text-red-700'
                        }`}
                      >
                        {m.type === 'INGRESO_EFECTIVO' ? (
                          <ArrowDownCircle className="w-3.5 h-3.5" />
                        ) : (
                          <ArrowUpCircle className="w-3.5 h-3.5" />
                        )}
                        <span>{m.type.replace(/_/g, ' ')}</span>
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-slate-700">{m.reason}</td>
                    <td className="py-2.5 px-3 text-slate-500">{m.userName}</td>
                    <td
                      className={`py-2.5 px-4 text-right font-mono-num font-bold ${
                        m.type === 'INGRESO_EFECTIVO' ? 'text-emerald-700' : 'text-red-700'
                      }`}
                    >
                      {m.type === 'INGRESO_EFECTIVO' ? '+' : '-'}
                      {m.currency === 'USD' ? formatUsd(m.amount) : formatBs(m.amount)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Low Stock Alerts if any */}
      {lowStockProducts.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
          <div className="text-xs text-amber-900">
            <span className="font-bold">Alerta de Inventario Mínimo: </span>
            {lowStockProducts.map((p) => `${p.name} (Total: ${p.stockFiscal + p.stockNoFiscal} ${p.baseUnit})`).join(' · ')}
          </div>
        </div>
      )}

      {/* Sales Ledger Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <h2 className="text-sm font-bold text-slate-900">Detalle de Documentos Emitidos</h2>
          <span className="text-xs text-slate-500">{filteredSales.length} registros</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-500 uppercase">
                <th className="py-3 px-4">Fecha</th>
                <th className="py-3 px-3">Documento / N° Control</th>
                <th className="py-3 px-3">Caja / Cajero</th>
                <th className="py-3 px-3">Cliente / RIF</th>
                <th className="py-3 px-3">Tipo</th>
                <th className="py-3 px-3 text-right">Total USD</th>
                <th className="py-3 px-3 text-right">Total Bs.</th>
                <th className="py-3 px-4 text-right">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredSales.map((s) => (
                <tr key={s.id} className="hover:bg-slate-50">
                  <td className="py-2.5 px-4 font-mono-num text-[11px] text-slate-600 whitespace-nowrap">
                    {formatDateTime(s.date)}
                  </td>
                  <td className="py-2.5 px-3">
                    <div className="font-mono-num font-bold text-slate-900">{s.invoiceNumber}</div>
                    <div className="font-mono-num text-[10px] text-slate-500">Ctrl: {s.controlNumber}</div>
                  </td>
                  <td className="py-2.5 px-3">
                    <div className="font-medium text-slate-800">{s.registerName}</div>
                    <div className="text-[11px] text-slate-500">{s.cashierName}</div>
                  </td>
                  <td className="py-2.5 px-3">
                    <div className="font-medium text-slate-800">{s.clientName}</div>
                    <div className="font-mono-num text-[11px] text-slate-500">{s.clientRif}</div>
                  </td>
                  <td className="py-2.5 px-3">
                    <span className={`font-semibold ${s.status === 'ANULADA' ? 'text-red-600' : s.isFiscal ? 'text-slate-900' : 'text-[#EA580C]'}`}>
                      {s.status === 'ANULADA' ? 'ANULADA' : s.isFiscal ? 'Fiscal SENIAT' : 'No Fiscal'}
                    </span>
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono-num font-bold text-slate-900">
                    {formatUsd(s.totalUsd)}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono-num text-slate-700">
                    {formatBs(s.totalVes)}
                  </td>
                  <td className="py-2.5 px-4 text-right whitespace-nowrap space-x-1.5">
                    <button
                      type="button"
                      onClick={() => setDetailSale(s)}
                      className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium border border-slate-300 rounded hover:bg-slate-100 text-slate-700"
                    >
                      <Eye className="w-3 h-3" />
                      <span>Detalle</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setPreviewSale(s)}
                      className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium border border-slate-300 rounded hover:bg-slate-100 text-slate-700"
                    >
                      <Printer className="w-3 h-3" />
                      <span>Ticket</span>
                    </button>
                    {s.status === 'COMPLETADA' && (!s.isFiscal || !s.zReportNumber) && (
                      <button
                        type="button"
                        onClick={() => onVoidSale(s.id)}
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium border border-red-200 rounded hover:bg-red-50 text-red-700"
                        title="Anulación administrativa y restitución de inventario; el reembolso de dinero debe registrarse por separado"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>Anular</span>
                      </button>
                    )}
                    {s.status === 'COMPLETADA' && s.isFiscal && s.zReportNumber && (
                      <span className="text-[10px] text-amber-700" title="Requiere trámite de nota de crédito fiscal fuera de este módulo">
                        Cerrada en {s.zReportNumber}
                      </span>
                    )}
                    {s.status === 'ANULADA' && s.refundStatus === 'PENDIENTE' && (
                      <button type="button" onClick={() => openRefundDialog(s)} className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold border border-amber-300 rounded hover:bg-amber-50 text-amber-800">
                        <Wallet className="w-3 h-3" /><span>Registrar reembolso</span>
                      </button>
                    )}
                    {s.status === 'ANULADA' && s.refundStatus === 'COMPLETADO' && (
                      <span className="text-[10px] font-semibold text-emerald-700">Reembolso registrado</span>
                    )}
                    {s.status === 'ANULADA' && s.refundStatus === 'NO_APLICA' && (
                      <span className="text-[10px] text-slate-500">Sin devolución monetaria</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Sale Detail Inspection Modal */}
      {detailSale && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-2xl overflow-hidden">
            <div className="px-5 py-3.5 bg-[#26323E] text-white flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold">
                  Detalle de Documento {detailSale.invoiceNumber}
                </h3>
                <div className="text-[11px] text-slate-300">
                  {detailSale.registerName} · Cajero: {detailSale.cashierName} · {formatDateTime(detailSale.date)}
                </div>
              </div>
              <button type="button" onClick={() => setDetailSale(null)} className="text-slate-300 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4 text-xs max-h-[75vh] overflow-y-auto">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-slate-50 border border-slate-200 rounded-lg p-3">
                <div>
                  <div className="text-[11px] text-slate-500">Cliente</div>
                  <div className="font-semibold text-slate-900">{detailSale.clientName}</div>
                  <div className="font-mono-num text-[11px] text-slate-500">{detailSale.clientRif}</div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">N° Control / Régimen</div>
                  <div className="font-mono-num font-bold text-slate-900">{detailSale.controlNumber}</div>
                  <div className="text-[11px] text-slate-600">{detailSale.isFiscal ? 'Fiscal SENIAT' : 'No Fiscal'}</div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Tasa BCV Aplicada</div>
                  <div className="font-mono-num font-bold text-slate-900">{detailSale.exchangeRateUsed.toFixed(2)} Bs/$</div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Estado</div>
                  <div className={`font-bold ${detailSale.status === 'ANULADA' ? 'text-red-700' : 'text-emerald-700'}`}>
                    {detailSale.status}
                  </div>
                </div>
              </div>

              {detailSale.status === 'ANULADA' && (
                <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-red-900">
                  <div className="font-bold">Auditoría de anulación</div>
                  <div className="mt-1 text-[11px]">
                    Fecha: {detailSale.voidedAt ? formatDateTime(detailSale.voidedAt) : 'No registrada en versión anterior'}
                  </div>
                  <div className="text-[11px]">
                    Responsable: {detailSale.voidedByName || detailSale.voidedBy || 'No registrado en versión anterior'}
                  </div>
                  <div className="mt-1 text-[11px] text-red-800">
                    Estado administrativo del documento. Esta acción no confirma por sí sola la emisión física de una nota de crédito fiscal.
                  </div>
                  <div className="mt-2 pt-2 border-t border-red-200 text-[11px]">
                    Reembolso: <strong>{detailSale.refundStatus === 'COMPLETADO' ? 'Registrado' : detailSale.refundStatus === 'PENDIENTE' ? 'Pendiente de entrega' : detailSale.refundStatus === 'NO_APLICA' ? 'No aplica (crédito revertido / sin cobro)' : 'Sin trazabilidad (documento antiguo)'}</strong>
                    {detailSale.refundedAt && <> · {formatDateTime(detailSale.refundedAt)}</>}
                    {detailSale.refundedByName && <> · Responsable: {detailSale.refundedByName}</>}
                  </div>
                </div>
              )}

              <div className="border border-slate-200 rounded-lg overflow-hidden">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase">
                      <th className="py-2 px-3">SKU / Producto</th>
                      <th className="py-2 px-3 text-right">Cant.</th>
                      <th className="py-2 px-3 text-right">P. Unit</th>
                      <th className="py-2 px-3 text-right">Total ($)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {detailSale.items.map((item, idx) => (
                      <tr key={idx}>
                        <td className="py-2 px-3">
                          <div className="font-medium text-slate-900">{item.name}</div>
                          <div className="font-mono-num text-[11px] text-slate-500">{item.sku} · {item.unitLabel}</div>
                        </td>
                        <td className="py-2 px-3 text-right font-mono-num">{item.quantity}</td>
                        <td className="py-2 px-3 text-right font-mono-num">{formatUsd(item.unitPriceUsd)}</td>
                        <td className="py-2 px-3 text-right font-mono-num font-semibold">{formatUsd(item.totalUsd)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-1">
                  <div className="font-bold text-slate-800 mb-1">Desglose de Pagos</div>
                  {detailSale.paymentBreakdown.efectivoUsd > 0 && (
                    <div className="flex justify-between font-mono-num"><span>Efectivo USD:</span><span>{formatUsd(detailSale.paymentBreakdown.efectivoUsd)}</span></div>
                  )}
                  {detailSale.paymentBreakdown.efectivoBs > 0 && (
                    <div className="flex justify-between font-mono-num"><span>Efectivo Bs.:</span><span>{formatBs(detailSale.paymentBreakdown.efectivoBs)}</span></div>
                  )}
                  {detailSale.paymentBreakdown.puntoDebitoBs > 0 && (
                    <div className="flex justify-between font-mono-num"><span>Tarjeta / Punto Bs.:</span><span>{formatBs(detailSale.paymentBreakdown.puntoDebitoBs)}</span></div>
                  )}
                  {(detailSale.paymentBreakdown.biopagoBs || 0) > 0 && (
                    <div className="flex justify-between font-mono-num"><span>Biopago Bs.:</span><span>{formatBs(detailSale.paymentBreakdown.biopagoBs || 0)}</span></div>
                  )}
                  {(detailSale.paymentBreakdown.transferenciaBs || 0) > 0 && (
                    <div className="flex justify-between font-mono-num"><span>Transferencia Bs.:</span><span>{formatBs(detailSale.paymentBreakdown.transferenciaBs || 0)}</span></div>
                  )}
                  {detailSale.paymentBreakdown.pagoMovilBs > 0 && (
                    <div className="flex justify-between font-mono-num"><span>Pago Móvil Bs.:</span><span>{formatBs(detailSale.paymentBreakdown.pagoMovilBs)}</span></div>
                  )}
                  {detailSale.paymentBreakdown.zelleUsd > 0 && (
                    <div className="flex justify-between font-mono-num"><span>Zelle USD:</span><span>{formatUsd(detailSale.paymentBreakdown.zelleUsd)}</span></div>
                  )}
                  {(detailSale.paymentBreakdown.casheaUsd || 0) > 0 && (
                    <div className="flex justify-between font-mono-num"><span>Cashea USD equiv.:</span><span>{formatUsd(detailSale.paymentBreakdown.casheaUsd || 0)}</span></div>
                  )}
                  {detailSale.paymentBreakdown.creditoUsd > 0 && (
                    <div className="flex justify-between font-mono-num"><span>Crédito USD:</span><span>{formatUsd(detailSale.paymentBreakdown.creditoUsd)}</span></div>
                  )}
                  {detailSale.refundBreakdown && (
                    <div className="pt-2 mt-2 border-t border-slate-200">
                      <div className="font-bold text-slate-800">Reembolso registrado</div>
                      <div>Efectivo USD: {formatUsd(detailSale.refundBreakdown.efectivoUsd)}</div>
                      <div>Efectivo Bs.: {formatBs(detailSale.refundBreakdown.efectivoBs)}</div>
                      <div>Tarjeta/Punto Bs.: {formatBs(detailSale.refundBreakdown.puntoDebitoBs)}</div>
                      <div>Biopago Bs.: {formatBs(detailSale.refundBreakdown.biopagoBs || 0)}</div>
                      <div>Transferencia Bs.: {formatBs(detailSale.refundBreakdown.transferenciaBs || 0)}</div>
                      <div>Pago Móvil Bs.: {formatBs(detailSale.refundBreakdown.pagoMovilBs)}</div>
                      <div>Zelle USD: {formatUsd(detailSale.refundBreakdown.zelleUsd)}</div>
                      <div>Cashea USD: {formatUsd(detailSale.refundBreakdown.casheaUsd || 0)}</div>
                    </div>
                  )}
                </div>

                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-1 font-mono-num">
                  <div className="font-sans font-bold text-slate-800 mb-1">Totales Fiscales</div>
                  <div className="flex justify-between"><span>Base Exenta:</span><span>{formatUsd(detailSale.exemptBaseUsd)}</span></div>
                  <div className="flex justify-between"><span>Base Imponible 16%:</span><span>{formatUsd(detailSale.taxableBase16Usd)}</span></div>
                  <div className="flex justify-between"><span>IVA 16%:</span><span>{formatUsd(detailSale.iva16Usd)}</span></div>
                  <div className="flex justify-between"><span>IGTF 3%:</span><span>{formatUsd(detailSale.igtf3Usd)}</span></div>
                  <div className="flex justify-between pt-1 border-t border-slate-200 font-bold text-slate-900">
                    <span>Total Documento:</span>
                    <span>{formatUsd(detailSale.totalUsd)} ({formatBs(detailSale.totalVes)})</span>
                  </div>
                </div>
              </div>
            </div>
            <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setPreviewSale(detailSale);
                  setDetailSale(null);
                }}
                className="px-3.5 py-2 bg-[#1E293B] text-white text-xs font-semibold rounded-lg flex items-center gap-1.5"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Imprimir Ticket / Factura</span>
              </button>
              <button
                type="button"
                onClick={() => setDetailSale(null)}
                className="px-3.5 py-2 border border-slate-300 bg-white text-xs font-semibold rounded-lg text-slate-700"
              >
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}

      {refundTarget && (
        <div className="fixed inset-0 z-[60] bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-xl overflow-hidden">
            <div className="px-5 py-3.5 bg-[#26323E] text-white flex items-center justify-between">
              <div><h3 className="text-sm font-bold">Registrar reembolso · {refundTarget.invoiceNumber}</h3><p className="text-[11px] text-slate-300">Introduzca los importes realmente devueltos al cliente.</p></div>
              <button type="button" onClick={() => setRefundTarget(null)} className="text-slate-300 hover:text-white"><X className="w-4 h-4" /></button>
            </div>
            <div className="p-5 space-y-3 max-h-[75vh] overflow-y-auto text-xs">
              <div className="rounded-lg bg-slate-50 border border-slate-200 p-3 space-y-1">
                <div className="flex justify-between"><span>Total documento</span><strong>{formatUsd(refundTarget.totalUsd)}</strong></div>
                <div className="flex justify-between"><span>Crédito revertido por separado</span><strong>{formatUsd(refundTarget.paymentBreakdown.creditoUsd || 0)}</strong></div>
                <div className="flex justify-between border-t border-slate-200 pt-1"><span>Importe efectivamente pagado a reembolsar</span><strong>{formatUsd(refundTarget.totalUsd - (refundTarget.paymentBreakdown.creditoUsd || 0))}</strong></div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                {([
                  ['efectivoUsd', 'Efectivo USD', 'USD'], ['efectivoBs', 'Efectivo Bs.', 'VES'],
                  ['puntoDebitoBs', 'Tarjeta / Punto Bs.', 'VES'], ['biopagoBs', 'Biopago Bs.', 'VES'],
                  ['transferenciaBs', 'Transferencia Bs.', 'VES'], ['pagoMovilBs', 'Pago Móvil Bs.', 'VES'],
                  ['zelleUsd', 'Zelle USD', 'USD'], ['casheaUsd', 'Cashea USD', 'USD'],
                ] as Array<[keyof PaymentBreakdown, string, string]>).map(([field, label, currency]) => (
                  <label key={field} className="block">
                    <span className="block font-semibold text-slate-700 mb-1">{label}</span>
                    <input type="number" min="0" max={refundTarget.paymentBreakdown[field] || 0} step="0.01" value={refundAmounts[field]}
                      onChange={(event) => setRefundAmounts((previous) => ({ ...previous, [field]: Math.max(0, Number(event.target.value) || 0) }))}
                      className="w-full px-2.5 py-2 border border-slate-300 rounded-md font-mono-num" />
                    <span className="text-[10px] text-slate-400">Máximo original: {currency === 'USD' ? formatUsd(refundTarget.paymentBreakdown[field] || 0) : formatBs(refundTarget.paymentBreakdown[field] || 0)}</span>
                  </label>
                ))}
              </div>
              <div className="rounded-md bg-amber-50 border border-amber-200 p-3 text-[11px] text-amber-900">
                Solo confirme cuando haya entregado el efectivo o ejecutado el reverso/transferencia correspondiente. El efectivo USD y Bs. se descontará de la caja abierta si existe; los medios electrónicos quedarán asentados en el historial del reembolso.
              </div>
              {refundError && <div className="rounded-md bg-red-50 border border-red-200 p-2 text-red-700">{refundError}</div>}
              <div className="flex justify-end gap-2 pt-1">
                <button type="button" onClick={() => setRefundTarget(null)} disabled={refundBusy} className="px-3 py-2 border border-slate-300 rounded-lg text-slate-700 font-semibold">Cancelar</button>
                <button type="button" onClick={submitRefund} disabled={refundBusy} className="px-4 py-2 bg-[#1E293B] text-white rounded-lg font-semibold disabled:opacity-50">{refundBusy ? 'Registrando…' : 'Confirmar reembolso realizado'}</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {previewSale && (
        <ReceiptPrintModal
          sale={previewSale}
          printer={printers.find((p) => p.id === registers.find((r) => r.id === previewSale.registerId)?.printerId) || printers[0]}
          settings={settings}
          onClose={() => setPreviewSale(null)}
        />
      )}
    </div>
  );
}
