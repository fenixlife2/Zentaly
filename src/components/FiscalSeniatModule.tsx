import { useMemo, useState } from 'react';
import {
  Download,
  FileSpreadsheet,
  Printer,
  Scale,
} from 'lucide-react';
import type {
  BusinessSettings,
  CashRegister,
  ExchangeRatesState,
  KardexMovement,
  PrinterConfig,
  Product,
  PurchaseRecord,
  RegisterSession,
  SaleRecord,
  ZReport,
} from '../types.ts';
import { exportCsvForAccountant, formatBs, formatDateOnly, formatDateTime, formatUsd } from '../utils/formatters.ts';
import { Art177ReportView } from './Art177ReportView.tsx';
import { ReceiptPrintModal } from './ReceiptPrintModal.tsx';

interface FiscalSeniatModuleProps {
  settings: BusinessSettings;
  rates: ExchangeRatesState;
  sales: SaleRecord[];
  purchases: PurchaseRecord[];
  products: Product[];
  kardex: KardexMovement[];
  zReports: ZReport[];
  registers: CashRegister[];
  sessions: RegisterSession[];
  printers: PrinterConfig[];
  initialTab?: 'VENTAS' | 'COMPRAS' | 'Z_REPORTS' | 'IVA_ISLR' | 'ART_177';
  onIssueZReport: (registerId: string) => Promise<ZReport>;
  onUpdateChecklist: (checklist: BusinessSettings['art177Checklist']) => Promise<void>;
  onRecordArt177Movement?: (payload: {
    productId: string;
    movementType: 'AUTOCONSUMO' | 'RETIRO';
    inventoryBucket: 'fiscal' | 'no_fiscal';
    quantity: number;
    referenceDoc: string;
    notes?: string;
  }) => Promise<void>;
}

