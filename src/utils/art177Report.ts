import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { BusinessSettings, KardexMovement, Product } from '../types.ts';
import { exportCsvForAccountant } from './formatters.ts';

export type Art177Scope = 'FISCAL' | 'CONSOLIDADO' | 'NO_FISCAL';
export type Art177Currency = 'VES' | 'USD';

export interface Art177Row {
  productId: string;
  code: string;
  description: string;
  category: string;
  unitCode: string;
  initialQty: number;
  initialUnitCost: number;
  initialTotal: number;
  inQty: number;
  inUnitCost: number;
  inTotal: number;
  outQty: number;
  outUnitCost: number;
  outTotal: number;
  autoconsumoQty: number;
  autoconsumoUnitCost: number;
  autoconsumoTotal: number;
  retiroQty: number;
  retiroTotal: number;
  finalQty: number;
  finalUnitCost: number;
  finalTotal: number;
  hasMovement: boolean;
}

export interface Art177Totals {
  initialQty: number;
  initialTotal: number;
  inQty: number;
  inTotal: number;
  outQty: number;
  outTotal: number;
  autoconsumoQty: number;
  autoconsumoTotal: number;
  retiroQty: number;
  retiroTotal: number;
  finalQty: number;
  finalTotal: number;
}

export interface Art177ReportData {
  dateFrom: string;
  dateTo: string;
  scope: Art177Scope;
  currency: Art177Currency;
  exchangeRate: number;
  rows: Art177Row[];
  totals: Art177Totals;
  movementDays: { date: string; count: number }[];
}

