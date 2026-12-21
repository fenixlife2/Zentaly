import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  ExternalLink,
  Info,
  Loader2,
  Network,
  Printer,
  RefreshCw,
  Trash2,
  Usb,
  XCircle,
} from 'lucide-react';
import type { PrinterBrand, PrinterConfig } from '../types.ts';
import { formatDateTime } from '../utils/formatters.ts';
import {
  buildEscPosTestTicketBytes,
  getCatalogEntry,
  isWebSerialSupportedInBrowser,
  PRINTER_CATALOG,
  probePrinterViaWebSerial,
  sendRawBytesViaWebSerial,
  type PrinterCatalogEntry,
} from '../utils/printerCatalog.ts';

interface NetworkProbeResponse {
  ok: boolean;
  connected: boolean;
  hasResponse: boolean;
  responseHex?: string;
  responseAscii?: string;
  detectedSerial?: string;
  errorCode?: string;
  message: string;
  logs: string[];
}

interface PrinterCatalogManagerProps {
  printers: PrinterConfig[];
  onSavePrinter: (printer: PrinterConfig) => Promise<void>;
  onDeletePrinter: (printerId: string) => Promise<void>;
  onProbeNetworkPrinter: (payload: {
    host: string;
    port: number;
    brand: PrinterBrand;
    protocol?: PrinterConfig['protocol'];
    timeoutMs?: number;
  }) => Promise<NetworkProbeResponse>;
  onPrintRawNetwork: (payload: {
    host: string;
    port: number;
    dataBase64: string;
    timeoutMs?: number;
  }) => Promise<{ ok: boolean; message: string }>;
}

interface ActiveTestFeedback {
  ok: boolean;
  statusLabel: string;
  message: string;
  rawHex?: string;
  rawAscii?: string;
  detectedSerial?: string;
  logs: string[];
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

export function PrinterCatalogManager({
  printers,
  onSavePrinter,
  onDeletePrinter,
  onProbeNetworkPrinter,
  onPrintRawNetwork,
}: PrinterCatalogManagerProps) {
  const [filterType, setFilterType] = useState<'ALL' | 'FISCAL' | 'NO_FISCAL'>('ALL');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [selectedBrand, setSelectedBrand] = useState<PrinterBrand>('BIXOLON_SRP812');

  const selectedEntry: PrinterCatalogEntry = getCatalogEntry(selectedBrand);

  const [alias, setAlias] = useState(selectedEntry.shortName);
  const [connMode, setConnMode] = useState<'USB_SERIAL' | 'RED_IP'>('USB_SERIAL');
  const [ipHost, setIpHost] = useState('');
  const [tcpPort, setTcpPort] = useState(String(selectedEntry.defaultTcpPort));
  const [baudRate, setBaudRate] = useState(selectedEntry.defaultBaudRate);
  const [serialNumber, setSerialNumber] = useState('');
  const [autoSerialDetected, setAutoSerialDetected] = useState(false);

  const [testing, setTesting] = useState(false);
  const [printingTestPage, setPrintingTestPage] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testFeedback, setTestFeedback] = useState<ActiveTestFeedback | null>(null);
  const [saveNotice, setSaveNotice] = useState('');
  const [showGuide, setShowGuide] = useState(
    selectedEntry.integrationMode !== 'INTERNAL_DIRECT',
  );

  // Row-level real probe state for already configured printers
  const [rowTestingId, setRowTestingId] = useState<string | null>(null);
  const [rowResult, setRowResult] = useState<{
    printerId: string;
    ok: boolean;
    message: string;
    logs: string[];
    rawHex?: string;
  } | null>(null);

  const webSerialAvailable = isWebSerialSupportedInBrowser();

  const filteredCatalog = PRINTER_CATALOG.filter((entry) => {
    if (filterType === 'FISCAL') return entry.isFiscal;
    if (filterType === 'NO_FISCAL') return !entry.isFiscal;
    return true;
  });

  const handleSelectCatalog = (entry: PrinterCatalogEntry) => {
    setEditingId(null);
    setSelectedBrand(entry.brand);
    setAlias(entry.shortName);
    setTcpPort(String(entry.defaultTcpPort));
    setBaudRate(entry.defaultBaudRate);
    setSerialNumber('');
    setAutoSerialDetected(false);
    setTestFeedback(null);
    setSaveNotice('');
    setShowGuide(entry.integrationMode !== 'INTERNAL_DIRECT');
  };