export function FiscalSeniatModule({
  settings,
  rates,
  sales,
  purchases,
  products,
  kardex,
  zReports,
  registers,
  sessions,
  printers,
  initialTab = 'VENTAS',
  onIssueZReport,
  onUpdateChecklist,
  onRecordArt177Movement,
}: FiscalSeniatModuleProps) {
  const [tab, setTab] = useState<'VENTAS' | 'COMPRAS' | 'Z_REPORTS' | 'IVA_ISLR' | 'ART_177'>(initialTab);
  const [selectedRegisterForZ, setSelectedRegisterForZ] = useState(registers[0]?.id || 'caja-03');
  const [issuingZ, setIssuingZ] = useState(false);
  const [previewZ, setPreviewZ] = useState<ZReport | null>(null);
  const [previewX, setPreviewX] = useState<{
    registerCode: string;
    cashierName: string;
    openedAt: string;
    salesCount: number;
    fiscalUsd: number;
    noFiscalUsd: number;
    totalUsd: number;
    exchangeRate: number;
    byMethod: {
      efectivoUsd: number;
      efectivoBs: number;
      puntoDebitoBs: number;
      biopagoBs: number;
      transferenciaBs: number;
      pagoMovilBs: number;
      zelleUsd: number;
      casheaUsd: number;
      creditoUsd: number;
    };
  } | null>(null);

  const fiscalSales = useMemo(
    () => sales.filter((s) => s.isFiscal && s.documentKind !== 'COTIZACION'),
    [sales],
  );

  const fiscalPurchases = useMemo(
    () => purchases.filter((p) => p.isFiscal),
    [purchases],
  );

  const taxSummary = useMemo(() => {
    const validSales = fiscalSales.filter((s) => s.status === 'COMPLETADA');
    const salesTotalBs = validSales.reduce((a, s) => a + s.totalVes, 0);
    const salesExemptBs = validSales.reduce((a, s) => a + s.exemptBaseUsd * s.exchangeRateUsed, 0);
    const salesBase16Bs = validSales.reduce((a, s) => a + s.taxableBase16Usd * s.exchangeRateUsed, 0);
    const ivaDebitoBs = validSales.reduce((a, s) => a + (s.iva16Usd + s.iva8Usd) * s.exchangeRateUsed, 0);
    const igtfBs = validSales.reduce((a, s) => a + s.igtf3Usd * s.exchangeRateUsed, 0);

    const purchTotalBs = fiscalPurchases.reduce((a, p) => a + p.totalVes, 0);
    const purchExemptBs = fiscalPurchases.reduce((a, p) => a + p.exemptUsd * p.exchangeRateUsed, 0);
    const purchBase16Bs = fiscalPurchases.reduce((a, p) => a + (p.taxableBaseUsd ?? p.taxableBase16Usd) * p.exchangeRateUsed, 0);
    const ivaCreditoBs = fiscalPurchases.reduce((a, p) => a + (p.ivaAmountUsd ?? p.iva16Usd) * p.exchangeRateUsed, 0);
    const ivaRetenidoBs = fiscalPurchases.reduce((a, p) => a + p.ivaWithheldUsd * p.exchangeRateUsed, 0);

    const netIvaPayableBs = Math.max(0, ivaDebitoBs - ivaCreditoBs);
    const ivaExcedenteBs = Math.max(0, ivaCreditoBs - ivaDebitoBs);

    // ISLR estimation (Art. 52 LISLR Tarifa 2 Corporativa simplificada)
    const grossIncomeUsd = validSales.reduce((a, s) => a + (s.exemptBaseUsd + s.taxableBase16Usd + s.taxableBase8Usd), 0);
    const estimatedCostUsd = purchases.reduce((a, p) => a + (p.exemptUsd + (p.taxableBaseUsd ?? p.taxableBase16Usd)), 0);
    const estimatedProfitUsd = Math.max(0, grossIncomeUsd - estimatedCostUsd * 0.65);
    const estimatedIslrRate = estimatedProfitUsd > 3000 ? 0.34 : estimatedProfitUsd > 2000 ? 0.22 : 0.15;
    const estimatedIslrUsd = Number((estimatedProfitUsd * estimatedIslrRate).toFixed(2));

    return {
      salesTotalBs,
      salesExemptBs,
      salesBase16Bs,
      ivaDebitoBs,
      igtfBs,
      purchTotalBs,
      purchExemptBs,
      purchBase16Bs,
      ivaCreditoBs,
      ivaRetenidoBs,
      netIvaPayableBs,
      ivaExcedenteBs,
      grossIncomeUsd,
      estimatedProfitUsd,
      estimatedIslrRate,
      estimatedIslrUsd,
    };
  }, [fiscalSales, fiscalPurchases, purchases]);

  const checklistItems: { key: keyof BusinessSettings['art177Checklist']; title: string; detail: string }[] = [
    {
      key: 'rifVisibleInStore',
      title: 'Exhibición de RIF y Cartelera Fiscal (Art. 177 Num. 1 COT)',
      detail: 'Registro Único de Información Fiscal (RIF) actualizado y visible en el establecimiento y pie de factura.',
    },
    {
      key: 'fiscalPrinterAuthorized',
      title: 'Máquina Fiscal Homologada SENIAT (Prov. SNAT/2018/0141)',
      detail: 'Impresoras fiscales Bixolon / Hasar / Aclas / Epson autorizadas y con serial fiscal registrado.',
    },
    {
      key: 'dailyZReportArchive',
      title: 'Emisión y Archivo Diario de Reportes Z (Art. 177 Num. 3)',
      detail: 'Generación continua de cierres Z sin saltos de correlativo por cada caja operativa.',
    },
    {
      key: 'booksUpdatedMonthly',
      title: 'Libros de Ventas y Compras al Día (Reglamento Ley IVA Art. 75-76)',
      detail: 'Registro cronológico de facturas, notas de crédito, débito, bases imponibles y alícuotas.',
    },
    {
      key: 'digitalBackup10Years',
      title: 'Respaldo Digital y Conservación por 10 Años (Art. 155 COT)',
      detail: 'Respaldo en base de datos SQLite local y exportación CSV/XML disponible para fiscalizaciones del SENIAT.',
    },
    {
      key: 'igtfPerceptionConfigured',
      title: 'Control de Percepción IGTF 3% en Divisas (Gaceta Oficial 6.687)',
      detail: 'Cálculo separado del 3% de IGTF en pagos en efectivo USD o moneda extranjera.',
    },
  ];

  const complianceCount = Object.values(settings.art177Checklist).filter(Boolean).length;

  const handleExportLibroVentas = () => {
    exportCsvForAccountant(
      `SENIAT_Libro_Ventas_${new Date().toISOString().slice(0, 7)}.csv`,
      [
        'Fecha',
        'RIF Cliente',
        'Nombre o Razón Social',
        'Tipo Doc',
        'N° Factura',
        'N° Control',
        'Reporte Z',
        'Tasa BCV',
        'Total Ventas (Bs)',
        'Ventas Exentas (Bs)',
        'Base Imp. 16% (Bs)',
        'IVA 16% Débito (Bs)',
        'IGTF 3% (Bs)',
        'Total USD',
      ],
      fiscalSales.map((s) => [
        formatDateOnly(s.date),
        s.clientRif,
        s.clientName,
        s.status === 'ANULADA' ? 'ANULADA' : 'FC',
        s.invoiceNumber,
        s.controlNumber,
        s.zReportNumber || 'PENDIENTE',
        s.exchangeRateUsed.toFixed(2),
        s.totalVes.toFixed(2),
        (s.exemptBaseUsd * s.exchangeRateUsed).toFixed(2),
        (s.taxableBase16Usd * s.exchangeRateUsed).toFixed(2),
        (s.iva16Usd * s.exchangeRateUsed).toFixed(2),
        (s.igtf3Usd * s.exchangeRateUsed).toFixed(2),
        s.totalUsd.toFixed(2),
      ]),
    );
  };

  const handleExportLibroCompras = () => {
    exportCsvForAccountant(
      `SENIAT_Libro_Compras_${new Date().toISOString().slice(0, 7)}.csv`,
      [
        'Fecha',
        'RIF Proveedor',
        'Proveedor',
        'N° Factura',
        'N° Control',
        'Tasa BCV',
        'Total Compras (Bs)',
        'Compras Exentas (Bs)',
        'Base Imp. 16% (Bs)',
        'Crédito Fiscal IVA (Bs)',
        'IVA Retenido (Bs)',
      ],
      fiscalPurchases.map((p) => [
        formatDateOnly(p.date),
        p.supplierRif,
        p.supplierName,
        p.invoiceNumber,
        p.controlNumber,
        p.exchangeRateUsed.toFixed(2),
        p.totalVes.toFixed(2),
        (p.exemptUsd * p.exchangeRateUsed).toFixed(2),
        ((p.taxableBaseUsd ?? p.taxableBase16Usd) * p.exchangeRateUsed).toFixed(2),
        ((p.ivaAmountUsd ?? p.iva16Usd) * p.exchangeRateUsed).toFixed(2),
        (p.ivaWithheldUsd * p.exchangeRateUsed).toFixed(2),
      ]),
    );
  };

  const handleExportContadorResumen = () => {
    exportCsvForAccountant(
      `Resumen_Contador_IVA_ISLR_${new Date().toISOString().slice(0, 7)}.csv`,
      ['Concepto Tributario SENIAT', 'Monto Bs.', 'Equivalente USD'],
      [
        ['Total Ventas Fiscales del Período', taxSummary.salesTotalBs.toFixed(2), (taxSummary.salesTotalBs / rates.bcvUsd).toFixed(2)],
        ['Ventas Exentas', taxSummary.salesExemptBs.toFixed(2), (taxSummary.salesExemptBs / rates.bcvUsd).toFixed(2)],
        ['Base Imponible Ventas 16%', taxSummary.salesBase16Bs.toFixed(2), (taxSummary.salesBase16Bs / rates.bcvUsd).toFixed(2)],
        ['Débito Fiscal IVA (16%)', taxSummary.ivaDebitoBs.toFixed(2), (taxSummary.ivaDebitoBs / rates.bcvUsd).toFixed(2)],
        ['IGTF 3% Percibido en Divisas', taxSummary.igtfBs.toFixed(2), (taxSummary.igtfBs / rates.bcvUsd).toFixed(2)],
        ['Base Imponible Compras 16%', taxSummary.purchBase16Bs.toFixed(2), (taxSummary.purchBase16Bs / rates.bcvUsd).toFixed(2)],
        ['Crédito Fiscal IVA (16%)', taxSummary.ivaCreditoBs.toFixed(2), (taxSummary.ivaCreditoBs / rates.bcvUsd).toFixed(2)],
        ['Cuota Tributaria IVA Neta a Pagar', taxSummary.netIvaPayableBs.toFixed(2), (taxSummary.netIvaPayableBs / rates.bcvUsd).toFixed(2)],
        ['Excedente Crédito Fiscal', taxSummary.ivaExcedenteBs.toFixed(2), (taxSummary.ivaExcedenteBs / rates.bcvUsd).toFixed(2)],
        ['Estimación ISLR Anual Proyectada', (taxSummary.estimatedIslrUsd * rates.bcvUsd).toFixed(2), taxSummary.estimatedIslrUsd.toFixed(2)],
        ['Cumplimiento Art. 177 COT', `${complianceCount}/${checklistItems.length} criterios`, 'Auditoría'],
      ],
    );
  };

  const handleEmitZ = async () => {
    setIssuingZ(true);
    try {
      const z = await onIssueZReport(selectedRegisterForZ);
      setPreviewZ(z);
    } finally {
      setIssuingZ(false);
    }
  };

  return (
    <div className="w-full p-3 sm:p-4 lg:p-5 2xl:p-6 max-w-[2400px] mx-auto space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">
            Módulo Fiscal SENIAT, Libros Contables y Cumplimiento
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {settings.companyName} · RIF {settings.companyRif} · Tasa BCV vigente: {rates.bcvUsd.toFixed(2)} Bs/$
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1 bg-slate-200/70 p-1 rounded-lg border border-slate-300">
          {[
            { id: 'VENTAS', label: 'Libro de Ventas' },
            { id: 'COMPRAS', label: 'Libro de Compras' },
            { id: 'Z_REPORTS', label: 'Reportes Z y X' },
            { id: 'IVA_ISLR', label: 'Declaración IVA & ISLR' },
            { id: 'ART_177', label: 'Art. 177 ISLR (Planillas)' },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id as typeof tab)}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                tab === item.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {/* TAB 1: LIBRO DE VENTAS */}
      {tab === 'VENTAS' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <FileSpreadsheet className="w-4 h-4 text-[#EA580C]" />
                <span>Libro de Ventas Fiscal (Art. 76 Reglamento IVA)</span>
              </h2>
              <p className="text-xs text-slate-500">Solo incluye documentos fiscales emitidos. Excluye notas de entrega no fiscales.</p>
            </div>
            <button
              type="button"
              onClick={handleExportLibroVentas}
              className="px-3.5 py-2 bg-[#1E293B] hover:bg-slate-800 text-white text-xs font-semibold rounded-lg flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Exportar Libro de Ventas (Excel/CSV)</span>
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-500 uppercase">
                  <th className="py-3 px-3">Fecha</th>
                  <th className="py-3 px-3">RIF / Cliente</th>
                  <th className="py-3 px-3">Factura / Control</th>
                  <th className="py-3 px-3">Rep. Z</th>
                  <th className="py-3 px-3 text-right">Exento (Bs)</th>
                  <th className="py-3 px-3 text-right">Base 16% (Bs)</th>
                  <th className="py-3 px-3 text-right">IVA 16% (Bs)</th>
                  <th className="py-3 px-3 text-right">IGTF 3% (Bs)</th>
                  <th className="py-3 px-4 text-right">Total (Bs)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {fiscalSales.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-3 font-mono-num text-[11px]">{formatDateOnly(s.date)}</td>
                    <td className="py-2.5 px-3">
                      <div className="font-medium text-slate-900">{s.clientName}</div>
                      <div className="font-mono-num text-[11px] text-slate-500">{s.clientRif}</div>
                    </td>
                    <td className="py-2.5 px-3 font-mono-num">
                      <div className="font-bold text-slate-900">{s.invoiceNumber}</div>
                      <div className="text-[10px] text-slate-500">{s.controlNumber}</div>
                    </td>
                    <td className="py-2.5 px-3 font-mono-num text-[11px] text-slate-600">{s.zReportNumber || 'Abierto'}</td>
                    <td className="py-2.5 px-3 text-right font-mono-num">{formatBs(s.exemptBaseUsd * s.exchangeRateUsed)}</td>
                    <td className="py-2.5 px-3 text-right font-mono-num">{formatBs(s.taxableBase16Usd * s.exchangeRateUsed)}</td>
                    <td className="py-2.5 px-3 text-right font-mono-num">{formatBs(s.iva16Usd * s.exchangeRateUsed)}</td>
                    <td className="py-2.5 px-3 text-right font-mono-num">{formatBs(s.igtf3Usd * s.exchangeRateUsed)}</td>
                    <td className="py-2.5 px-4 text-right font-mono-num font-bold text-slate-900">{formatBs(s.totalVes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: LIBRO DE COMPRAS */}
      {tab === 'COMPRAS' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Libro de Compras Fiscal (Art. 75 Reglamento IVA)</h2>
              <p className="text-xs text-slate-500">Créditos fiscales y retenciones de IVA soportadas de proveedores.</p>
            </div>
            <button
              type="button"
              onClick={handleExportLibroCompras}
              className="px-3.5 py-2 bg-[#1E293B] hover:bg-slate-800 text-white text-xs font-semibold rounded-lg flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Exportar Libro de Compras (Excel/CSV)</span>
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-500 uppercase">
                  <th className="py-3 px-4">Fecha</th>
                  <th className="py-3 px-3">Proveedor / RIF</th>
                  <th className="py-3 px-3">Factura / N° Control</th>
                  <th className="py-3 px-3 text-right">Base 16% (Bs)</th>
                  <th className="py-3 px-3 text-right">Crédito IVA (Bs)</th>
                  <th className="py-3 px-3 text-right">Retención IVA (Bs)</th>
                  <th className="py-3 px-4 text-right">Total Compra (Bs)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {fiscalPurchases.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4 font-mono-num text-[11px]">{formatDateOnly(p.date)}</td>
                    <td className="py-2.5 px-3">
                      <div className="font-medium text-slate-900">{p.supplierName}</div>
                      <div className="font-mono-num text-[11px] text-slate-500">{p.supplierRif}</div>
                    </td>
                    <td className="py-2.5 px-3 font-mono-num">
                      <div className="font-bold text-slate-900">{p.invoiceNumber}</div>
                      <div className="text-[10px] text-slate-500">{p.controlNumber}</div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono-num">{formatBs((p.taxableBaseUsd ?? p.taxableBase16Usd) * p.exchangeRateUsed)}</td>
                    <td className="py-2.5 px-3 text-right font-mono-num font-semibold text-emerald-700">{formatBs((p.ivaAmountUsd ?? p.iva16Usd) * p.exchangeRateUsed)}</td>
                    <td className="py-2.5 px-3 text-right font-mono-num">{formatBs(p.ivaWithheldUsd * p.exchangeRateUsed)}</td>
                    <td className="py-2.5 px-4 text-right font-mono-num font-bold text-slate-900">{formatBs(p.totalVes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: REPORTES Z Y X */}
      {tab === 'Z_REPORTS' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Resumen Z interno (no ejecuta cierre fiscal de impresora)</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Consolida en Zentaly las facturas fiscales pendientes de la caja y asigna un correlativo interno. No envía comandos a la impresora ni sustituye el cierre Z físico.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <select
                value={selectedRegisterForZ}
                onChange={(e) => setSelectedRegisterForZ(e.target.value)}
                className="px-3 py-2 text-xs font-semibold border border-slate-300 rounded-lg"
              >
                {registers.map((r) => (
                  <option key={r.id} value={r.id}>{r.code} — {r.name}</option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => {
                  const reg = registers.find((r) => r.id === selectedRegisterForZ) || registers[0];
                  const sess = sessions.find((s) => s.id === reg?.currentSessionId);
                  setPreviewX({
                    registerCode: reg?.code || 'CAJA',
                    cashierName: sess?.cashierName || reg?.currentCashierName || 'Turno Actual',
                    openedAt: sess?.openedAt || new Date().toISOString(),
                    salesCount: sess?.salesCount || 0,
                    fiscalUsd: sess?.totalFiscalUsd || 0,
                    noFiscalUsd: sess?.totalNoFiscalUsd || 0,
                    totalUsd: sess?.totalSalesUsd || 0,
                    exchangeRate: rates.bcvUsd,
                    byMethod: sess?.byMethod || {
                      efectivoUsd: 0,
                      efectivoBs: 0,
                      puntoDebitoBs: 0,
                      biopagoBs: 0,
                      transferenciaBs: 0,
                      pagoMovilBs: 0,
                      zelleUsd: 0,
                      casheaUsd: 0,
                      creditoUsd: 0,
                    },
                  });
                }}
                className="px-4 py-2 bg-[#1E293B] hover:bg-slate-800 text-white text-xs font-semibold rounded-lg flex items-center gap-1.5"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Emitir Reporte X (Parcial)</span>
              </button>
              <button
                type="button"
                disabled={issuingZ}
                onClick={handleEmitZ}
                className="px-4 py-2 bg-[#EA580C] hover:bg-[#C2410C] text-white text-xs font-semibold rounded-lg flex items-center gap-1.5"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>{issuingZ ? 'Generando resumen...' : 'Generar resumen Z interno'}</span>
              </button>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 font-bold text-sm text-slate-900">
              Historial de resúmenes Z internos
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-500 uppercase">
                    <th className="py-3 px-4">N° Z interno</th>
                    <th className="py-3 px-3">Fecha / Caja</th>
                    <th className="py-3 px-3">Impresora / Serial</th>
                    <th className="py-3 px-3">Rango Facturas</th>
                    <th className="py-3 px-3 text-right">Base 16% (Bs)</th>
                    <th className="py-3 px-3 text-right">IVA 16% (Bs)</th>
                    <th className="py-3 px-3 text-right">Base 8% (Bs)</th>
                    <th className="py-3 px-3 text-right">IVA 8% (Bs)</th>
                    <th className="py-3 px-3 text-right">Total resumen (Bs)</th>
                    <th className="py-3 px-4 text-right">Acción</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {zReports.map((z) => (
                    <tr key={z.id} className="hover:bg-slate-50">
                      <td className="py-2.5 px-4 font-mono-num font-bold text-slate-900">{z.zNumber}</td>
                      <td className="py-2.5 px-3">
                        <div className="font-semibold text-slate-800">{z.registerCode}</div>
                        <div className="font-mono-num text-[11px] text-slate-500">{formatDateTime(z.issuedAt)}</div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="text-slate-800">{z.printerModel}</div>
                        <div className="font-mono-num text-[11px] text-slate-500">Serial: {z.printerSerial}</div>
                      </td>
                      <td className="py-2.5 px-3 font-mono-num text-[11px]">
                        {z.firstInvoice} → {z.lastInvoice} ({z.invoicesCount} docs)
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono-num">{formatBs(z.taxableBase16Bs)}</td>
                      <td className="py-2.5 px-3 text-right font-mono-num">{formatBs(z.iva16Bs)}</td>
                      <td className="py-2.5 px-3 text-right font-mono-num">{formatBs(z.taxableBase8Bs || 0)}</td>
                      <td className="py-2.5 px-3 text-right font-mono-num">{formatBs(z.iva8Bs || 0)}</td>
                      <td className="py-2.5 px-3 text-right font-mono-num font-bold text-slate-900">{formatBs(z.totalSalesBs)}</td>
                      <td className="py-2.5 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => setPreviewZ(z)}
                          className="px-2.5 py-1 border border-slate-300 rounded hover:bg-slate-100 font-medium inline-flex items-center gap-1"
                        >
                          <Printer className="w-3 h-3" />
                          <span>Imprimir resumen</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: DECLARACION IVA & ISLR */}
      {tab === 'IVA_ISLR' && (
        <div className="space-y-6">
          <div className="flex justify-end">
            <button
              type="button"
              onClick={handleExportContadorResumen}
              className="px-4 py-2 bg-[#1E293B] hover:bg-slate-800 text-white text-xs font-semibold rounded-lg flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Exportar Paquete para Contador Público (CSV)</span>
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Forma 30 IVA */}
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <div className="border-b border-slate-200 pb-3 flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <Scale className="w-4 h-4 text-[#EA580C]" />
                  <span>Resumen Declaración del IVA (Forma 30 SENIAT)</span>
                </h2>
                <span className="text-xs font-mono-num text-slate-500">Período Actual</span>
              </div>

              <div className="space-y-2 text-xs">
                <div className="flex justify-between py-1">
                  <span className="text-slate-600">Ventas Internas No Gravadas / Exentas:</span>
                  <span className="font-mono-num font-semibold">{formatBs(taxSummary.salesExemptBs)}</span>
                </div>
                <div className="flex justify-between py-1">
                  <span className="text-slate-600">Ventas Gravadas Alícuota General (16%):</span>
                  <span className="font-mono-num font-semibold">{formatBs(taxSummary.salesBase16Bs)}</span>
                </div>
                <div className="flex justify-between py-1 font-bold text-slate-900 border-t border-slate-100 pt-2">
                  <span>Total Débito Fiscal (IVA Cobrado):</span>
                  <span className="font-mono-num">{formatBs(taxSummary.ivaDebitoBs)}</span>
                </div>
                <div className="flex justify-between py-1 pt-2">
                  <span className="text-slate-600">Compras Gravadas Alícuota General (16%):</span>
                  <span className="font-mono-num font-semibold">{formatBs(taxSummary.purchBase16Bs)}</span>
                </div>
                <div className="flex justify-between py-1 font-bold text-emerald-700">
                  <span>Total Crédito Fiscal (IVA Compras):</span>
                  <span className="font-mono-num">-{formatBs(taxSummary.ivaCreditoBs)}</span>
                </div>
                <div className="flex justify-between py-1">
                  <span className="text-slate-600">Retenciones de IVA Enteradas / Soportadas:</span>
                  <span className="font-mono-num font-semibold">{formatBs(taxSummary.ivaRetenidoBs)}</span>
                </div>
                <div className="flex justify-between py-2.5 px-3 bg-[#26323E] text-white rounded-lg font-bold text-sm mt-3">
                  <span>Cuota Tributaria IVA Neta a Pagar:</span>
                  <span className="font-mono-num text-[#F97316]">{formatBs(taxSummary.netIvaPayableBs)}</span>
                </div>
                {taxSummary.ivaExcedenteBs > 0 && (
                  <div className="text-[11px] text-emerald-700 font-medium">
                    Excedente de Crédito Fiscal trasladable al próximo período: {formatBs(taxSummary.ivaExcedenteBs)}
                  </div>
                )}
                <div className="flex justify-between py-2 px-3 bg-slate-50 border border-slate-200 rounded-lg text-xs font-semibold mt-2">
                  <span>IGTF 3% Percibido por Pagos en Divisas:</span>
                  <span className="font-mono-num text-slate-900">{formatBs(taxSummary.igtfBs)}</span>
                </div>
              </div>
            </div>

            {/* Estimación ISLR */}
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <div className="border-b border-slate-200 pb-3 flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-900">Estimación ISLR (Ley de Impuesto Sobre la Renta)</h2>
                <span className="text-xs font-mono-num text-slate-500">Art. 52 Tarifa 2</span>
              </div>
              <div className="space-y-2.5 text-xs">
                <div className="flex justify-between py-1">
                  <span className="text-slate-600">Ingresos Brutos Fiscales Acumulados:</span>
                  <span className="font-mono-num font-semibold">{formatUsd(taxSummary.grossIncomeUsd)} ({formatBs(taxSummary.grossIncomeUsd * rates.bcvUsd)})</span>
                </div>
                <div className="flex justify-between py-1">
                  <span className="text-slate-600">Enriquecimiento Neto Gravable Estimado:</span>
                  <span className="font-mono-num font-semibold">{formatUsd(taxSummary.estimatedProfitUsd)}</span>
                </div>
                <div className="flex justify-between py-1">
                  <span className="text-slate-600">Alícuota Aplicable Referencial:</span>
                  <span className="font-mono-num font-semibold">{(taxSummary.estimatedIslrRate * 100).toFixed(0)}%</span>
                </div>
                <div className="flex justify-between py-2.5 px-3 bg-slate-900 text-white rounded-lg font-bold text-sm mt-3">
                  <span>Provisión Estimada ISLR:</span>
                  <span className="font-mono-num text-[#F97316]">
                    {formatUsd(taxSummary.estimatedIslrUsd)} ({formatBs(taxSummary.estimatedIslrUsd * rates.bcvUsd)})
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 pt-2 leading-relaxed">
                  Nota para el Contador Público: Los libros de ventas, compras y el resumen de retenciones de IVA/ISLR pueden exportarse en CSV compatible con los archivos de declaración del portal fiscal SENIAT.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: ART. 177 REGLAMENTO LEY ISLR (Planillas Diarias / Mensuales / PDF / Checklist COT) */}
      {tab === 'ART_177' && (
        <Art177ReportView
          settings={settings}
          rates={rates}
          products={products}
          kardex={kardex}
          onUpdateChecklist={onUpdateChecklist}
          onRecordArt177Movement={onRecordArt177Movement}
        />
      )}

      {(previewZ || previewX) && (
        <ReceiptPrintModal
          zReport={previewZ}
          xReportData={previewX}
          printer={
            printers.find((p) => p.id === registers.find((r) => r.id === (previewZ?.registerId || selectedRegisterForZ))?.printerId) ||
            printers[0]
          }
          settings={settings}
          onClose={() => {
            setPreviewZ(null);
            setPreviewX(null);
          }}
        />
      )}
    </div>
  );
}