export function fmtArt177Num(val: number, forceDecimals = true): string {
  const safe = Number.isFinite(val) ? val : 0;
  return new Intl.NumberFormat('es-VE', {
    minimumFractionDigits: forceDecimals ? 2 : Number.isInteger(safe) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(safe);
}

export function fmtArt177Qty(val: number): string {
  const safe = Number.isFinite(val) ? val : 0;
  if (Math.abs(safe) < 0.0001) return '';
  return new Intl.NumberFormat('es-VE', {
    minimumFractionDigits: Number.isInteger(safe) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(safe);
}

export function fmtArt177DateLabel(ymd: string): string {
  if (!ymd || ymd.length < 10) return ymd;
  const [y, m, d] = ymd.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}

export function getMonthRange(ym: string): { dateFrom: string; dateTo: string; label: string } {
  const [yStr, mStr] = ym.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const lastDay = new Date(year, month, 0).getDate();
  const monthName = new Intl.DateTimeFormat('es-VE', { month: 'long', year: 'numeric' }).format(
    new Date(year, month - 1, 1),
  );
  return {
    dateFrom: `${yStr}-${mStr}-01`,
    dateTo: `${yStr}-${mStr}-${String(lastDay).padStart(2, '0')}`,
    label: monthName.charAt(0).toUpperCase() + monthName.slice(1),
  };
}

export function buildArt177Report(params: {
  products: Product[];
  kardex: KardexMovement[];
  dateFrom: string;
  dateTo: string;
  scope: Art177Scope;
  currency: Art177Currency;
  exchangeRate: number;
  onlyWithMovement?: boolean;
  categoryFilter?: string;
  search?: string;
}): Art177ReportData {
  const {
    products,
    kardex,
    dateFrom,
    dateTo,
    scope,
    currency,
    exchangeRate,
    onlyWithMovement = false,
    categoryFilter = 'ALL',
    search = '',
  } = params;

  const rate = currency === 'VES' ? (exchangeRate > 0 ? exchangeRate : 1) : 1;
  const q = search.trim().toLowerCase();

  // Group relevant movement days for quick lookup
  const dayCounts = new Map<string, number>();
  for (const m of kardex) {
    if (scope === 'FISCAL' && m.inventoryBucket !== 'fiscal') continue;
    if (scope === 'NO_FISCAL' && m.inventoryBucket !== 'no_fiscal') continue;
    if (
      scope === 'CONSOLIDADO' &&
      (m.type === 'TRASLADO_A_FISCAL' || m.type === 'TRASLADO_A_NO_FISCAL')
    ) {
      continue;
    }
    const day = m.date.slice(0, 10);
    dayCounts.set(day, (dayCounts.get(day) || 0) + 1);
  }
  const movementDays = Array.from(dayCounts.entries())
    .map(([date, count]) => ({ date, count }))
    .sort((a, b) => b.date.localeCompare(a.date));

  const rows: Art177Row[] = [];

  for (const p of products) {
    if (!p.active) continue;
    if (categoryFilter !== 'ALL' && p.category !== categoryFilter) continue;
    if (
      q &&
      !p.sku.toLowerCase().includes(q) &&
      !p.name.toLowerCase().includes(q) &&
      !p.barcode.toLowerCase().includes(q)
    ) {
      continue;
    }

    const currentStock =
      scope === 'FISCAL'
        ? p.stockFiscal
        : scope === 'NO_FISCAL'
          ? p.stockNoFiscal
          : p.stockFiscal + p.stockNoFiscal;

    const relevantMovs = kardex.filter((m) => {
      if (m.productId !== p.id) return false;
      if (scope === 'FISCAL' && m.inventoryBucket !== 'fiscal') return false;
      if (scope === 'NO_FISCAL' && m.inventoryBucket !== 'no_fiscal') return false;
      if (
        scope === 'CONSOLIDADO' &&
        (m.type === 'TRASLADO_A_FISCAL' || m.type === 'TRASLADO_A_NO_FISCAL')
      ) {
        return false;
      }
      return true;
    });

    // Net movements strictly AFTER dateTo to reconstruct closing balance on dateTo
    let netAfterEnd = 0;
    let inQty = 0;
    let inValUsd = 0;
    let outQty = 0;
    let outValUsd = 0;
    let autoconsumoQty = 0;
    let autoconsumoValUsd = 0;
    let retiroQty = 0;
    let retiroValUsd = 0;

    for (const m of relevantMovs) {
      const mDay = m.date.slice(0, 10);
      const unitCost = m.unitCostUsd > 0 ? m.unitCostUsd : p.costUsd;

      if (mDay > dateTo) {
        netAfterEnd += (m.qtyIn || 0) - (m.qtyOut || 0);
        continue;
      }
      if (mDay < dateFrom) {
        continue;
      }

      // Within [dateFrom, dateTo]
      if (m.qtyIn > 0) {
        inQty += m.qtyIn;
        inValUsd += m.qtyIn * unitCost;
      }
      if (m.qtyOut > 0) {
        if (m.type === 'AUTOCONSUMO') {
          autoconsumoQty += m.qtyOut;
          autoconsumoValUsd += m.qtyOut * unitCost;
        } else if (m.type === 'RETIRO' || m.type === 'AJUSTE_SALIDA') {
          retiroQty += m.qtyOut;
          retiroValUsd += m.qtyOut * unitCost;
        } else {
          outQty += m.qtyOut;
          outValUsd += m.qtyOut * unitCost;
        }
      }
    }

    const finalQty = Math.max(0, Number((currentStock - netAfterEnd).toFixed(4)));
    const initialQty = Math.max(
      0,
      Number((finalQty - inQty + outQty + autoconsumoQty + retiroQty).toFixed(4)),
    );

    const hasMovement = inQty > 0 || outQty > 0 || autoconsumoQty > 0 || retiroQty > 0;
    if (onlyWithMovement && !hasMovement) continue;

    const baseCostUnit = Number((p.costUsd * rate).toFixed(2));
    const initialTotal = Number((initialQty * baseCostUnit).toFixed(2));

    const inUnitCost = inQty > 0 ? Number(((inValUsd / inQty) * rate).toFixed(2)) : 0;
    const inTotal = Number((inValUsd * rate).toFixed(2));

    const outUnitCost = outQty > 0 ? Number(((outValUsd / outQty) * rate).toFixed(2)) : 0;
    const outTotal = Number((outValUsd * rate).toFixed(2));

    const autoconsumoUnitCost =
      autoconsumoQty > 0 ? Number(((autoconsumoValUsd / autoconsumoQty) * rate).toFixed(2)) : 0;
    const autoconsumoTotal = Number((autoconsumoValUsd * rate).toFixed(2));

    const retiroTotal = Number((retiroValUsd * rate).toFixed(2));

    // Weighted average cost for final valuation if there were purchases, else base cost
    const finalUnitCost =
      inQty > 0 && initialQty + inQty > 0
        ? Number(((initialTotal + inTotal) / (initialQty + inQty)).toFixed(2))
        : baseCostUnit;
    const finalTotal = Number((finalQty * finalUnitCost).toFixed(2));

    rows.push({
      productId: p.id,
      code: p.sku,
      description: p.name,
      category: p.category,
      unitCode: p.baseUnit,
      initialQty,
      initialUnitCost: baseCostUnit,
      initialTotal,
      inQty,
      inUnitCost,
      inTotal,
      outQty,
      outUnitCost,
      outTotal,
      autoconsumoQty,
      autoconsumoUnitCost,
      autoconsumoTotal,
      retiroQty,
      retiroTotal,
      finalQty,
      finalUnitCost,
      finalTotal,
      hasMovement,
    });
  }

  // Sort by SKU/code ascending like standard inventory ledgers
  rows.sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));

  const totals = rows.reduce<Art177Totals>(
    (acc, r) => {
      acc.initialQty = Number((acc.initialQty + r.initialQty).toFixed(4));
      acc.initialTotal = Number((acc.initialTotal + r.initialTotal).toFixed(2));
      acc.inQty = Number((acc.inQty + r.inQty).toFixed(4));
      acc.inTotal = Number((acc.inTotal + r.inTotal).toFixed(2));
      acc.outQty = Number((acc.outQty + r.outQty).toFixed(4));
      acc.outTotal = Number((acc.outTotal + r.outTotal).toFixed(2));
      acc.autoconsumoQty = Number((acc.autoconsumoQty + r.autoconsumoQty).toFixed(4));
      acc.autoconsumoTotal = Number((acc.autoconsumoTotal + r.autoconsumoTotal).toFixed(2));
      acc.retiroQty = Number((acc.retiroQty + r.retiroQty).toFixed(4));
      acc.retiroTotal = Number((acc.retiroTotal + r.retiroTotal).toFixed(2));
      acc.finalQty = Number((acc.finalQty + r.finalQty).toFixed(4));
      acc.finalTotal = Number((acc.finalTotal + r.finalTotal).toFixed(2));
      return acc;
    },
    {
      initialQty: 0,
      initialTotal: 0,
      inQty: 0,
      inTotal: 0,
      outQty: 0,
      outTotal: 0,
      autoconsumoQty: 0,
      autoconsumoTotal: 0,
      retiroQty: 0,
      retiroTotal: 0,
      finalQty: 0,
      finalTotal: 0,
    },
  );

  return {
    dateFrom,
    dateTo,
    scope,
    currency,
    exchangeRate,
    rows,
    totals,
    movementDays,
  };
}

export function exportArt177Csv(
  report: Art177ReportData,
  settings: BusinessSettings,
  periodLabel: string,
): void {
  const scopeLabel =
    report.scope === 'FISCAL'
      ? 'Fiscal'
      : report.scope === 'NO_FISCAL'
        ? 'NoFiscal'
        : 'Consolidado';
  const filename = `Art177_ISLR_${periodLabel.replace(/\s+/g, '_')}_${scopeLabel}_${report.currency}.csv`;

  const headers = [
    'CODIGO',
    'DESCRIPCION',
    'UND BASE',
    'EX. INICIAL UNID.',
    `EX. INICIAL COSTO UNIT. (${report.currency})`,
    `EX. INICIAL COSTO TOTAL (${report.currency})`,
    'ENTRADAS UNID.',
    `ENTRADAS COSTO UNIT. (${report.currency})`,
    `ENTRADAS COSTO TOTAL (${report.currency})`,
    'SALIDAS UNID.',
    `SALIDAS COSTO UNIT. (${report.currency})`,
    `SALIDAS COSTO TOTAL (${report.currency})`,
    'AUTOCONSUMO UNID.',
    `AUTOCONSUMO COSTO UNIT. (${report.currency})`,
    `AUTOCONSUMO COSTO TOTAL (${report.currency})`,
    'RETIROS UNID.',
    `RETIROS TOTAL (${report.currency})`,
    'INV. FINAL UNID.',
    `INV. FINAL COSTO UNIT. (${report.currency})`,
    `INV. FINAL COSTO TOTAL (${report.currency})`,
  ];

  const rows: (string | number)[][] = report.rows.map((r) => [
    r.code,
    r.description,
    r.unitCode,
    r.initialQty,
    r.initialUnitCost.toFixed(2),
    r.initialTotal.toFixed(2),
    r.inQty,
    r.inUnitCost.toFixed(2),
    r.inTotal.toFixed(2),
    r.outQty,
    r.outUnitCost.toFixed(2),
    r.outTotal.toFixed(2),
    r.autoconsumoQty,
    r.autoconsumoUnitCost.toFixed(2),
    r.autoconsumoTotal.toFixed(2),
    r.retiroQty,
    r.retiroTotal.toFixed(2),
    r.finalQty,
    r.finalUnitCost.toFixed(2),
    r.finalTotal.toFixed(2),
  ]);

  rows.push([
    '',
    `TOTALES (${settings.companyName} - RIF ${settings.companyRif})`,
    '',
    report.totals.initialQty,
    '',
    report.totals.initialTotal.toFixed(2),
    report.totals.inQty,
    '',
    report.totals.inTotal.toFixed(2),
    report.totals.outQty,
    '',
    report.totals.outTotal.toFixed(2),
    report.totals.autoconsumoQty,
    '',
    report.totals.autoconsumoTotal.toFixed(2),
    report.totals.retiroQty,
    report.totals.retiroTotal.toFixed(2),
    report.totals.finalQty,
    '',
    report.totals.finalTotal.toFixed(2),
  ]);

  exportCsvForAccountant(filename, headers, rows);
}

export function downloadArt177Pdf(params: {
  report: Art177ReportData;
  settings: BusinessSettings;
  reportTitleType: 'DIARIA' | 'MENSUAL' | 'RANGO';
  includeBlankRows?: boolean;
}): void {
  const { report, settings, reportTitleType, includeBlankRows = true } = params;

  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: 'letter', // 279.4 x 215.9 mm
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 8;

  const scopeLabel =
    report.scope === 'FISCAL'
      ? 'INVENTARIO FISCAL'
      : report.scope === 'NO_FISCAL'
        ? 'INVENTARIO NO FISCAL'
        : 'CONSOLIDADO (FISCAL + NO FISCAL)';

  const currencyLabel =
    report.currency === 'VES'
      ? `Bolívares (Bs.) — Tasa BCV: ${report.exchangeRate.toFixed(2)} Bs/$`
      : 'Dólares Estadounidenses (USD)';

  const drawHeader = () => {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(15, 23, 42);
    doc.text('CONTROL DE ENTRADAS Y SALIDAS DE INVENTARIOS.', pageWidth / 2, 11, { align: 'center' });
    doc.setFontSize(9.5);
    doc.text('ARTÍCULO 177 REGLAMENTO DE LA LEY DE ISLR', pageWidth / 2, 15.8, { align: 'center' });

    doc.setFontSize(7.2);
    doc.setFont('helvetica', 'bold');
    doc.text(`PLANILLA ${reportTitleType}`, pageWidth - marginX, 11, { align: 'right' });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    doc.text(scopeLabel, pageWidth - marginX, 15.2, { align: 'right' });

    // Left company details matching official form
    doc.setFontSize(7.5);
    doc.setFont('helvetica', 'bold');
    doc.text('EMPRESA:', marginX, 11);
    doc.setFont('helvetica', 'normal');
    doc.text(settings.companyName.slice(0, 48), marginX + 16, 11);
    doc.setLineWidth(0.2);
    doc.line(marginX + 15.5, 11.8, marginX + 86, 11.8);

    doc.setFont('helvetica', 'bold');
    doc.text('RIF:', marginX, 15.8);
    doc.setFont('helvetica', 'normal');
    doc.text(settings.companyRif, marginX + 8, 15.8);
    doc.line(marginX + 7.5, 16.6, marginX + 48, 16.6);

    doc.setFont('helvetica', 'bold');
    doc.text('PERÍODO:   DESDE:', marginX, 21.5);
    doc.setFont('helvetica', 'normal');
    doc.text(fmtArt177DateLabel(report.dateFrom), marginX + 28, 21.5);
    doc.line(marginX + 26.5, 22.3, marginX + 54, 22.3);

    doc.setFont('helvetica', 'bold');
    doc.text('HASTA:', marginX + 58, 21.5);
    doc.setFont('helvetica', 'normal');
    doc.text(fmtArt177DateLabel(report.dateTo), marginX + 70, 21.5);
    doc.line(marginX + 68.5, 22.3, marginX + 96, 22.3);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.8);
    doc.text(`Moneda de valoración: ${currencyLabel}`, pageWidth - marginX, 21.5, { align: 'right' });
  };

  // Build table body
  const body: (string | number)[][] = report.rows.map((r) => [
    r.code,
    r.description,
    fmtArt177Qty(r.initialQty),
    r.initialQty > 0 ? fmtArt177Num(r.initialUnitCost) : '',
    r.initialQty > 0 ? fmtArt177Num(r.initialTotal) : '',
    fmtArt177Qty(r.inQty),
    r.inQty > 0 ? fmtArt177Num(r.inUnitCost) : '',
    r.inQty > 0 ? fmtArt177Num(r.inTotal) : '',
    fmtArt177Qty(r.outQty),
    r.outQty > 0 ? fmtArt177Num(r.outUnitCost) : '',
    r.outQty > 0 ? fmtArt177Num(r.outTotal) : '',
    fmtArt177Qty(r.autoconsumoQty),
    r.autoconsumoQty > 0 ? fmtArt177Num(r.autoconsumoUnitCost) : '',
    r.autoconsumoQty > 0 ? fmtArt177Num(r.autoconsumoTotal) : '',
    fmtArt177Qty(r.retiroQty),
    r.retiroQty > 0 ? fmtArt177Num(r.retiroTotal) : '',
    fmtArt177Qty(r.finalQty),
    r.finalQty > 0 ? fmtArt177Num(r.finalUnitCost) : '',
    r.finalQty > 0 ? fmtArt177Num(r.finalTotal) : '',
  ]);

  if (includeBlankRows) {
    const minRows = 18;
    const needed = Math.max(0, minRows - body.length);
    for (let i = 0; i < needed; i++) {
      body.push(new Array(19).fill(''));
    }
  }

  // Totals row
  body.push([
    '',
    'TOTALES',
    fmtArt177Num(report.totals.initialQty, false),
    '',
    fmtArt177Num(report.totals.initialTotal),
    fmtArt177Num(report.totals.inQty, false),
    '',
    fmtArt177Num(report.totals.inTotal),
    fmtArt177Num(report.totals.outQty, false),
    '',
    fmtArt177Num(report.totals.outTotal),
    fmtArt177Num(report.totals.autoconsumoQty, false),
    '',
    fmtArt177Num(report.totals.autoconsumoTotal),
    fmtArt177Num(report.totals.retiroQty, false),
    fmtArt177Num(report.totals.retiroTotal),
    fmtArt177Num(report.totals.finalQty, false),
    '',
    fmtArt177Num(report.totals.finalTotal),
  ]);

  const totalRowIdx = body.length - 1;

  autoTable(doc, {
    startY: 25,
    margin: { left: marginX, right: marginX, top: 25, bottom: 20 },
    head: [
      [
        { content: 'CÓDIGO', rowSpan: 2, styles: { halign: 'center', valign: 'middle' } },
        { content: 'DESCRIPCIÓN', rowSpan: 2, styles: { halign: 'center', valign: 'middle' } },
        { content: 'EXISTENCIA INICIAL', colSpan: 3, styles: { halign: 'center' } },
        { content: 'ENTRADAS (Compras)', colSpan: 3, styles: { halign: 'center' } },
        { content: 'SALIDAS (Ventas)', colSpan: 3, styles: { halign: 'center' } },
        { content: 'AUTOCONSUMO', colSpan: 3, styles: { halign: 'center' } },
        { content: 'RETIROS', colSpan: 2, styles: { halign: 'center' } },
        { content: 'INVENTARIO FINAL', colSpan: 3, styles: { halign: 'center' } },
      ],
      [
        'UNID.',
        'COSTO UNIT.',
        'COSTO TOTAL',
        'UNID.',
        'COSTO UNIT.',
        'COSTO TOTAL',
        'UNID.',
        'COSTO UNIT.',
        'COSTO TOTAL',
        'UNID.',
        'COSTO UNIT.',
        'COSTO TOTAL',
        'UNID.',
        'TOTAL',
        'UNID.',
        'COSTO UNIT.',
        'COSTO TOTAL',
      ],
    ],
    body,
    theme: 'grid',
    styles: {
      font: 'helvetica',
      fontSize: 5.9,
      textColor: [15, 23, 42],
      lineColor: [55, 65, 81],
      lineWidth: 0.15,
      cellPadding: { top: 1.5, bottom: 1.5, left: 1.2, right: 1.2 },
      valign: 'middle',
      minCellHeight: 6.2,
    },
    headStyles: {
      fillColor: [226, 232, 240],
      textColor: [15, 23, 42],
      fontStyle: 'bold',
      fontSize: 5.4,
      halign: 'center',
      lineColor: [30, 41, 59],
      lineWidth: 0.25,
      cellPadding: { top: 1.2, bottom: 1.2, left: 0.8, right: 0.8 },
    },
    columnStyles: {
      0: { cellWidth: 14, halign: 'center' }, // CODIGO
      1: { cellWidth: 44.4, halign: 'left' }, // DESCRIPCION (total width = 263.4mm)
      2: { cellWidth: 9.5, halign: 'right' }, // INI UNID
      3: { cellWidth: 13.5, halign: 'right' }, // INI UNIT
      4: { cellWidth: 16.5, halign: 'right' }, // INI TOT
      5: { cellWidth: 9.5, halign: 'right' }, // ENT UNID
      6: { cellWidth: 13.5, halign: 'right' }, // ENT UNIT
      7: { cellWidth: 16.5, halign: 'right' }, // ENT TOT
      8: { cellWidth: 9.5, halign: 'right' }, // SAL UNID
      9: { cellWidth: 13.5, halign: 'right' }, // SAL UNIT
      10: { cellWidth: 16.5, halign: 'right' }, // SAL TOT
      11: { cellWidth: 9.5, halign: 'right' }, // AUTO UNID
      12: { cellWidth: 12.5, halign: 'right' }, // AUTO UNIT
      13: { cellWidth: 14.5, halign: 'right' }, // AUTO TOT
      14: { cellWidth: 9.5, halign: 'right' }, // RET UNID
      15: { cellWidth: 14.5, halign: 'right' }, // RET TOT
      16: { cellWidth: 9.5, halign: 'right' }, // FIN UNID
      17: { cellWidth: 13.5, halign: 'right' }, // FIN UNIT
      18: { cellWidth: 17, halign: 'right' }, // FIN TOT
    },
    didParseCell(data) {
      if (data.section === 'body' && data.row.index === totalRowIdx) {
        data.cell.styles.fillColor = [226, 232, 240];
        data.cell.styles.fontStyle = 'bold';
        data.cell.styles.fontSize = 5.9;
        data.cell.styles.lineWidth = 0.25;
        data.cell.styles.lineColor = [15, 23, 42];
        if (data.column.index === 1) {
          data.cell.styles.halign = 'right';
        }
      }
    },
    didDrawPage() {
      drawHeader();
    },
  });

  // Add signature footer on last page
  const totalPages = doc.getNumberOfPages();
  doc.setPage(totalPages);
  const sigY = pageHeight - 10;
  doc.setLineWidth(0.2);
  doc.setDrawColor(51, 65, 85);
  doc.setFontSize(6.5);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(51, 65, 85);

  doc.line(marginX + 8, sigY - 3, marginX + 68, sigY - 3);
  doc.text('Elaborado por / Responsable de Inventario', marginX + 38, sigY, { align: 'center' });

  doc.line(pageWidth / 2 - 32, sigY - 3, pageWidth / 2 + 32, sigY - 3);
  doc.text('Contador Público Colegiado (C.P.C.)', pageWidth / 2, sigY, { align: 'center' });

  doc.line(pageWidth - marginX - 68, sigY - 3, pageWidth - marginX - 8, sigY - 3);
  doc.text('Representante Legal / Sello de la Empresa', pageWidth - marginX - 38, sigY, { align: 'center' });

  doc.setFontSize(6);
  doc.text(
    `Página ${totalPages} de ${totalPages}  ·  Generado: ${new Intl.DateTimeFormat('es-VE', { dateStyle: 'short', timeStyle: 'short' }).format(new Date())}`,
    pageWidth - marginX,
    pageHeight - 3.5,
    { align: 'right' },
  );

  const filePeriod =
    report.dateFrom === report.dateTo ? report.dateFrom : `${report.dateFrom}_al_${report.dateTo}`;
  doc.save(`Planilla_Art177_${reportTitleType}_${filePeriod}_${report.currency}.pdf`);
}