  const handleEditExisting = (prt: PrinterConfig) => {
    const entry = getCatalogEntry(prt.brand);
    setEditingId(prt.id);
    setSelectedBrand(prt.brand);
    setAlias(prt.name);
    if (prt.connectionType === 'RED_IP') {
      setConnMode('RED_IP');
      const [hostPart, portPart] = prt.portOrIp.split(':');
      setIpHost(hostPart || '');
      setTcpPort(String(prt.tcpPort || portPart || entry.defaultTcpPort));
    } else {
      setConnMode('USB_SERIAL');
      setIpHost('');
      setTcpPort(String(entry.defaultTcpPort));
    }
    setBaudRate(prt.baudRate || entry.defaultBaudRate);
    setSerialNumber(prt.isFiscal && prt.serialNumber !== 'SN-PENDIENTE' ? prt.serialNumber : '');
    setAutoSerialDetected(Boolean(prt.autoSerialDetected));
    setTestFeedback(null);
    setSaveNotice('');
    setShowGuide(entry.integrationMode !== 'INTERNAL_DIRECT' || prt.status !== 'LISTA');
  };

  const handleRunWizardTest = async () => {
    setTesting(true);
    setTestFeedback(null);
    setSaveNotice('');

    try {
      if (connMode === 'USB_SERIAL') {
        const res = await probePrinterViaWebSerial(selectedEntry, {
          baudRate,
          parity: selectedEntry.parity,
        });
        if (res.detectedSerial) {
          setSerialNumber(res.detectedSerial);
          setAutoSerialDetected(true);
        } else if (res.ok && selectedEntry.isFiscal) {
          setAutoSerialDetected(false);
        }
        setTestFeedback({
          ok: res.ok,
          statusLabel: res.status,
          message: res.message,
          rawHex: res.rawHex,
          rawAscii: res.rawAscii,
          detectedSerial: res.detectedSerial,
          logs: res.logs,
        });
        if (!res.ok) setShowGuide(true);
      } else {
        const hostTrimmed = ipHost.trim();
        const portNum = Number(tcpPort) || selectedEntry.defaultTcpPort;
        if (!hostTrimmed) {
          setTestFeedback({
            ok: false,
            statusLabel: 'IP REQUERIDA',
            message: 'Ingrese la dirección IP local de la impresora (ej. 192.168.1.50) antes de probar.',
            logs: ['Validación local: campo IP vacío.'],
          });
          setShowGuide(true);
          return;
        }
        const res = await onProbeNetworkPrinter({
          host: hostTrimmed,
          port: portNum,
          brand: selectedEntry.brand,
          protocol: selectedEntry.protocol,
          timeoutMs: 2800,
        });
        if (res.detectedSerial) {
          setSerialNumber(res.detectedSerial);
          setAutoSerialDetected(true);
        }
        setTestFeedback({
          ok: res.ok,
          statusLabel: res.ok ? 'CONECTADA' : res.errorCode || 'ERROR DE RED',
          message: res.message,
          rawHex: res.responseHex,
          rawAscii: res.responseAscii,
          detectedSerial: res.detectedSerial,
          logs: res.logs || [],
        });
        if (!res.ok) setShowGuide(true);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error inesperado al ejecutar la prueba real.';
      setTestFeedback({
        ok: false,
        statusLabel: 'ERROR',
        message: msg,
        logs: [msg],
      });
      setShowGuide(true);
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveNotice('');
    try {
      const finalSerial = selectedEntry.isFiscal
        ? serialNumber.trim().toUpperCase() || 'SN-PENDIENTE'
        : 'N/A (No Fiscal)';
      const portOrIp =
        connMode === 'RED_IP'
          ? `${ipHost.trim()}:${Number(tcpPort) || selectedEntry.defaultTcpPort}`
          : `USB/COM WebSerial (${baudRate} bps)`;

      const nextStatus: PrinterConfig['status'] =
        testFeedback?.ok ? 'LISTA' : 'DESCONECTADA';

      const payload: PrinterConfig = {
        id: editingId || `prt-${Date.now()}`,
        name: alias.trim() || selectedEntry.shortName,
        brand: selectedEntry.brand,
        brandLabel: selectedEntry.brandLabel,
        isFiscal: selectedEntry.isFiscal,
        serialNumber: finalSerial,
        connectionType: connMode,
        portOrIp,
        baudRate,
        parity: selectedEntry.parity,
        tcpPort: connMode === 'RED_IP' ? Number(tcpPort) || selectedEntry.defaultTcpPort : undefined,
        protocol: selectedEntry.protocol,
        paperWidthMm: selectedEntry.paperWidthMm,
        printableWidthMm: selectedEntry.printableWidthMm,
        columnsPerLine: selectedEntry.columnsPerLine,
        hasAutoCutter: selectedEntry.hasAutoCutter,
        codepage: selectedEntry.codepage,
        feedLinesAfter: selectedEntry.feedLinesAfter,
        status: nextStatus,
        autoSerialDetected: selectedEntry.isFiscal ? autoSerialDetected : false,
        lastTestMessage: testFeedback?.message || 'Pendiente por ejecutar prueba real de conexión.',
        lastTestedAt: testFeedback ? new Date().toISOString() : undefined,
      };

      await onSavePrinter(payload);
      setSaveNotice(
        testFeedback?.ok
          ? `Impresora "${payload.name}" guardada como LISTA tras verificación real.`
          : `Impresora "${payload.name}" guardada como DESCONECTADA. Podrá probarla cuando el equipo esté conectado.`,
      );
      setEditingId(null);
    } finally {
      setSaving(false);
    }
  };

  const handlePrintAlignmentTicket = async () => {
    setPrintingTestPage(true);
    setTestFeedback(null);
    try {
      const testBytes = buildEscPosTestTicketBytes(selectedEntry, alias.trim() || selectedEntry.shortName);
      if (connMode === 'RED_IP') {
        const hostTrimmed = ipHost.trim();
        const portNum = Number(tcpPort) || selectedEntry.defaultTcpPort;
        if (!hostTrimmed) {
          setTestFeedback({
            ok: false,
            statusLabel: 'IP REQUERIDA',
            message: 'Ingrese la dirección IP local de la impresora para enviar el ticket de alineación por LAN.',
            logs: ['Validación local: campo IP vacío.'],
          });
          setShowGuide(true);
          return;
        }
        const res = await onPrintRawNetwork({
          host: hostTrimmed,
          port: portNum,
          dataBase64: bytesToBase64(testBytes),
          timeoutMs: 3000,
        });
        setTestFeedback({
          ok: res.ok,
          statusLabel: res.ok ? 'TICKET ENVIADO' : 'ERROR AL IMPRIMIR',
          message: res.message,
          logs: [`Enviados ${testBytes.length} bytes ESC/POS a ${hostTrimmed}:${portNum}.`],
        });
        if (!res.ok) setShowGuide(true);
      } else {
        const res = await sendRawBytesViaWebSerial(selectedEntry, testBytes, {
          baudRate,
          parity: selectedEntry.parity,
        });
        setTestFeedback({
          ok: res.ok,
          statusLabel: res.ok ? 'TICKET ENVIADO' : 'ERROR SERIAL',
          message: res.message,
          logs: [
            `Trama ESC/POS real: ${testBytes.length} bytes`,
            `Perfil: ${selectedEntry.paperWidthMm}mm / ${selectedEntry.printableWidthMm}mm útiles / ${selectedEntry.columnsPerLine} col / ${selectedEntry.hasAutoCutter ? 'Corte Auto GS V 66' : 'Corte Manual (sin GS V)'}`,
          ],
        });
        if (!res.ok) setShowGuide(true);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error inesperado al imprimir ticket de alineación.';
      setTestFeedback({
        ok: false,
        statusLabel: 'ERROR',
        message: msg,
        logs: [msg],
      });
    } finally {
      setPrintingTestPage(false);
    }
  };

  const handleTestConfiguredPrinter = async (prt: PrinterConfig) => {
    setRowTestingId(prt.id);
    setRowResult(null);
    const entry = getCatalogEntry(prt.brand);

    try {
      let ok = false;
      let message = '';
      let logs: string[] = [];
      let rawHex: string | undefined;
      let detectedSerial: string | undefined;

      if (prt.connectionType === 'RED_IP') {
        const [hostPart, portPart] = prt.portOrIp.split(':');
        const host = hostPart?.trim() || '';
        const port = prt.tcpPort || Number(portPart) || entry.defaultTcpPort;
        if (!host || !host.includes('.')) {
          ok = false;
          message = 'La impresora no tiene una IP LAN válida configurada. Pulse "Editar / Guía" para asignarla.';
          logs = [`Valor actual inválido: ${prt.portOrIp}`];
        } else {
          const res = await onProbeNetworkPrinter({
            host,
            port,
            brand: prt.brand,
            protocol: prt.protocol || entry.protocol,
            timeoutMs: 2800,
          });
          ok = res.ok;
          message = res.message;
          logs = res.logs || [];
          rawHex = res.responseHex;
          detectedSerial = res.detectedSerial;
        }
      } else {
        const res = await probePrinterViaWebSerial(entry, {
          baudRate: prt.baudRate || entry.defaultBaudRate,
          parity: prt.parity || entry.parity,
        });
        ok = res.ok;
        message = res.message;
        logs = res.logs;
        rawHex = res.rawHex;
        detectedSerial = res.detectedSerial;
      }

      setRowResult({ printerId: prt.id, ok, message, logs, rawHex });

      // Persist real probe result & auto-detected serial if hardware answered
      await onSavePrinter({
        ...prt,
        status: ok ? 'LISTA' : 'DESCONECTADA',
        serialNumber: detectedSerial || prt.serialNumber,
        autoSerialDetected: detectedSerial ? true : prt.autoSerialDetected,
        lastTestMessage: message,
        lastTestedAt: new Date().toISOString(),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error al probar conexión real.';
      setRowResult({ printerId: prt.id, ok: false, message: msg, logs: [msg] });
    } finally {
      setRowTestingId(null);
    }
  };

  const renderIntegrationBadge = (entry: PrinterCatalogEntry) => {
    if (entry.integrationMode === 'INTERNAL_DIRECT') {
      return (
        <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700">
          <CheckCircle2 className="w-3 h-3 shrink-0" />
          Interna Directa (Sin SDK)
        </span>
      );
    }
    if (entry.integrationMode === 'HYBRID_DRIVER_MAY_BE_NEEDED') {
      return (
        <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-700">
          <AlertTriangle className="w-3 h-3 shrink-0" />
          Directa / Driver Cable Posible
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 text-[10px] font-bold text-slate-700">
        <Info className="w-3 h-3 shrink-0 text-[#EA580C]" />
        Requiere Driver / Spooler Oficial
      </span>
    );
  };

  return (
    <div className="space-y-6">
      {/* Top Grid: Catalog Selection + Live Connection Wizard */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* LEFT: Built-in Venezuelan Printer Catalog */}
        <div className="xl:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Printer className="w-4 h-4 text-[#EA580C]" />
                <span>Catálogo de Impresoras Fiscales (Venezuela) y Térmicas</span>
              </h2>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Seleccione su modelo: el protocolo, velocidad (baudrate) y paridad ya vienen configurados internamente.
              </p>
            </div>
            <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-lg border border-slate-200 text-[11px]">
              {[
                { id: 'ALL', label: `Todas (${PRINTER_CATALOG.length})` },
                { id: 'FISCAL', label: 'Fiscales SENIAT' },
                { id: 'NO_FISCAL', label: 'Térmicas ESC/POS' },
              ].map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setFilterType(f.id as typeof filterType)}
                  className={`px-2.5 py-1 font-semibold rounded-md transition-colors whitespace-nowrap ${
                    filterType === f.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-2 2xl:grid-cols-3 gap-3">
            {filteredCatalog.map((entry) => {
              const active = entry.brand === selectedBrand && !editingId;
              const isSelectedForEdit = entry.brand === selectedBrand && Boolean(editingId);
              return (
                <button
                  key={entry.brand}
                  type="button"
                  onClick={() => handleSelectCatalog(entry)}
                  className={`text-left p-3 rounded-lg border transition-colors flex flex-col justify-between gap-2 ${
                    active || isSelectedForEdit
                      ? 'border-[#EA580C] bg-orange-50/70 ring-1 ring-[#EA580C]/40'
                      : 'border-slate-200 bg-white hover:bg-slate-50 hover:border-slate-300'
                  }`}
                >
                  <div className="space-y-1.5">
                    {entry.referenceImage && (
                      <div className="w-full h-24 rounded-md overflow-hidden border border-slate-200 bg-slate-100">
                        <img
                          src={entry.referenceImage}
                          alt={entry.brandLabel}
                          className="w-full h-full object-cover"
                        />
                      </div>
                    )}
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-bold text-xs text-slate-900 leading-snug">
                        {entry.shortName}
                      </span>
                      <span
                        className={`text-[9px] font-bold uppercase tracking-wide shrink-0 ${
                          entry.isFiscal ? 'text-[#EA580C]' : 'text-slate-500'
                        }`}
                      >
                        {entry.isFiscal ? 'Fiscal' : 'No Fiscal'}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500">{entry.manufacturer}</div>
                    <div>{renderIntegrationBadge(entry)}</div>
                  </div>
                  <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-2 text-[10px] font-mono-num text-slate-500">
                    <span>
                      {entry.paperWidthMm}mm · {entry.columnsPerLine} col
                    </span>
                    <span>
                      {entry.isFiscal
                        ? entry.autoSerialSupported
                          ? 'Auto-Serial'
                          : 'Serial Manual'
                        : entry.hasAutoCutter
                        ? 'Corte Auto'
                        : 'Corte Manual'}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* RIGHT: Real Connection Wizard & Serial Detection */}
        <form
          onSubmit={handleSave}
          className="xl:col-span-5 bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4 text-xs"
        >
          <div className="border-b border-slate-200 pb-3 flex items-start justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              {selectedEntry.referenceImage && (
                <img
                  src={selectedEntry.referenceImage}
                  alt={selectedEntry.shortName}
                  className="w-14 h-14 rounded-lg object-cover border border-slate-200 shrink-0 bg-slate-100"
                />
              )}
              <div className="min-w-0">
                <div className="text-[10px] font-bold uppercase tracking-wider text-[#EA580C]">
                  {editingId ? 'Editando Impresora Configurada' : 'Asistente de Conexión Real'}
                </div>
                <h3 className="text-sm font-bold text-slate-900 mt-0.5 leading-snug">
                  {selectedEntry.brandLabel}
                </h3>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-600">
                  <span className="inline-flex items-center gap-1 font-mono-num">
                    <Cpu className="w-3.5 h-3.5 text-slate-400" />
                    {selectedEntry.protocolLabel}
                  </span>
                  <span className="font-mono-num">
                    {selectedEntry.paperWidthMm}mm ({selectedEntry.printableWidthMm}mm útil · {selectedEntry.columnsPerLine} col)
                  </span>
                </div>
              </div>
            </div>
            {editingId && (
              <button
                type="button"
                onClick={() => handleSelectCatalog(selectedEntry)}
                className="text-[11px] font-semibold text-slate-500 hover:text-slate-900 underline shrink-0"
              >
                Crear nueva
              </button>
            )}
          </div>

          <div>
            <label className="block font-semibold text-slate-700 mb-1">Alias / Nombre en Caja</label>
            <input
              type="text"
              required
              value={alias}
              onChange={(e) => setAlias(e.target.value)}
              placeholder={`Ej: ${selectedEntry.shortName} Caja 1`}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:outline-none focus:border-[#EA580C]"
            />
          </div>

          {/* Connection Mode Switch */}
          <div>
            <label className="block font-semibold text-slate-700 mb-1.5">Tipo de Conexión Real</label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setConnMode('USB_SERIAL');
                  setTestFeedback(null);
                }}
                className={`p-2.5 rounded-lg border text-left flex items-center gap-2 transition-colors ${
                  connMode === 'USB_SERIAL'
                    ? 'border-[#EA580C] bg-orange-50 text-slate-900 font-bold'
                    : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                }`}
              >
                <Usb className="w-4 h-4 text-[#EA580C] shrink-0" />
                <div>
                  <div className="text-[11px] leading-tight">USB / Serial COM</div>
                  <div className="text-[10px] font-normal text-slate-500">WebSerial Directo</div>
                </div>
              </button>
              <button
                type="button"
                onClick={() => {
                  setConnMode('RED_IP');
                  setTestFeedback(null);
                }}
                className={`p-2.5 rounded-lg border text-left flex items-center gap-2 transition-colors ${
                  connMode === 'RED_IP'
                    ? 'border-[#EA580C] bg-orange-50 text-slate-900 font-bold'
                    : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                }`}
              >
                <Network className="w-4 h-4 text-[#EA580C] shrink-0" />
                <div>
                  <div className="text-[11px] leading-tight">Red IP / LAN</div>
                  <div className="text-[10px] font-normal text-slate-500">Socket TCP real</div>
                </div>
              </button>
            </div>
          </div>

          {connMode === 'USB_SERIAL' ? (
            <div className="space-y-2.5 bg-slate-50 border border-slate-200 rounded-lg p-3">
              <div className="flex items-center justify-between gap-2">
                <label className="font-semibold text-slate-700">Velocidad Serial (auto-configurada)</label>
                <select
                  value={baudRate}
                  onChange={(e) => setBaudRate(Number(e.target.value))}
                  className="px-2 py-1 border border-slate-300 rounded bg-white font-mono-num text-[11px]"
                >
                  {[9600, 19200, 38400, 57600, 115200].map((b) => (
                    <option key={b} value={b}>
                      {b} bps
                    </option>
                  ))}
                </select>
              </div>
              {!webSerialAvailable && (
                <div className="p-2 rounded bg-amber-50 border border-amber-200 text-[11px] text-amber-900 flex items-start gap-2">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-600" />
                  <span>
                    Su navegador actual no expone <code className="font-mono-num">navigator.serial</code>. Para conexión USB/COM directa use Google Chrome o Microsoft Edge en PC (fuera de iframes restringidos), o pruebe por Red IP / LAN.
                  </span>
                </div>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-12 gap-2.5 bg-slate-50 border border-slate-200 rounded-lg p-3">
              <div className="col-span-8">
                <label className="block font-semibold text-slate-700 mb-1">IP / Host de la Impresora</label>
                <input
                  type="text"
                  value={ipHost}
                  onChange={(e) => setIpHost(e.target.value)}
                  placeholder="Ej: 192.168.1.50"
                  className="w-full px-2.5 py-1.5 bg-white font-mono-num border border-slate-300 rounded-md focus:outline-none focus:border-[#EA580C]"
                />
              </div>
              <div className="col-span-4">
                <label className="block font-semibold text-slate-700 mb-1">Puerto TCP</label>
                <input
                  type="number"
                  min={1}
                  max={65535}
                  value={tcpPort}
                  onChange={(e) => setTcpPort(e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-white font-mono-num border border-slate-300 rounded-md focus:outline-none focus:border-[#EA580C]"
                />
              </div>
              <div className="col-span-12 text-[10px] text-slate-500">
                La prueba abre un socket TCP real desde el servidor backend hacia esta IP y envía la trama de consulta del fabricante (no se simulan respuestas).
              </div>
            </div>
          )}

          {/* Real Connection Probe + ESC/POS Alignment Ticket Buttons */}
          <div className="space-y-2">
            <button
              type="button"
              disabled={testing}
              onClick={handleRunWizardTest}
              className="w-full py-2.5 px-3 bg-[#1E293B] hover:bg-slate-800 disabled:opacity-60 text-white font-bold rounded-lg flex items-center justify-center gap-2 transition-colors"
            >
              {testing ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin text-[#EA580C]" />
                  <span>Probando comunicación real y leyendo serial...</span>
                </>
              ) : (
                <>
                  <RefreshCw className="w-4 h-4 text-[#EA580C]" />
                  <span>Iniciar Prueba de Conexión y Detectar Serial</span>
                </>
              )}
            </button>

            {!selectedEntry.isFiscal && (
              <button
                type="button"
                disabled={printingTestPage}
                onClick={handlePrintAlignmentTicket}
                className="w-full py-2 px-3 bg-slate-100 hover:bg-slate-200 border border-slate-300 disabled:opacity-60 text-slate-800 font-semibold rounded-lg flex items-center justify-center gap-2 transition-colors"
              >
                {printingTestPage ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#EA580C]" />
                ) : (
                  <Printer className="w-3.5 h-3.5 text-[#EA580C]" />
                )}
                <span>
                  Imprimir Ticket de Alineación ({selectedEntry.paperWidthMm}mm · {selectedEntry.columnsPerLine} col)
                </span>
              </button>
            )}
          </div>

          {/* Honest Diagnostic Result Box */}
          {testFeedback && (
            <div
              className={`rounded-lg border p-3 space-y-2 ${
                testFeedback.ok
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                  : 'bg-red-50 border-red-200 text-red-950'
              }`}
            >
              <div className="flex items-start gap-2">
                {testFeedback.ok ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                ) : (
                  <XCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                )}
                <div className="min-w-0">
                  <div className="font-bold text-[11px] uppercase tracking-wide">
                    Resultado Real: {testFeedback.statusLabel}
                  </div>
                  <p className="text-[11px] mt-0.5 leading-relaxed">{testFeedback.message}</p>
                </div>
              </div>

              {testFeedback.rawHex && (
                <div className="bg-slate-900 text-emerald-300 font-mono-num text-[10px] p-2 rounded overflow-x-auto">
                  <div>HEX: {testFeedback.rawHex}</div>
                  {testFeedback.rawAscii && (
                    <div className="text-slate-400 mt-0.5">ASCII: {testFeedback.rawAscii}</div>
                  )}
                </div>
              )}

              {testFeedback.logs.length > 0 && (
                <details className="text-[10px]">
                  <summary className="cursor-pointer font-semibold underline opacity-80">
                    Ver traza técnica de la prueba ({testFeedback.logs.length} pasos)
                  </summary>
                  <div className="mt-1.5 bg-slate-900 text-slate-200 font-mono-num p-2 rounded space-y-0.5 max-h-32 overflow-y-auto">
                    {testFeedback.logs.map((line, i) => (
                      <div key={i}>{line}</div>
                    ))}
                  </div>
                </details>
              )}
            </div>
          )}

          {/* Fiscal Serial Field (Auto-detected vs Required Manual Entry) */}
          {selectedEntry.isFiscal ? (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="font-semibold text-slate-700">
                  Serial Máquina Fiscal (SENIAT)
                </label>
                {autoSerialDetected ? (
                  <span className="text-[10px] font-bold text-emerald-700">
                    Detectado automáticamente
                  </span>
                ) : !selectedEntry.autoSerialSupported ? (
                  <span className="text-[10px] font-bold text-amber-700">
                    Ingreso manual obligatorio
                  </span>
                ) : (
                  <span className="text-[10px] text-slate-500">
                    Auto o manual si no responde
                  </span>
                )}
              </div>
              <input
                type="text"
                value={serialNumber}
                onChange={(e) => {
                  setSerialNumber(e.target.value.toUpperCase());
                  setAutoSerialDetected(false);
                }}
                placeholder="Ej: Z1B8014923 (se llena solo si hardware responde)"
                className={`w-full px-3 py-2 font-mono-num font-bold border rounded-lg focus:outline-none focus:border-[#EA580C] ${
                  autoSerialDetected
                    ? 'border-emerald-400 bg-emerald-50/40'
                    : !selectedEntry.autoSerialSupported
                    ? 'border-amber-400 bg-amber-50/30'
                    : 'border-slate-300'
                }`}
              />
              <p className="text-[10px] text-slate-500 leading-relaxed">
                {selectedEntry.autoSerialNote}
              </p>
            </div>
          ) : (
            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-[11px] text-slate-700 space-y-1">
              <div>
                <strong>Perfil Térmico Precalibrado (No Fiscal):</strong>{' '}
                {selectedEntry.paperWidthMm}mm papel · {selectedEntry.printableWidthMm}mm área útil ·{' '}
                {selectedEntry.columnsPerLine} col · {selectedEntry.dpi} DPI · {selectedEntry.codepage} ·{' '}
                {selectedEntry.hasAutoCutter ? 'Corte Automático (GS V 66)' : 'Corte Manual (sin guillotina)'}.
              </div>
              <div className="text-[10px] text-slate-500">
                No requiere serial de máquina fiscal SENIAT. La configuración evita recortes de texto, tildes dañadas o bloqueos por comando de corte inexistente.
              </div>
            </div>
          )}

          {saveNotice && (
            <div className="p-2.5 rounded-lg bg-slate-100 border border-slate-300 text-[11px] text-slate-800 font-medium">
              {saveNotice}
            </div>
          )}

          <button
            type="submit"
            disabled={saving}
            className="w-full py-2.5 bg-[#EA580C] hover:bg-[#C2410C] disabled:opacity-60 text-white font-bold rounded-lg transition-colors"
          >
            {saving
              ? 'Guardando...'
              : editingId
              ? 'Actualizar Configuración de Impresora'
              : 'Guardar Impresora en el Sistema'}
          </button>

          {/* Toggle Guide */}
          <button
            type="button"
            onClick={() => setShowGuide((v) => !v)}
            className="w-full py-2 px-3 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 font-semibold flex items-center justify-between"
          >
            <span>
              Guía de Instalación y Enlaces Oficiales — {selectedEntry.shortName}
            </span>
            {showGuide ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
        </form>
      </div>

      {/* Expandable Step-by-Step Guide & Verified Official URLs */}
      {showGuide && (
        <div className="bg-white border border-slate-300 rounded-xl p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-3">
            <div>
              <div className="text-[10px] font-bold uppercase tracking-wider text-[#EA580C]">
                Asistencia Paso a Paso (Sin inventar controladores)
              </div>
              <h3 className="text-sm font-bold text-slate-900 mt-0.5">
                Cómo dejar lista y conectada su {selectedEntry.brandLabel}
              </h3>
            </div>
            {renderIntegrationBadge(selectedEntry)}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 text-xs">
            <div className="lg:col-span-7 space-y-4">
              <div className="space-y-2.5">
                <div className="font-bold text-slate-800 uppercase text-[11px]">
                  Pasos Recomendados
                </div>
                <ol className="space-y-2">
                  {selectedEntry.driverSteps.map((step, idx) => (
                    <li key={idx} className="flex items-start gap-2.5">
                      <span className="w-5 h-5 rounded-md bg-[#1E293B] text-white font-mono-num text-[10px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                        {idx + 1}
                      </span>
                      <span className="text-slate-700 leading-relaxed">{step}</span>
                    </li>
                  ))}
                </ol>
              </div>

              {selectedEntry.printQualityTips.length > 0 && (
                <div className="p-3 rounded-lg bg-amber-50/70 border border-amber-200 space-y-1.5">
                  <div className="font-bold text-amber-900 text-[11px] uppercase flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                    <span>Calibración Anti-Mala Impresión en Papel</span>
                  </div>
                  <ul className="space-y-1 text-[11px] text-amber-950 list-disc pl-4 leading-relaxed">
                    {selectedEntry.printQualityTips.map((tip, i) => (
                      <li key={i}>{tip}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            <div className="lg:col-span-5 space-y-2.5">
              <div className="font-bold text-slate-800 uppercase text-[11px]">
                Enlaces Oficiales / Soporte del Fabricante
              </div>
              {selectedEntry.officialUrls.length > 0 ? (
                <div className="space-y-2">
                  {selectedEntry.officialUrls.map((link) => (
                    <a
                      key={link.url}
                      href={link.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block p-3 rounded-lg border border-slate-200 hover:border-[#EA580C] hover:bg-orange-50/40 transition-colors"
                    >
                      <div className="flex items-center justify-between gap-2 font-bold text-slate-900">
                        <span>{link.label}</span>
                        <ExternalLink className="w-3.5 h-3.5 text-[#EA580C] shrink-0" />
                      </div>
                      <div className="font-mono-num text-[10px] text-[#EA580C] mt-0.5 break-all">
                        {link.url}
                      </div>
                      <div className="text-[11px] text-slate-600 mt-1 leading-snug">
                        {link.note}
                      </div>
                    </a>
                  ))}
                </div>
              ) : (
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-slate-600 leading-relaxed">
                  Las impresoras térmicas ESC/POS como <strong>{selectedEntry.shortName}</strong> no requieren SDK del fabricante cuando operan por Red LAN/WiFi (puerto TCP 9100) o WebSerial. Para imprimir desde el diálogo de Windows use el driver POS-{selectedEntry.paperWidthMm} estándar o el provisto por su distribuidor.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Configured Printers Table / List */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-900">
            Impresoras Registradas en Esta Sucursal ({printers.length})
          </h3>
          <span className="text-[11px] text-slate-500">
            Cada botón «Probar Conexión» ejecuta una verificación real por WebSerial o socket TCP.
          </span>
        </div>

        <div className="divide-y divide-slate-100">
          {printers.map((prt) => {
            const isTestingThis = rowTestingId === prt.id;
            const latestRowResult = rowResult?.printerId === prt.id ? rowResult : null;
            return (
              <div key={prt.id} className="p-4 space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-slate-900">{prt.name}</span>
                      <span
                        className={`text-[10px] font-bold uppercase ${
                          prt.status === 'LISTA' ? 'text-emerald-700' : 'text-amber-700'
                        }`}
                      >
                        · {prt.status}
                      </span>
                    </div>
                    <div className="text-slate-600 mt-0.5">
                      {prt.brandLabel} · {prt.isFiscal ? 'Homologada Fiscal SENIAT' : 'Térmica No Fiscal ESC/POS'}
                    </div>
                    <div className="font-mono-num text-[11px] text-slate-500 mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5">
                      <span>
                        Serial: <strong className="text-slate-800">{prt.serialNumber}</strong>
                        {prt.isFiscal && prt.autoSerialDetected ? ' (Auto)' : ''}
                      </span>
                      <span>
                        Conexión: {prt.connectionType === 'RED_IP' ? 'Red IP' : 'USB/Serial'} ({prt.portOrIp})
                      </span>
                      <span>{prt.paperWidthMm}mm</span>
                      {prt.lastTestedAt && (
                        <span>Últ. prueba: {formatDateTime(prt.lastTestedAt)}</span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={isTestingThis}
                      onClick={() => handleTestConfiguredPrinter(prt)}
                      className="px-2.5 py-1.5 bg-[#1E293B] hover:bg-slate-800 disabled:opacity-60 text-white font-semibold rounded-md inline-flex items-center gap-1.5"
                    >
                      {isTestingThis ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-[#EA580C]" />
                      ) : (
                        <RefreshCw className="w-3.5 h-3.5 text-[#EA580C]" />
                      )}
                      <span>Probar Conexión</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleEditExisting(prt)}
                      className="px-2.5 py-1.5 border border-slate-300 hover:bg-slate-50 text-slate-700 font-semibold rounded-md"
                    >
                      Editar / Guía
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeletePrinter(prt.id)}
                      className="p-1.5 border border-slate-200 hover:border-red-300 hover:text-red-600 text-slate-400 rounded-md"
                      title="Eliminar impresora"
                      aria-label="Eliminar impresora"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {(latestRowResult || prt.lastTestMessage) && (
                  <div
                    className={`p-2.5 rounded-lg border text-[11px] leading-snug ${
                      latestRowResult
                        ? latestRowResult.ok
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                          : 'bg-red-50 border-red-200 text-red-900'
                        : 'bg-slate-50 border-slate-200 text-slate-600'
                    }`}
                  >
                    <div>{latestRowResult ? latestRowResult.message : prt.lastTestMessage}</div>
                    {latestRowResult?.rawHex && (
                      <div className="font-mono-num text-[10px] mt-1 text-slate-700 break-all">
                        Respuesta HEX: {latestRowResult.rawHex}
                      </div>
                    )}
                    {!latestRowResult?.ok && latestRowResult && (
                      <button
                        type="button"
                        onClick={() => handleEditExisting(prt)}
                        className="mt-1.5 font-bold underline text-[#EA580C]"
                      >
                        Abrir guía paso a paso y enlaces oficiales de descarga
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          {printers.length === 0 && (
            <div className="p-6 text-center text-xs text-slate-500">
              No hay impresoras registradas todavía. Seleccione un modelo del catálogo superior para comenzar.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
