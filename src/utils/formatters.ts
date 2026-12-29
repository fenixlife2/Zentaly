import type { PrinterBrand, SaleRecord } from '../types.ts';

/**
 * Redondeo matemático oficial (half-up / mitad hacia arriba alejándose de cero).
 * Corrige desviaciones de punto flotante IEEE-754 (ej. 1.005 -> 1.01, 35.855 -> 35.86).
 */
export function roundOfficial(value: number, decimals = 2): number {
  if (!Number.isFinite(value)) return 0;
  const d = Math.max(0, Math.trunc(decimals));
  if (value === 0) return 0;
  const sign = value < 0 ? -1 : 1;
  const abs = Math.abs(value);
  const factor = Math.pow(10, d);
  const scaled = Number(abs.toPrecision(15)) * factor;
  const normalizedScaled = Number(scaled.toPrecision(15));
  const rounded = Math.floor(normalizedScaled + 0.5);
  const result = (sign * rounded) / factor;
  return Object.is(result, -0) ? 0 : result;
}

export function formatUsd(amount: number): string {
  const safe = roundOfficial(amount, 2);
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(safe);
}

export function formatBs(amount: number): string {
  const safe = roundOfficial(amount, 2);
  return `${new Intl.NumberFormat('es-VE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(safe)} Bs.`;
}

export function formatDateTime(iso: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return new Intl.DateTimeFormat('es-VE', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}

export function formatDateOnly(iso: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return new Intl.DateTimeFormat('es-VE', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(d);
}

export function exportCsvForAccountant(filename: string, headers: string[], rows: (string | number)[][]): void {
  const escapeCell = (cell: string | number) => {
    const str = String(cell ?? '');
    if (str.includes(';') || str.includes(',') || str.includes('"') || str.includes('\n')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const csvLines = [headers.map(escapeCell).join(';'), ...rows.map((r) => r.map(escapeCell).join(';'))];
  const bom = '\uFEFF';
  const blob = new Blob([bom + csvLines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function buildFiscalPrinterCommands(sale: SaleRecord, brand: PrinterBrand): string[] {
  const rate = sale.exchangeRateUsed || 1;
  const cmds: string[] = [];

  if (
    brand === 'BIXOLON_SRP812' ||
    brand === 'BIXOLON_SRP350' ||
    brand === 'THE_FACTORY_HKA80' ||
    brand === 'ACLAS_PP7F3' ||
    brand === 'PNP_PF220'
  ) {
    // Protocolo TFHKA / The Factory HKA Venezuela
    cmds.push(`iR*${sale.clientRif}`);
    cmds.push(`iS*${sale.clientName.slice(0, 40)}`);
    cmds.push(`i01CAJA: ${sale.registerName} | CAJERO: ${sale.cashierName}`);
    for (const item of sale.items) {
      const taxFlag = item.taxType === 'exempt_0' ? ' ' : item.taxType === 'reduced_8' ? '"' : '!';
      const unitBs = Math.round(item.unitPriceUsd * rate * 100)
        .toString()
        .padStart(10, '0');
      const qtyStr = Math.round(item.quantity * 1000)
        .toString()
        .padStart(8, '0');
      cmds.push(`${taxFlag}${unitBs}${qtyStr}${item.name.slice(0, 36)}`);
    }
    if (sale.igtf3Usd > 0) {
      cmds.push(`101${Math.round(sale.igtf3Usd * rate * 100).toString().padStart(12, '0')} // PERCEPCION IGTF 3%`);
    }
    cmds.push('101 // CIERRE DE PAGO Y EMISION FISCAL');
  } else if (brand === 'HASAR_250F' || brand === 'EPSON_TMU220F' || brand === 'BEMATECH_MP4000') {
    // Protocolo Hasar / Epson Fiscal VE
    cmds.push(`@SetCustomerData|${sale.clientName.slice(0, 35)}|${sale.clientRif}|C`);
    cmds.push(`@OpenFiscalReceipt|A`);
    for (const item of sale.items) {
      const ivaPct = item.taxType === 'exempt_0' ? '0.00' : item.taxType === 'reduced_8' ? '8.00' : '16.00';
      cmds.push(`@PrintLineItem|${item.name.slice(0, 28)}|${roundOfficial(item.quantity, 2).toFixed(2)}|${roundOfficial(item.unitPriceUsd * rate, 2).toFixed(2)}|${ivaPct}|M`);
    }
    cmds.push(`@Subtotal|P`);
    cmds.push(`@TotalTender|${sale.paymentMethod}|${roundOfficial(sale.totalVes, 2).toFixed(2)}`);
    cmds.push(`@CloseFiscalReceipt`);
  } else {
    // ESC/POS Térmica No Fiscal (perfil exacto por ancho 80mm / 58mm y corte)
    const is58mm = brand === 'XPRINTER_XP58IIH' || brand === 'GENERICA_TERMICA_58MM';
    const cols = is58mm ? 32 : 48;
    const descLimit = is58mm ? 16 : 28;
    const hasAutoCut = !is58mm;
    cmds.push(`ESC @ (Inicializar impresora ESC/POS — ${is58mm ? '58mm / 32 col' : '80mm / 48 col'})`);
    cmds.push(`ESC M 0 (Fuente A nítida)`);
    cmds.push(`ESC t 16 (Tabla WPC1252 para tildes y ñ)`);
    cmds.push(`ESC a 1 (Centrar encabezado)`);
    cmds.push(`TEXT "${sale.documentKind === 'NOTA_ENTREGA_NO_FISCAL' ? 'NOTA DE ENTREGA (NO FISCAL)' : 'COMPROBANTE INTERNO'}"`);
    cmds.push(`TEXT "${'DOC: ' + sale.invoiceNumber + ' | ' + sale.clientRif}"`);
    for (const item of sale.items) {
      const lineStr = `${item.quantity} ${item.unitCode} ${item.name.slice(0, descLimit)} $${item.totalUsd.toFixed(2)}`;
      cmds.push(`LINE "${lineStr.slice(0, cols)}"`);
    }
    cmds.push(`TEXT "TOTAL USD: ${sale.totalUsd.toFixed(2)} | BS: ${sale.totalVes.toFixed(2)}"`);
    if (hasAutoCut) {
      cmds.push(`ESC d 4 (Avanzar 4 líneas)`);
      cmds.push(`GS V 66 0 (Corte parcial automático)`);
    } else {
      cmds.push(`ESC d 5 (Avanzar 5 líneas hasta sierra manual — SIN comando GS V)`);
    }
  }
  return cmds;
}

export function generateBarcodeBars(code: string): number[] {
  const normalized = (code || '000000000000').trim();
  const bars: number[] = [2, 1, 2]; // start guard
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized.charCodeAt(i);
    bars.push(((ch >> 4) & 3) + 1);
    bars.push(((ch >> 2) & 3) + 1);
    bars.push((ch & 3) + 1);
    bars.push(((ch >> 1) & 1) + 1);
  }
  bars.push(2, 1, 2); // end guard
  return bars;
}
