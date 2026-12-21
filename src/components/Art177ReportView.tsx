import { useMemo, useState } from 'react';
import {
  Calendar,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  FileDown,
  FileSpreadsheet,
  MinusCircle,
  Printer,
  Square,
  X,
} from 'lucide-react';
import type {
  BusinessSettings,
  ExchangeRatesState,
  KardexMovement,
  Product,
} from '../types.ts';
import {
  buildArt177Report,
  downloadArt177Pdf,
  exportArt177Csv,
  fmtArt177DateLabel,
  fmtArt177Num,
  fmtArt177Qty,
  getMonthRange,
  type Art177Currency,
  type Art177ReportData,
  type Art177Scope,
} from '../utils/art177Report.ts';
import { exportCsvForAccountant } from '../utils/formatters.ts';

interface Art177ReportViewProps {
  settings: BusinessSettings;
  rates: ExchangeRatesState;
  products: Product[];
  kardex: KardexMovement[];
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

function shiftDateYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function OfficialArt177Sheet({
  report,
  settings,
  reportTitleType,
  includeBlankRows,
  idAttr,
}: {
  report: Art177ReportData;
  settings: BusinessSettings;
  reportTitleType: 'DIARIA' | 'MENSUAL' | 'RANGO';
  includeBlankRows: boolean;
  idAttr?: string;
}) {
  const minRows = includeBlankRows ? 16 : 0;
  const blankCount = Math.max(0, minRows - report.rows.length);
  const scopeLabel =
    report.scope === 'FISCAL'
      ? 'INVENTARIO FISCAL'
      : report.scope === 'NO_FISCAL'
        ? 'INVENTARIO NO FISCAL'
        : 'CONSOLIDADO (FISCAL + NO FISCAL)';

  return (
    <div id={idAttr} className="bg-white text-slate-900 p-4 sm:p-5">
      {/* Official Form Header matching reference image */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-2 items-start mb-3 text-[11px]">
        <div className="md:col-span-4 space-y-1">
          <div className="flex items-baseline gap-1.5">
            <span className="font-bold whitespace-nowrap">EMPRESA:</span>
            <span className="border-b border-slate-700 flex-1 font-medium truncate pb-0.5">
              {settings.companyName}
            </span>
          </div>
          <div className="flex items-baseline gap-1.5">
            <span className="font-bold whitespace-nowrap">RIF:</span>
            <span className="border-b border-slate-700 w-40 font-mono-num pb-0.5">
              {settings.companyRif}
            </span>
          </div>
        </div>

        <div className="md:col-span-5 text-center leading-tight">
          <div className="font-bold text-xs tracking-wide uppercase">
            CONTROL DE ENTRADAS Y SALIDAS DE INVENTARIOS.
          </div>
          <div className="font-bold text-[11px] uppercase mt-0.5">
            ARTÍCULO 177 REGLAMENTO DE LA LEY DE ISLR
          </div>
        </div>

        <div className="md:col-span-3 md:text-right leading-tight space-y-0.5">
          <div className="font-bold text-[11px]">PLANILLA {reportTitleType}</div>
          <div className="text-[10px] font-semibold text-slate-600">{scopeLabel}</div>
          <div className="text-[10px] text-slate-600 font-mono-num">
            {report.currency === 'VES'
              ? `Bs. (Tasa BCV ${report.exchangeRate.toFixed(2)})`
              : 'Dólares (USD)'}
          </div>
        </div>
      </div>

      {/* Period Line */}
      <div className="flex flex-wrap items-baseline justify-between gap-3 mb-2.5 text-[11px]">
        <div className="flex items-baseline gap-2">
          <span className="font-bold">PERÍODO:</span>
          <span className="font-bold">DESDE:</span>
          <span className="border-b border-slate-700 px-3 font-mono-num pb-0.5">
            {fmtArt177DateLabel(report.dateFrom)}
          </span>
          <span className="font-bold ml-3">HASTA:</span>
          <span className="border-b border-slate-700 px-3 font-mono-num pb-0.5">
            {fmtArt177DateLabel(report.dateTo)}
          </span>
        </div>
        <div className="text-[10px] text-slate-500">
          {report.rows.length} {report.rows.length === 1 ? 'renglón' : 'renglones'}
        </div>
      </div>

      {/* Official 19-Column Table */}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-[10px] font-mono-num border border-slate-800">
          <thead>
            <tr className="bg-slate-200/90 text-slate-900 font-sans font-bold uppercase text-[9px]">
              <th rowSpan={2} className="border border-slate-800 px-1.5 py-1.5 text-center w-16">
                CÓDIGO
              </th>
              <th rowSpan={2} className="border border-slate-800 px-2 py-1.5 text-center min-w-[180px]">
                DESCRIPCIÓN
              </th>
              <th colSpan={3} className="border border-slate-800 px-1 py-1 text-center">
                EXISTENCIA INICIAL
              </th>
              <th colSpan={3} className="border border-slate-800 px-1 py-1 text-center">
                ENTRADAS (Compras)
              </th>
              <th colSpan={3} className="border border-slate-800 px-1 py-1 text-center">
                SALIDAS (Ventas)
              </th>
              <th colSpan={3} className="border border-slate-800 px-1 py-1 text-center">
                AUTOCONSUMO
              </th>
              <th colSpan={2} className="border border-slate-800 px-1 py-1 text-center">
                RETIROS
              </th>
              <th colSpan={3} className="border border-slate-800 px-1 py-1 text-center">
                INVENTARIO FINAL
              </th>
            </tr>
            <tr className="bg-slate-100 text-slate-900 font-sans font-bold uppercase text-[8.5px]">
              <th className="border border-slate-800 px-1 py-1 text-center whitespace-nowrap">UNID.</th>
              <th className="border border-slate-800 px-1 py-1 text-center whitespace-nowrap">COSTO UNIT.</th>
              <th className="border border-slate-800 px-1 py-1 text-center whitespace-nowrap">COSTO TOTAL</th>
              <th className="border border-slate-800 px-1 py-1 text-center whitespace-nowrap">UNID.</th>
              <th className="border border-slate-800 px-1 py-1 text-center whitespace-nowrap">COSTO UNIT.</th>
              <th className="border border-slate-800 px-1 py-1 text-center whitespace-nowrap">COSTO TOTAL</th>
              <th className="border border-slate-800 px-1 py-1 text-center whitespace-nowrap">UNID.</th>
              <th className="border border-slate-800 px-1 py-1 text-center whitespace-nowrap">COSTO UNIT.</th>
              <th className="border border-slate-800 px-1 py-1 text-center whitespace-nowrap">COSTO TOTAL</th>
              <th className="border border-slate-800 px-1 py-1 text-center whitespace-nowrap">UNID.</th>
              <th className="border border-slate-800 px-1 py-1 text-center whitespace-nowrap">COSTO UNIT.</th>
              <th className="border border-slate-800 px-1 py-1 text-center whitespace-nowrap">COSTO TOTAL</th>
              <th className="border border-slate-800 px-1 py-1 text-center whitespace-nowrap">UNID.</th>
              <th className="border border-slate-800 px-1 py-1 text-center whitespace-nowrap">TOTAL</th>
              <th className="border border-slate-800 px-1 py-1 text-center whitespace-nowrap">UNID.</th>
              <th className="border border-slate-800 px-1 py-1 text-center whitespace-nowrap">COSTO UNIT.</th>
              <th className="border border-slate-800 px-1 py-1 text-center whitespace-nowrap">COSTO TOTAL</th>
            </tr>
          </thead>
          <tbody>
            {report.rows.map((r) => (
              <tr key={r.productId} className="hover:bg-slate-50">
                <td className="border border-slate-600 px-1.5 py-1 text-center whitespace-nowrap">{r.code}</td>
                <td className="border border-slate-600 px-2 py-1 font-sans text-left truncate max-w-[230px]" title={r.description}>
                  {r.description}
                </td>
                <td className="border border-slate-600 px-1 py-1 text-right">{fmtArt177Qty(r.initialQty)}</td>
                <td className="border border-slate-600 px-1 py-1 text-right">{r.initialQty > 0 ? fmtArt177Num(r.initialUnitCost) : ''}</td>
                <td className="border border-slate-600 px-1 py-1 text-right">{r.initialQty > 0 ? fmtArt177Num(r.initialTotal) : ''}</td>
                <td className="border border-slate-600 px-1 py-1 text-right font-semibold text-emerald-800">{fmtArt177Qty(r.inQty)}</td>
                <td className="border border-slate-600 px-1 py-1 text-right">{r.inQty > 0 ? fmtArt177Num(r.inUnitCost) : ''}</td>
                <td className="border border-slate-600 px-1 py-1 text-right font-semibold text-emerald-800">{r.inQty > 0 ? fmtArt177Num(r.inTotal) : ''}</td>
                <td className="border border-slate-600 px-1 py-1 text-right font-semibold text-slate-900">{fmtArt177Qty(r.outQty)}</td>
                <td className="border border-slate-600 px-1 py-1 text-right">{r.outQty > 0 ? fmtArt177Num(r.outUnitCost) : ''}</td>
                <td className="border border-slate-600 px-1 py-1 text-right font-semibold text-slate-900">{r.outQty > 0 ? fmtArt177Num(r.outTotal) : ''}</td>
                <td className="border border-slate-600 px-1 py-1 text-right text-amber-800">{fmtArt177Qty(r.autoconsumoQty)}</td>
                <td className="border border-slate-600 px-1 py-1 text-right">{r.autoconsumoQty > 0 ? fmtArt177Num(r.autoconsumoUnitCost) : ''}</td>
                <td className="border border-slate-600 px-1 py-1 text-right text-amber-800">{r.autoconsumoQty > 0 ? fmtArt177Num(r.autoconsumoTotal) : ''}</td>
                <td className="border border-slate-600 px-1 py-1 text-right text-red-700">{fmtArt177Qty(r.retiroQty)}</td>
                <td className="border border-slate-600 px-1 py-1 text-right text-red-700">{r.retiroQty > 0 ? fmtArt177Num(r.retiroTotal) : ''}</td>
                <td className="border border-slate-600 px-1 py-1 text-right font-bold">{fmtArt177Qty(r.finalQty)}</td>
                <td className="border border-slate-600 px-1 py-1 text-right">{r.finalQty > 0 ? fmtArt177Num(r.finalUnitCost) : ''}</td>
                <td className="border border-slate-600 px-1 py-1 text-right font-bold">{r.finalQty > 0 ? fmtArt177Num(r.finalTotal) : ''}</td>
              </tr>
            ))}

            {Array.from({ length: blankCount }).map((_, idx) => (
              <tr key={`blank-${idx}`} className="h-[19px]">
                {Array.from({ length: 19 }).map((__, colIdx) => (
                  <td key={colIdx} className="border border-slate-400 px-1 py-0.5">&nbsp;</td>
                ))}
              </tr>
            ))}

            {/* Official TOTALES Row */}
            <tr className="bg-slate-200 font-bold text-slate-900">
              <td className="border border-slate-800 px-1.5 py-1.5">&nbsp;</td>
              <td className="border border-slate-800 px-2 py-1.5 text-right font-sans uppercase text-[10px]">
                TOTALES
              </td>
              <td className="border border-slate-800 px-1 py-1.5 text-right">{fmtArt177Num(report.totals.initialQty, false)}</td>
              <td className="border border-slate-800 px-1 py-1.5">&nbsp;</td>
              <td className="border border-slate-800 px-1 py-1.5 text-right">{fmtArt177Num(report.totals.initialTotal)}</td>
              <td className="border border-slate-800 px-1 py-1.5 text-right">{fmtArt177Num(report.totals.inQty, false)}</td>
              <td className="border border-slate-800 px-1 py-1.5">&nbsp;</td>
              <td className="border border-slate-800 px-1 py-1.5 text-right">{fmtArt177Num(report.totals.inTotal)}</td>
              <td className="border border-slate-800 px-1 py-1.5 text-right">{fmtArt177Num(report.totals.outQty, false)}</td>
              <td className="border border-slate-800 px-1 py-1.5">&nbsp;</td>
              <td className="border border-slate-800 px-1 py-1.5 text-right">{fmtArt177Num(report.totals.outTotal)}</td>
              <td className="border border-slate-800 px-1 py-1.5 text-right">{fmtArt177Num(report.totals.autoconsumoQty, false)}</td>
              <td className="border border-slate-800 px-1 py-1.5">&nbsp;</td>
              <td className="border border-slate-800 px-1 py-1.5 text-right">{fmtArt177Num(report.totals.autoconsumoTotal)}</td>
              <td className="border border-slate-800 px-1 py-1.5 text-right">{fmtArt177Num(report.totals.retiroQty, false)}</td>
              <td className="border border-slate-800 px-1 py-1.5 text-right">{fmtArt177Num(report.totals.retiroTotal)}</td>
              <td className="border border-slate-800 px-1 py-1.5 text-right">{fmtArt177Num(report.totals.finalQty, false)}</td>
              <td className="border border-slate-800 px-1 py-1.5">&nbsp;</td>
              <td className="border border-slate-800 px-1 py-1.5 text-right">{fmtArt177Num(report.totals.finalTotal)}</td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* Signatures Block */}
      <div className="grid grid-cols-3 gap-8 pt-8 pb-2 px-4 text-[10px] text-slate-700 text-center">
        <div>
          <div className="border-t border-slate-700 pt-1">Elaborado por / Responsable de Inventario</div>
        </div>
        <div>
          <div className="border-t border-slate-700 pt-1">Contador Público Colegiado (C.P.C.)</div>
        </div>
        <div>
          <div className="border-t border-slate-700 pt-1">Representante Legal / Sello</div>
        </div>
      </div>
    </div>
  );
}

export function Art177ReportView({
  settings,
  rates,
  products,
  kardex,
  onUpdateChecklist,
  onRecordArt177Movement,
}: Art177ReportViewProps) {
  const todayYmd = new Date().toISOString().slice(0, 10);
  const currentYm = todayYmd.slice(0, 7);

  const [subMode, setSubMode] = useState<'DIARIA' | 'MENSUAL' | 'RANGO' | 'CHECKLIST'>('DIARIA');
  const [selectedDay, setSelectedDay] = useState(todayYmd);
  const [selectedMonth, setSelectedMonth] = useState(currentYm);
  const [rangeFrom, setRangeFrom] = useState(`${currentYm}-01`);
  const [rangeTo, setRangeTo] = useState(todayYmd);

  const [scope, setScope] = useState<Art177Scope>('FISCAL');
  const [currency, setCurrency] = useState<Art177Currency>('VES');
  const [customRate, setCustomRate] = useState(rates.bcvUsd.toFixed(2));
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [onlyWithMovement, setOnlyWithMovement] = useState(false);
  const [includeBlankRows, setIncludeBlankRows] = useState(true);

  const [showPreviewModal, setShowPreviewModal] = useState(false);
  const [showMovModal, setShowMovModal] = useState(false);
  const [movProductId, setMovProductId] = useState(products[0]?.id || '');
  const [movType, setMovType] = useState<'AUTOCONSUMO' | 'RETIRO'>('AUTOCONSUMO');
  const [movBucket, setMovBucket] = useState<'fiscal' | 'no_fiscal'>('fiscal');
  const [movQty, setMovQty] = useState('1');
  const [movRef, setMovRef] = useState(`ART177-${todayYmd.replace(/-/g, '')}`);
  const [movNotes, setMovNotes] = useState('');
  const [savingMov, setSavingMov] = useState(false);

  const categories = useMemo(
    () => Array.from(new Set(products.filter((p) => p.active).map((p) => p.category))),
    [products],
  );

  const { dateFrom, dateTo, periodTitle } = useMemo(() => {
    if (subMode === 'DIARIA') {
      return {
        dateFrom: selectedDay,
        dateTo: selectedDay,
        periodTitle: `Día ${fmtArt177DateLabel(selectedDay)}`,
      };
    }
    if (subMode === 'MENSUAL') {
      const m = getMonthRange(selectedMonth);
      return {
        dateFrom: m.dateFrom,
        dateTo: m.dateTo,
        periodTitle: m.label,
      };
    }
    return {
      dateFrom: rangeFrom,
      dateTo: rangeTo >= rangeFrom ? rangeTo : rangeFrom,
      periodTitle: `${fmtArt177DateLabel(rangeFrom)} al ${fmtArt177DateLabel(rangeTo >= rangeFrom ? rangeTo : rangeFrom)}`,
    };
  }, [subMode, selectedDay, selectedMonth, rangeFrom, rangeTo]);

  const effectiveRate = Number(customRate) > 0 ? Number(customRate) : rates.bcvUsd;

  const report = useMemo(
    () =>
      buildArt177Report({
        products,
        kardex,
        dateFrom,
        dateTo,
        scope,
        currency,
        exchangeRate: effectiveRate,
        onlyWithMovement,
        categoryFilter,
        search,
      }),
    [products, kardex, dateFrom, dateTo, scope, currency, effectiveRate, onlyWithMovement, categoryFilter, search],
  );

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
      detail: 'Respaldo en base de datos SQLite local y exportación CSV/PDF disponible para fiscalizaciones del SENIAT.',
    },
    {
      key: 'igtfPerceptionConfigured',
      title: 'Control de Percepción IGTF 3% en Divisas (Gaceta Oficial 6.687)',
      detail: 'Cálculo separado del 3% de IGTF en pagos en efectivo USD o moneda extranjera.',
    },
  ];
  const complianceCount = Object.values(settings.art177Checklist).filter(Boolean).length;

  const currSuffix = currency === 'VES' ? ' Bs.' : ' $';
  const reportTitleType = subMode === 'CHECKLIST' ? 'DIARIA' : subMode;

  const handleDownloadPdf = () => {
    downloadArt177Pdf({
      report,
      settings,
      reportTitleType,
      includeBlankRows,
    });
  };

  const handleExportCsv = () => {
    exportArt177Csv(report, settings, periodTitle);
  };

  const handleSubmitMovement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onRecordArt177Movement || !movProductId) return;
    setSavingMov(true);
    try {
      await onRecordArt177Movement({
        productId: movProductId,
        movementType: movType,
        inventoryBucket: movBucket,
        quantity: Number(movQty || 0),
        referenceDoc: movRef.trim() || 'ART177-MOV',
        notes: movNotes.trim() || `${movType === 'AUTOCONSUMO' ? 'Autoconsumo' : 'Retiro'} registrado desde Art. 177`,
      });
      setShowMovModal(false);
      setMovNotes('');
      setMovQty('1');
    } finally {
      setSavingMov(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Sub-navigation bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <FileSpreadsheet className="w-5 h-5 text-[#EA580C]" />
            <span>Planillas Artículo 177 — Reglamento de la Ley de ISLR</span>
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Control valorado de Existencia Inicial, Entradas (Compras), Salidas (Ventas), Autoconsumo, Retiros e Inventario Final.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1 bg-slate-100 p-1 rounded-lg border border-slate-200">
          {([
            { id: 'DIARIA', label: 'Planilla Diaria' },
            { id: 'MENSUAL', label: 'Reporte Mensual' },
            { id: 'RANGO', label: 'Rango Fechas' },
            { id: 'CHECKLIST', label: `Checklist COT (${complianceCount}/${checklistItems.length})` },
          ] as const).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setSubMode(item.id)}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                subMode === item.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {/* CHECKLIST VIEW */}
      {subMode === 'CHECKLIST' ? (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Verificación de Deberes Formales (Art. 177 Código Orgánico Tributario)
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                {complianceCount} de {checklistItems.length} criterios verificados para auditorías fiscales SENIAT.
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                exportCsvForAccountant(
                  `Cumplimiento_Art177_COT_${todayYmd}.csv`,
                  ['Criterio Art. 177 COT / SENIAT', 'Estado', 'Detalle'],
                  checklistItems.map((it) => [
                    it.title,
                    settings.art177Checklist[it.key] ? 'CUMPLE' : 'PENDIENTE',
                    it.detail,
                  ]),
                )
              }
              className="px-3.5 py-2 bg-[#1E293B] text-white text-xs font-semibold rounded-lg flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Exportar Auditoría CSV</span>
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {checklistItems.map((item) => {
              const checked = settings.art177Checklist[item.key];
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() =>
                    onUpdateChecklist({
                      ...settings.art177Checklist,
                      [item.key]: !checked,
                    })
                  }
                  className={`text-left p-4 rounded-xl border transition-colors flex items-start gap-3 ${
                    checked ? 'border-emerald-300 bg-emerald-50/40' : 'border-slate-200 bg-slate-50'
                  }`}
                >
                  {checked ? (
                    <CheckSquare className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
                  ) : (
                    <Square className="w-5 h-5 text-slate-400 shrink-0 mt-0.5" />
                  )}
                  <div>
                    <div className="text-xs font-bold text-slate-900">{item.title}</div>
                    <p className="text-xs text-slate-600 mt-1 leading-relaxed">{item.detail}</p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        <>
          {/* Filter & Action Toolbar */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              {/* Period Controls */}
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <Calendar className="w-4 h-4 text-slate-400" />
                {subMode === 'DIARIA' && (
                  <>
                    <button
                      type="button"
                      onClick={() => setSelectedDay((d) => shiftDateYmd(d, -1))}
                      className="p-1.5 border border-slate-300 rounded-lg hover:bg-slate-50"
                      title="Día anterior"
                    >
                      <ChevronLeft className="w-4 h-4 text-slate-700" />
                    </button>
                    <input
                      type="date"
                      value={selectedDay}
                      onChange={(e) => setSelectedDay(e.target.value)}
                      className="px-2.5 py-1.5 border border-slate-300 rounded-lg font-mono-num text-xs font-semibold"
                    />
                    <button
                      type="button"
                      onClick={() => setSelectedDay((d) => shiftDateYmd(d, 1))}
                      className="p-1.5 border border-slate-300 rounded-lg hover:bg-slate-50"
                      title="Día siguiente"
                    >
                      <ChevronRight className="w-4 h-4 text-slate-700" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedDay(todayYmd)}
                      className="px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs font-medium hover:bg-slate-50"
                    >
                      Hoy
                    </button>
                  </>
                )}

                {subMode === 'MENSUAL' && (
                  <input
                    type="month"
                    value={selectedMonth}
                    onChange={(e) => setSelectedMonth(e.target.value)}
                    className="px-3 py-1.5 border border-slate-300 rounded-lg font-mono-num text-xs font-semibold"
                  />
                )}

                {subMode === 'RANGO' && (
                  <>
                    <span className="text-slate-600 font-medium">Desde:</span>
                    <input
                      type="date"
                      value={rangeFrom}
                      onChange={(e) => setRangeFrom(e.target.value)}
                      className="px-2.5 py-1.5 border border-slate-300 rounded-lg font-mono-num text-xs"
                    />
                    <span className="text-slate-600 font-medium">Hasta:</span>
                    <input
                      type="date"
                      value={rangeTo}
                      onChange={(e) => setRangeTo(e.target.value)}
                      className="px-2.5 py-1.5 border border-slate-300 rounded-lg font-mono-num text-xs"
                    />
                  </>
                )}
              </div>

              {/* Action Buttons */}
              <div className="flex flex-wrap items-center gap-2">
                {onRecordArt177Movement && (
                  <button
                    type="button"
                    onClick={() => {
                      if (!movProductId && products[0]) setMovProductId(products[0].id);
                      setShowMovModal(true);
                    }}
                    className="px-3 py-2 border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-semibold rounded-lg flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <MinusCircle className="w-3.5 h-3.5 text-amber-600" />
                    <span>Registrar Autoconsumo / Retiro</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleExportCsv}
                  className="px-3 py-2 border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-semibold rounded-lg flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Excel / CSV</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowPreviewModal(true)}
                  className="px-3.5 py-2 bg-[#1E293B] hover:bg-slate-800 text-white text-xs font-semibold rounded-lg flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>Vista Previa / Imprimir</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadPdf}
                  className="px-3.5 py-2 bg-[#EA580C] hover:bg-[#C2410C] text-white text-xs font-bold rounded-lg flex items-center gap-1.5 whitespace-nowrap"
                >
                  <FileDown className="w-3.5 h-3.5" />
                  <span>Descargar PDF</span>
                </button>
              </div>
            </div>

            {/* Secondary filters */}
            <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center gap-3 text-xs">
              <div className="flex items-center gap-1.5">
                <span className="text-slate-500 font-medium">Inventario:</span>
                <select
                  value={scope}
                  onChange={(e) => setScope(e.target.value as Art177Scope)}
                  className="px-2.5 py-1.5 border border-slate-300 rounded-lg font-medium bg-white"
                >
                  <option value="FISCAL">Solo Fiscal (SENIAT)</option>
                  <option value="CONSOLIDADO">Consolidado (Fiscal + No Fiscal)</option>
                  <option value="NO_FISCAL">Solo No Fiscal</option>
                </select>
              </div>

              <div className="flex items-center gap-1.5">
                <span className="text-slate-500 font-medium">Moneda:</span>
                <select
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value as Art177Currency)}
                  className="px-2.5 py-1.5 border border-slate-300 rounded-lg font-medium bg-white"
                >
                  <option value="VES">Bolívares (Bs. BCV)</option>
                  <option value="USD">Dólares (USD)</option>
                </select>
              </div>

              {currency === 'VES' && (
                <div className="flex items-center gap-1.5">
                  <span className="text-slate-500 font-medium">Tasa BCV:</span>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    value={customRate}
                    onChange={(e) => setCustomRate(e.target.value)}
                    className="w-20 px-2 py-1.5 border border-slate-300 rounded-lg font-mono-num text-xs"
                  />
                </div>
              )}

              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
              >
                <option value="ALL">Todas las Categorías</option>
                {categories.map((cat) => (
                  <option key={cat} value={cat}>{cat}</option>
                ))}
              </select>

              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filtrar código o producto..."
                className="px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs w-44"
              />

              <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-700 ml-auto">
                <input
                  type="checkbox"
                  checked={onlyWithMovement}
                  onChange={(e) => setOnlyWithMovement(e.target.checked)}
                />
                <span>Solo con movimiento</span>
              </label>

              <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-700">
                <input
                  type="checkbox"
                  checked={includeBlankRows}
                  onChange={(e) => setIncludeBlankRows(e.target.checked)}
                />
                <span>Filas en blanco (Planilla)</span>
              </label>
            </div>

            {/* Quick jump days with recorded movements */}
            {subMode === 'DIARIA' && report.movementDays.length > 0 && (
              <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center gap-2 text-[11px]">
                <span className="text-slate-500 font-medium">Días con movimientos registrados:</span>
                {report.movementDays.slice(0, 8).map((md) => (
                  <button
                    key={md.date}
                    type="button"
                    onClick={() => setSelectedDay(md.date)}
                    className={`px-2 py-0.5 rounded border font-mono-num transition-colors ${
                      selectedDay === md.date
                        ? 'bg-[#26323E] text-white border-[#26323E]'
                        : 'bg-slate-50 text-slate-700 border-slate-300 hover:bg-slate-100'
                    }`}
                  >
                    {fmtArt177DateLabel(md.date)} ({md.count})
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Valued Summary Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white border border-slate-200 rounded-xl p-3.5">
              <div className="text-[11px] font-medium text-slate-500">Existencia Inicial Valorada</div>
              <div className="font-mono-num text-lg font-bold text-slate-900 mt-0.5">
                {fmtArt177Num(report.totals.initialTotal)}{currSuffix}
              </div>
              <div className="font-mono-num text-[11px] text-slate-500">
                {fmtArt177Num(report.totals.initialQty, false)} unidades
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-3.5">
              <div className="text-[11px] font-medium text-slate-500">Entradas / Compras ({periodTitle})</div>
              <div className="font-mono-num text-lg font-bold text-emerald-700 mt-0.5">
                +{fmtArt177Num(report.totals.inTotal)}{currSuffix}
              </div>
              <div className="font-mono-num text-[11px] text-slate-500">
                {fmtArt177Num(report.totals.inQty, false)} unidades
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-3.5">
              <div className="text-[11px] font-medium text-slate-500">Salidas (Ventas + Autoconsumo + Retiros)</div>
              <div className="font-mono-num text-lg font-bold text-[#EA580C] mt-0.5">
                -{fmtArt177Num(report.totals.outTotal + report.totals.autoconsumoTotal + report.totals.retiroTotal)}{currSuffix}
              </div>
              <div className="font-mono-num text-[11px] text-slate-500">
                V: {fmtArt177Num(report.totals.outQty, false)} · A: {fmtArt177Num(report.totals.autoconsumoQty, false)} · R: {fmtArt177Num(report.totals.retiroQty, false)}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-3.5">
              <div className="text-[11px] font-medium text-slate-500">Inventario Final Valorado</div>
              <div className="font-mono-num text-lg font-bold text-slate-900 mt-0.5">
                {fmtArt177Num(report.totals.finalTotal)}{currSuffix}
              </div>
              <div className="font-mono-num text-[11px] text-slate-500">
                {fmtArt177Num(report.totals.finalQty, false)} unidades
              </div>
            </div>
          </div>

          {/* Inline Official Sheet */}
          <div className="bg-white border border-slate-300 rounded-xl shadow-xs overflow-hidden">
            <OfficialArt177Sheet
              report={report}
              settings={settings}
              reportTitleType={reportTitleType}
              includeBlankRows={includeBlankRows}
              idAttr={showPreviewModal ? undefined : 'printable-art177'}
            />
          </div>
        </>
      )}

      {/* Fullscreen Landscape Preview / Print Modal */}
      {showPreviewModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/75 flex flex-col p-3 sm:p-6">
          <div className="bg-[#26323E] text-white px-5 py-3 rounded-t-xl flex flex-wrap items-center justify-between gap-3 no-print">
            <div>
              <h3 className="text-sm font-bold">
                Vista Previa de Planilla Oficial Art. 177 — {periodTitle}
              </h3>
              <p className="text-[11px] text-slate-300">
                Formato horizontal (Carta / A4 Apaisado) listo para impresión física o descarga en PDF.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleDownloadPdf}
                className="px-3.5 py-2 bg-[#EA580C] hover:bg-[#C2410C] text-white text-xs font-bold rounded-lg flex items-center gap-1.5"
              >
                <FileDown className="w-3.5 h-3.5" />
                <span>Descargar PDF</span>
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="px-3.5 py-2 bg-slate-700 hover:bg-slate-600 text-white text-xs font-semibold rounded-lg flex items-center gap-1.5"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Imprimir</span>
              </button>
              <button
                type="button"
                onClick={() => setShowPreviewModal(false)}
                className="p-2 text-slate-300 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
          <div className="bg-slate-200 flex-1 overflow-auto p-3 sm:p-4 rounded-b-xl">
            <div className="bg-white shadow-xl border border-slate-300 mx-auto w-full max-w-[1600px]">
              <OfficialArt177Sheet
                report={report}
                settings={settings}
                reportTitleType={reportTitleType}
                includeBlankRows={includeBlankRows}
                idAttr="printable-art177"
              />
            </div>
          </div>
        </div>
      )}

      {/* Quick Autoconsumo / Retiro Modal */}
      {showMovModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4 no-print">
          <form
            onSubmit={handleSubmitMovement}
            className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-md p-5 space-y-4 text-xs"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-2">
              <h3 className="text-sm font-bold text-slate-900">
                Registrar Autoconsumo o Retiro (Art. 177)
              </h3>
              <button type="button" onClick={() => setShowMovModal(false)}>
                <X className="w-4 h-4 text-slate-400" />
              </button>
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">Producto *</label>
              <select
                required
                value={movProductId}
                onChange={(e) => setMovProductId(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              >
                {products.filter((p) => p.active).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.sku} — {p.name} (Fiscal: {p.stockFiscal} / NF: {p.stockNoFiscal})
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Columna Art. 177</label>
                <select
                  value={movType}
                  onChange={(e) => setMovType(e.target.value as 'AUTOCONSUMO' | 'RETIRO')}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                >
                  <option value="AUTOCONSUMO">Autoconsumo</option>
                  <option value="RETIRO">Retiro de Inventario</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Inventario</label>
                <select
                  value={movBucket}
                  onChange={(e) => setMovBucket(e.target.value as 'fiscal' | 'no_fiscal')}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                >
                  <option value="fiscal">Fiscal</option>
                  <option value="no_fiscal">No Fiscal</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Cantidad</label>
                <input
                  type="number"
                  step="any"
                  min="0.01"
                  required
                  value={movQty}
                  onChange={(e) => setMovQty(e.target.value)}
                  className="w-full px-3 py-2 font-mono-num border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Documento Ref.</label>
                <input
                  type="text"
                  required
                  value={movRef}
                  onChange={(e) => setMovRef(e.target.value)}
                  className="w-full px-3 py-2 font-mono-num border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">Motivo / Justificación</label>
              <input
                type="text"
                value={movNotes}
                onChange={(e) => setMovNotes(e.target.value)}
                placeholder="Ej: Uso interno en mantenimiento / Merma autorizada"
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowMovModal(false)}
                className="px-4 py-2 border border-slate-300 rounded-lg"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={savingMov}
                className="px-4 py-2 bg-[#EA580C] text-white font-semibold rounded-lg"
              >
                {savingMov ? 'Guardando...' : 'Registrar en Kardex y Art. 177'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
