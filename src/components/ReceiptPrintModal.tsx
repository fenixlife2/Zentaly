import { useState } from 'react';
import { Printer, Terminal, Usb, X } from 'lucide-react';
import type { BusinessSettings, PrinterConfig, SaleRecord, ZReport } from '../types.ts';
import { buildFiscalPrinterCommands, formatBs, formatDateTime, formatUsd } from '../utils/formatters.ts';
import { buildEscPosReceiptBytes, getCatalogEntry, sendRawBytesViaWebSerial } from '../utils/printerCatalog.ts';

interface ReceiptPrintModalProps {
  sale?: SaleRecord | null;
  zReport?: ZReport | null;
  xReportData?: {
    registerCode: string;
    cashierName: string;
    openedAt: string;
    salesCount: number;
    fiscalUsd: number;
    noFiscalUsd: number;
    totalUsd: number;
    exchangeRate: number;
    refundsUsd?: number;
    refundsBs?: number;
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
  } | null;
  printer?: PrinterConfig;
  settings: BusinessSettings;
  onClose: () => void;
}

export function ReceiptPrintModal({
  sale,
  zReport,
  xReportData,
  printer,
  settings,
  onClose,
}: ReceiptPrintModalProps) {
  const [showCommands, setShowCommands] = useState(false);
  const [serialStatus, setSerialStatus] = useState<string>('');

  const catalogEntry = printer ? getCatalogEntry(printer.brand) : undefined;
  const is58mm = (printer?.paperWidthMm ?? catalogEntry?.paperWidthMm ?? 80) === 58;
  const colsPerLine = printer?.columnsPerLine ?? catalogEntry?.columnsPerLine ?? (is58mm ? 32 : 48);
  const printableWidthMm = printer?.printableWidthMm ?? catalogEntry?.printableWidthMm ?? (is58mm ? 48 : 72);
  const hasAutoCutter = printer?.hasAutoCutter ?? catalogEntry?.hasAutoCutter ?? !is58mm;

  const fiscalCommands = sale && printer ? buildFiscalPrinterCommands(sale, printer.brand) : [];

  const handlePrintBrowser = () => {
    window.print();
  };

  const handleSendWebSerial = async () => {
    if (printer && catalogEntry && sale && !printer.isFiscal) {
      const rawBytes = buildEscPosReceiptBytes(sale, settings, catalogEntry, printer);
      const res = await sendRawBytesViaWebSerial(catalogEntry, rawBytes, {
        baudRate: printer.baudRate || catalogEntry.defaultBaudRate,
        parity: printer.parity || catalogEntry.parity,
      });
      setSerialStatus(res.message);
      return;
    }

    const nav = navigator as Navigator & {
      serial?: { requestPort: () => Promise<{ open: (opts: { baudRate: number }) => Promise<void>; writable: WritableStream<Uint8Array>; close: () => Promise<void> }> };
    };
    if (!nav.serial) {
      setSerialStatus('WebSerial no disponible en este navegador o iframe. Utilice "Imprimir Ticket" (Ctrl+P) o el driver local.');
      return;
    }
    try {
      const port = await nav.serial.requestPort();
      await port.open({ baudRate: printer?.baudRate || 9600 });
      if (!port.writable) {
        await port.close();
        setSerialStatus('El puerto serial no permite escritura.');
        return;
      }
      const writer = port.writable.getWriter();
      const encoder = new TextEncoder();
      const payload = fiscalCommands.join('\r\n') + '\r\n';
      await writer.write(encoder.encode(payload));
      writer.releaseLock();
      await port.close();
      setSerialStatus(`Trama enviada correctamente a ${printer?.brandLabel || 'Impresora'} (${printer?.baudRate || 9600} bps).`);
    } catch (err) {
      setSerialStatus(err instanceof Error ? `Puerto no conectado: ${err.message}` : 'Cancelado por el usuario.');
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
      <div className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 bg-[#1E293B] text-white flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <Printer className="w-4 h-4 text-[#F97316] shrink-0" />
            <h3 className="text-sm font-semibold truncate">
              {sale
                ? sale.documentKind === 'FACTURA_FISCAL'
                  ? `Factura Fiscal ${sale.invoiceNumber}`
                  : sale.documentKind === 'COTIZACION'
                  ? `Presupuesto / Cotización ${sale.invoiceNumber}`
                  : `Nota de Entrega No Fiscal ${sale.invoiceNumber}`
                : zReport
                ? `Reporte Z Fiscal ${zReport.zNumber}`
                : `Reporte X Parcial — ${xReportData?.registerCode}`}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-slate-700 text-slate-300 hover:text-white transition-colors"
            aria-label="Cerrar vista de impresión"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto flex-1 bg-slate-100 flex flex-col items-center gap-4">
          {/* Exact thermal roll calibration note */}
          <div className="w-full px-3 py-2 rounded-lg bg-white border border-slate-200 text-[11px] text-slate-600 flex flex-wrap items-center justify-between gap-2 no-print">
            <span>
              Perfil calibrado:{' '}
              <strong className="text-slate-900">
                {printer?.name || (is58mm ? 'Térmica 58mm' : 'Térmica 80mm')}
              </strong>{' '}
              · {is58mm ? '58mm' : '80mm'} ({printableWidthMm}mm útiles · {colsPerLine} col ·{' '}
              {hasAutoCutter ? 'Corte Auto' : 'Corte Manual'})
            </span>
            <span className="text-[10px] text-slate-500">
              Diálogo PC: Márgenes <strong>Ninguno</strong> · Escala <strong>100%</strong> · Sin encabezados
            </span>
          </div>

          {/* 80mm / 58mm Exact Printable Thermal Ticket */}
          <div
            id="printable-receipt"
            className={`bg-white border border-slate-300 shadow-sm font-mono-num leading-snug text-black break-words ${
              is58mm ? 'receipt-58mm p-3 text-[10px]' : 'receipt-80mm p-4 text-[11px]'
            }`}
            style={{ width: is58mm ? '220px' : '302px' }}
          >
            <div className="text-center border-b border-dashed border-slate-500 pb-2 mb-2">
              <div className="font-bold text-[11px] uppercase">
                {zReport || (sale && sale.isFiscal) ? 'SENIAT' : 'DOCUMENTO NO FISCAL'}
              </div>
              <div className="font-bold text-[11px]">{settings.companyName}</div>
              <div>RIF: {settings.companyRif}</div>
              <div className="text-[9.5px] text-slate-800">{settings.companyAddress}</div>
              <div className="text-[9.5px] text-slate-800">Tel: {settings.companyPhone}</div>
            </div>

            {sale && (
              <>
                <div className="border-b border-dashed border-slate-400 pb-2 mb-2">
                  <div className="flex justify-between font-bold">
                    <span>
                      {sale.documentKind === 'FACTURA_FISCAL'
                        ? 'FACTURA FISCAL'
                        : sale.documentKind === 'COTIZACION'
                        ? 'COTIZACIÓN / PRESUPUESTO'
                        : 'NOTA DE ENTREGA (NO FISCAL)'}
                    </span>
                    <span>{sale.invoiceNumber}</span>
                  </div>
                  {sale.isFiscal && (
                    <div className="flex justify-between">
                      <span>N° Control:</span>
                      <span>{sale.controlNumber}</span>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <span>Fecha:</span>
                    <span>{formatDateTime(sale.date)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Caja / Cajero:</span>
                    <span>{sale.registerName} · {sale.cashierName}</span>
                  </div>
                  {sale.offlineCreated && (
                    <div className="text-[10px] font-bold mt-1">
                      [EMITIDO EN MODO OFFLINE / CONTINGENCIA]
                    </div>
                  )}
                </div>

                <div className="border-b border-dashed border-slate-400 pb-2 mb-2">
                  <div>Cliente: {sale.clientName}</div>
                  <div>RIF/C.I.: {sale.clientRif}</div>
                  <div>Tasa BCV: {sale.exchangeRateUsed.toFixed(2)} Bs/$</div>
                </div>

                <div className="border-b border-dashed border-slate-400 pb-2 mb-2 space-y-1.5">
                  <div className="flex justify-between font-bold text-[10px]">
                    <span>DESCRIPCIÓN / CANT</span>
                    <span>TOTAL</span>
                  </div>
                  {sale.items.map((item, idx) => (
                    <div key={idx}>
                      <div className="truncate font-semibold">
                        {item.name} {item.taxType === 'exempt_0' ? '(E)' : '(G 16%)'}
                      </div>
                      <div className="flex justify-between text-[10px] text-slate-700">
                        <span>
                          {item.quantity} {item.unitCode} x {formatUsd(item.unitPriceUsd)}
                          {item.discountPercent > 0 ? ` (-${item.discountPercent}%)` : ''}
                        </span>
                        <span className="font-semibold text-slate-900">{formatUsd(item.totalUsd)}</span>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="space-y-1 border-b border-dashed border-slate-400 pb-2 mb-2">
                  <div className="flex justify-between">
                    <span>Subtotal:</span>
                    <span>{formatUsd(sale.subtotalUsd)}</span>
                  </div>
                  {sale.discountUsd > 0 && (
                    <div className="flex justify-between">
                      <span>Descuento:</span>
                      <span>-{formatUsd(sale.discountUsd)}</span>
                    </div>
                  )}
                  {sale.exemptBaseUsd > 0 && (
                    <div className="flex justify-between">
                      <span>Exento (E):</span>
                      <span>{formatUsd(sale.exemptBaseUsd)}</span>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <span>Base Imp. G (16%):</span>
                    <span>{formatUsd(sale.taxableBase16Usd)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>IVA (16%):</span>
                    <span>{formatUsd(sale.iva16Usd)}</span>
                  </div>
                  {sale.igtf3Usd > 0 && (
                    <div className="flex justify-between">
                      <span>IGTF Divisas (3%):</span>
                      <span>{formatUsd(sale.igtf3Usd)}</span>
                    </div>
                  )}
                  <div className="flex justify-between font-bold text-xs pt-1 border-t border-slate-300">
                    <span>TOTAL USD:</span>
                    <span>{formatUsd(sale.totalUsd)}</span>
                  </div>
                  <div className="flex justify-between font-bold text-xs">
                    <span>TOTAL BS:</span>
                    <span>{formatBs(sale.totalVes)}</span>
                  </div>
                </div>

                <div className="text-center text-[10px] text-slate-700 space-y-0.5">
                  <div>Pago: {sale.paymentMethod.replace(/_/g, ' ')}</div>
                  <div className="space-y-0.5">
                    {sale.paymentBreakdown.efectivoUsd > 0 && <div>Efectivo USD: {formatUsd(sale.paymentBreakdown.efectivoUsd)}</div>}
                    {sale.paymentBreakdown.efectivoBs > 0 && <div>Efectivo Bs.: {formatBs(sale.paymentBreakdown.efectivoBs)}</div>}
                    {sale.paymentBreakdown.puntoDebitoBs > 0 && <div>Tarjeta / Punto: {formatBs(sale.paymentBreakdown.puntoDebitoBs)}</div>}
                    {(sale.paymentBreakdown.biopagoBs || 0) > 0 && <div>Biopago: {formatBs(sale.paymentBreakdown.biopagoBs || 0)}</div>}
                    {(sale.paymentBreakdown.transferenciaBs || 0) > 0 && <div>Transferencia: {formatBs(sale.paymentBreakdown.transferenciaBs || 0)}</div>}
                    {sale.paymentBreakdown.pagoMovilBs > 0 && <div>Pago Móvil: {formatBs(sale.paymentBreakdown.pagoMovilBs)}</div>}
                    {sale.paymentBreakdown.zelleUsd > 0 && <div>Zelle: {formatUsd(sale.paymentBreakdown.zelleUsd)}</div>}
                    {(sale.paymentBreakdown.casheaUsd || 0) > 0 && <div>Cashea: {formatUsd(sale.paymentBreakdown.casheaUsd || 0)}</div>}
                    {sale.paymentBreakdown.creditoUsd > 0 && <div>Crédito cliente: {formatUsd(sale.paymentBreakdown.creditoUsd)}</div>}
                  </div>
                  {sale.paymentMethod === 'EFECTIVO_BS'
                    ? <div>Recibido: {formatBs(sale.amountReceivedBs || sale.totalVes)} · Vuelto: {formatBs(sale.changeBs || 0)}</div>
                    : sale.paymentMethod === 'EFECTIVO_USD'
                    ? <div>Recibido: {formatUsd(sale.amountReceivedUsd)} · Vuelto: {formatUsd(sale.changeUsd)}</div>
                    : <div>Total aplicado: {formatUsd(sale.totalUsd)} · {formatBs(sale.totalVes)}</div>}
                  <div className="pt-1 font-bold">
                    {sale.isFiscal
                      ? `MÁQUINA FISCAL: ${sale.fiscalPrinterSerial || printer?.serialNumber || 'Z1B8014923'}`
                      : 'DOCUMENTO NO FISCAL — CONTROL INTERNO'}
                  </div>
                  <div>¡Gracias por su compra!</div>
                </div>
              </>
            )}

            {zReport && (
              <div className="space-y-1.5">
                <div className="text-center font-bold text-xs border-b border-dashed border-slate-400 pb-2">
                  RESUMEN Z INTERNO — NO ES CIERRE DE IMPRESORA FISCAL
                </div>
                <div className="flex justify-between"><span>N° Reporte Z:</span><span className="font-bold">{zReport.zNumber}</span></div>
                <div className="flex justify-between"><span>Fecha Emisión:</span><span>{formatDateTime(zReport.issuedAt)}</span></div>
                <div className="flex justify-between"><span>Caja:</span><span>{zReport.registerCode}</span></div>
                <div className="flex justify-between"><span>Serial configurado:</span><span>{zReport.printerSerial}</span></div>
                <div className="border-t border-dashed border-slate-400 pt-1.5 mt-1.5 flex justify-between">
                  <span>Factura Inicial:</span><span>{zReport.firstInvoice}</span>
                </div>
                <div className="flex justify-between"><span>Factura Final:</span><span>{zReport.lastInvoice}</span></div>
                <div className="flex justify-between"><span>Cant. Facturas:</span><span>{zReport.invoicesCount}</span></div>
                <div className="flex justify-between"><span>Documentos anulados:</span><span>{zReport.creditNotesCount}</span></div>
                <div className="border-t border-dashed border-slate-400 pt-1.5 mt-1.5 space-y-1">
                  <div className="flex justify-between"><span>Ventas Exentas:</span><span>{formatBs(zReport.exemptSalesBs)}</span></div>
                  <div className="flex justify-between"><span>Base Imp. 16%:</span><span>{formatBs(zReport.taxableBase16Bs)}</span></div>
                  <div className="flex justify-between"><span>IVA Débito 16%:</span><span>{formatBs(zReport.iva16Bs)}</span></div>
                  <div className="flex justify-between"><span>Base Imp. 8%:</span><span>{formatBs(zReport.taxableBase8Bs || 0)}</span></div>
                  <div className="flex justify-between"><span>IVA Débito 8%:</span><span>{formatBs(zReport.iva8Bs || 0)}</span></div>
                  <div className="flex justify-between"><span>IGTF Percibido 3%:</span><span>{formatBs(zReport.igtf3Bs)}</span></div>
                  <div className="flex justify-between font-bold text-xs border-t border-slate-300 pt-1">
                    <span>TOTAL Z (BS):</span><span>{formatBs(zReport.totalSalesBs)}</span>
                  </div>
                  <div className="flex justify-between font-bold">
                    <span>REF. USD (Tasa {zReport.exchangeRateUsed.toFixed(2)}):</span><span>{formatUsd(zReport.totalSalesUsd)}</span>
                  </div>
                </div>
              </div>
            )}

            {xReportData && (
              <div className="space-y-1.5">
                <div className="text-center font-bold text-xs border-b border-dashed border-slate-400 pb-2">
                  REPORTE X — CORTE PARCIAL DE CAJA
                </div>
                <div className="flex justify-between"><span>Caja:</span><span>{xReportData.registerCode}</span></div>
                <div className="flex justify-between"><span>Cajero:</span><span>{xReportData.cashierName}</span></div>
                <div className="flex justify-between"><span>Apertura:</span><span>{formatDateTime(xReportData.openedAt)}</span></div>
                <div className="flex justify-between"><span>Transacciones:</span><span>{xReportData.salesCount}</span></div>
                <div className="border-t border-dashed border-slate-400 pt-1.5 mt-1.5 space-y-1">
                  <div className="flex justify-between"><span>Ventas Fiscales:</span><span>{formatUsd(xReportData.fiscalUsd)}</span></div>
                  <div className="flex justify-between"><span>Ventas No Fiscales:</span><span>{formatUsd(xReportData.noFiscalUsd)}</span></div>
                  <div className="flex justify-between"><span>Efectivo USD:</span><span>{formatUsd(xReportData.byMethod.efectivoUsd)}</span></div>
                  <div className="flex justify-between"><span>Efectivo Bs:</span><span>{formatBs(xReportData.byMethod.efectivoBs)}</span></div>
                  <div className="flex justify-between"><span>Tarjeta / Punto Bs:</span><span>{formatBs(xReportData.byMethod.puntoDebitoBs)}</span></div>
                  <div className="flex justify-between"><span>Biopago Bs:</span><span>{formatBs(xReportData.byMethod.biopagoBs || 0)}</span></div>
                  <div className="flex justify-between"><span>Transferencia Bs:</span><span>{formatBs(xReportData.byMethod.transferenciaBs || 0)}</span></div>
                  <div className="flex justify-between"><span>Pago Móvil Bs:</span><span>{formatBs(xReportData.byMethod.pagoMovilBs)}</span></div>
                  <div className="flex justify-between"><span>Zelle USD:</span><span>{formatUsd(xReportData.byMethod.zelleUsd)}</span></div>
                  <div className="flex justify-between"><span>Cashea USD equiv.:</span><span>{formatUsd(xReportData.byMethod.casheaUsd || 0)}</span></div>
                  <div className="flex justify-between"><span>Crédito cliente USD:</span><span>{formatUsd(xReportData.byMethod.creditoUsd)}</span></div>
                  {(xReportData.refundsUsd || 0) > 0 && <div className="flex justify-between text-red-700"><span>Devoluciones efectivo USD:</span><span>-{formatUsd(xReportData.refundsUsd || 0)}</span></div>}
                  {(xReportData.refundsBs || 0) > 0 && <div className="flex justify-between text-red-700"><span>Devoluciones efectivo Bs.:</span><span>-{formatBs(xReportData.refundsBs || 0)}</span></div>}
                  <div className="flex justify-between font-bold text-xs border-t border-slate-300 pt-1">
                    <span>TOTAL TURNO USD:</span><span>{formatUsd(xReportData.totalUsd)}</span>
                  </div>
                  <div className="flex justify-between font-bold">
                    <span>EQUIV. BS:</span><span>{formatBs(xReportData.totalUsd * xReportData.exchangeRate)}</span>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Fiscal Printer Protocol Inspector */}
          {sale && printer && showCommands && (
            <div className="w-full bg-[#1E293B] text-slate-200 rounded-lg p-3 font-mono-num text-[11px] border border-slate-700">
              <div className="text-xs font-semibold text-[#F97316] mb-1.5">
                Trama de Comandos — {printer.brandLabel} ({printer.portOrIp})
              </div>
              <pre className="whitespace-pre-wrap break-all leading-relaxed">
                {fiscalCommands.join('\n')}
              </pre>
            </div>
          )}

          {serialStatus && (
            <div className="w-full p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
              {serialStatus}
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-5 py-3 bg-white border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {sale && printer && (
              <>
                <button
                  type="button"
                  onClick={() => setShowCommands((v) => !v)}
                  className="px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Terminal className="w-3.5 h-3.5" />
                  <span>{showCommands ? 'Ocultar Trama Fiscal' : 'Ver Trama Fiscal'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleSendWebSerial}
                  className="px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Usb className="w-3.5 h-3.5" />
                  <span>Enviar a Puerto Serial/USB</span>
                </button>
              </>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 rounded-lg border border-slate-200 whitespace-nowrap"
            >
              Cerrar
            </button>
            <button
              type="button"
              onClick={handlePrintBrowser}
              className="px-4 py-2 text-xs font-semibold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Imprimir Ticket ({printer?.paperWidthMm || 80}mm)</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
