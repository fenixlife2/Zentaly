import { useEffect, useState } from 'react';
import {
  Building2,
  Coins,
  Database,
  Download,
  Plus,
  RefreshCw,
  Sliders,
  Trash2,
  Users,
} from 'lucide-react';
import { posApi } from '../services/api.ts';
import type {
  BusinessSettings,
  CashRegister,
  DynamicFieldType,
  ExchangeRatesState,
  PrinterBrand,
  PrinterConfig,
  RubroDynamicField,
  RubroTemplate,
  UserAccount,
} from '../types.ts';
import { formatDateTime, roundOfficial } from '../utils/formatters.ts';
import { PrinterCatalogManager } from './PrinterCatalogManager.tsx';

interface SettingsModuleProps {
  userId: string;
  settings: BusinessSettings;
  rubros: RubroTemplate[];
  rates: ExchangeRatesState;
  printers: PrinterConfig[];
  registers: CashRegister[];
  users: UserAccount[];
  initialTab?: 'RUBRO' | 'BCV' | 'PRINTERS' | 'CAJAS_USERS';
  onUpdateRates: (payload: {
    bcvUsd: number;
    bcvEur: number;
    referentialUsd: number;
    activeRateSource: ExchangeRatesState['activeRateSource'];
  }) => Promise<void>;
  onFetchLiveBcv: () => Promise<{
    synced: boolean;
    endpointUsed?: string;
    effectiveDate?: string;
    message?: string;
  }>;
  onUpdateRubroSettings: (payload: {
    activeRubroId?: string;
    rubros?: RubroTemplate[];
    settings?: Partial<BusinessSettings>;
  }) => Promise<void>;
  onSavePrinter: (printer: PrinterConfig) => Promise<void>;
  onDeletePrinter: (printerId: string) => Promise<void>;
  onProbeNetworkPrinter: (payload: {
    host: string;
    port: number;
    brand: PrinterBrand;
    protocol?: PrinterConfig['protocol'];
    timeoutMs?: number;
  }) => Promise<{
    ok: boolean;
    connected: boolean;
    hasResponse: boolean;
    responseHex?: string;
    responseAscii?: string;
    detectedSerial?: string;
    errorCode?: string;
    message: string;
    logs: string[];
  }>;
  onPrintRawNetwork: (payload: {
    host: string;
    port: number;
    dataBase64: string;
    timeoutMs?: number;
  }) => Promise<{ ok: boolean; message: string }>;
  onSaveRegister: (reg: Partial<CashRegister>) => Promise<void>;
  onSaveUser: (u: Partial<UserAccount>) => Promise<void>;
}

export function SettingsModule({
  userId,
  settings,
  rubros,
  rates,
  printers,
  registers,
  users,
  initialTab = 'RUBRO',
  onUpdateRates,
  onFetchLiveBcv,
  onUpdateRubroSettings,
  onSavePrinter,
  onDeletePrinter,
  onProbeNetworkPrinter,
  onPrintRawNetwork,
  onSaveRegister,
  onSaveUser,
}: SettingsModuleProps) {
  const [tab, setTab] = useState<'RUBRO' | 'BCV' | 'PRINTERS' | 'CAJAS_USERS'>(initialTab);
  const [dbInfo, setDbInfo] = useState<{
    engine: string;
    fileName: string;
    filePath: string;
    sizeBytes: number;
    lastModified: string;
    journalMode: string;
    tableCounts: Record<string, number>;
  } | null>(null);
  const [dbError, setDbError] = useState('');
  const [backingUp, setBackingUp] = useState(false);

  useEffect(() => {
    if (tab !== 'CAJAS_USERS') return;
    setDbError('');
    posApi
      .getDatabaseInfo(userId)
      .then((info) => setDbInfo(info))
      .catch((err) => setDbError(err instanceof Error ? err.message : 'No se pudo consultar SQLite.'));
  }, [tab, userId]);

  const handleBackupSqlite = async () => {
    setBackingUp(true);
    setDbError('');
    try {
      await posApi.downloadSqliteBackup(userId);
    } catch (err) {
      setDbError(err instanceof Error ? err.message : 'Error generando respaldo SQLite.');
    } finally {
      setBackingUp(false);
    }
  };

  // BCV Rates form
  const [bcvUsd, setBcvUsd] = useState(rates.bcvUsd.toFixed(2));
  const [bcvEur, setBcvEur] = useState(rates.bcvEur.toFixed(2));
  const [refUsd, setRefUsd] = useState(rates.referentialUsd.toFixed(2));
  const [activeRateSrc, setActiveRateSrc] = useState(rates.activeRateSource);
  const [rateMsg, setRateMsg] = useState('');
  const [rateMsgIsError, setRateMsgIsError] = useState(false);
  const [syncingBcv, setSyncingBcv] = useState(false);

  useEffect(() => {
    setBcvUsd(rates.bcvUsd.toFixed(2));
    setBcvEur(rates.bcvEur.toFixed(2));
    setRefUsd(rates.referentialUsd.toFixed(2));
    setActiveRateSrc(rates.activeRateSource);
  }, [rates.bcvUsd, rates.bcvEur, rates.referentialUsd, rates.activeRateSource]);

  // Company & Rubro form
  const [companyName, setCompanyName] = useState(settings.companyName);
  const [companyRif, setCompanyRif] = useState(settings.companyRif);
  const [companyAddress, setCompanyAddress] = useState(settings.companyAddress);
  const [selectedRubroId, setSelectedRubroId] = useState(settings.activeRubroId);
  const [newFieldLabel, setNewFieldLabel] = useState('');
  const [newFieldType, setNewFieldType] = useState<DynamicFieldType>('text');
  const [newFieldRequired, setNewFieldRequired] = useState(false);
  const [newFieldCategory, setNewFieldCategory] = useState('ALL');
  const [newCategoryName, setNewCategoryName] = useState('');
  const [newRubroName, setNewRubroName] = useState('');

  // Register & User forms
  const [regCode, setRegCode] = useState('');
  const [regName, setRegName] = useState('');
  const [regPrinterId, setRegPrinterId] = useState(printers[0]?.id || '');
  const [usrName, setUsrName] = useState('');
  const [usrUsername, setUsrUsername] = useState('');
  const [usrPin, setUsrPin] = useState('');
  const [usrRole, setUsrRole] = useState<'admin' | 'cashier'>('cashier');
  const [usrRegId, setUsrRegId] = useState(registers[0]?.id || 'caja-03');

  const activeRubro = rubros.find((r) => r.id === selectedRubroId) || rubros[0];

  const handleSaveRates = async (e: React.FormEvent) => {
    e.preventDefault();
    setRateMsgIsError(false);
    await onUpdateRates({
      bcvUsd: roundOfficial(Number(bcvUsd), 2),
      bcvEur: roundOfficial(Number(bcvEur), 2),
      referentialUsd: roundOfficial(Number(refUsd), 2),
      activeRateSource: activeRateSrc,
    });
    setRateMsg('Tasas de cambio actualizadas con redondeo matemático oficial en toda la red de cajas.');
  };

  const handleSyncLiveBcv = async () => {
    setSyncingBcv(true);
    setRateMsg('');
    setRateMsgIsError(false);
    try {
      const res = await onFetchLiveBcv();
      if (res.synced) {
        setRateMsgIsError(false);
        setRateMsg(
          res.message ||
            `Tasa sincronizada con bcv.today${res.effectiveDate ? ` (fecha valor ${res.effectiveDate})` : ''}. Todos los cálculos se efectúan con redondeo matemático oficial.`,
        );
      } else {
        setRateMsgIsError(true);
        setRateMsg(res.message || 'No fue posible sincronizar con bcv.today; se mantiene la tasa local.');
      }
    } finally {
      setSyncingBcv(false);
    }
  };

  const handleSelectRubro = async (rubroId: string) => {
    setSelectedRubroId(rubroId);
    setNewFieldCategory('ALL');
    await onUpdateRubroSettings({ activeRubroId: rubroId });
  };

  const handleAddFieldToRubro = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFieldLabel.trim() || !activeRubro) return;
    const key = newFieldLabel
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '');
    const field: RubroDynamicField = {
      key: key || `campo_${Date.now()}`,
      label: newFieldLabel.trim(),
      type: newFieldType,
      required: newFieldRequired,
      options: newFieldType === 'select' ? ['Opción A', 'Opción B', 'Opción C'] : undefined,
      categories: newFieldCategory === 'ALL' ? undefined : [newFieldCategory],
    };
    const updatedRubros = rubros.map((r) =>
      r.id === activeRubro.id ? { ...r, fields: [...r.fields, field] } : r,
    );
    await onUpdateRubroSettings({ rubros: updatedRubros });
    setNewFieldLabel('');
  };

  const handleRemoveField = async (key: string) => {
    if (!activeRubro) return;
    const updatedRubros = rubros.map((r) =>
      r.id === activeRubro.id ? { ...r, fields: r.fields.filter((f) => f.key !== key) } : r,
    );
    await onUpdateRubroSettings({ rubros: updatedRubros });
  };

  const handleAddCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCategoryName.trim() || !activeRubro) return;
    const updatedRubros = rubros.map((r) =>
      r.id === activeRubro.id ? { ...r, categories: [...r.categories, newCategoryName.trim()] } : r,
    );
    await onUpdateRubroSettings({ rubros: updatedRubros });
    setNewCategoryName('');
  };

  const handleCreateCustomRubro = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRubroName.trim()) return;
    const created: RubroTemplate = {
      id: `rubro-${Date.now()}`,
      name: newRubroName.trim(),
      description: 'Rubro comercial personalizado.',
      categories: ['General'],
      defaultUnitCode: 'UND',
      fields: [{ key: 'marca', label: 'Marca', type: 'text', required: false }],
    };
    const nextRubros = [...rubros, created];
    setSelectedRubroId(created.id);
    await onUpdateRubroSettings({ activeRubroId: created.id, rubros: nextRubros });
    setNewRubroName('');
  };

  const handleSaveCompany = async (e: React.FormEvent) => {
    e.preventDefault();
    await onUpdateRubroSettings({
      settings: { companyName, companyRif, companyAddress },
    });
  };

  const handleAddRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    await onSaveRegister({
      code: regCode.trim().toUpperCase(),
      name: regName.trim(),
      printerId: regPrinterId,
    });
    setRegCode('');
    setRegName('');
  };

  const handleAddUser = async (e: React.FormEvent) => {
    e.preventDefault();
    await onSaveUser({
      name: usrName.trim(),
      username: usrUsername.trim().toLowerCase(),
      pin: usrPin.trim(),
      role: usrRole,
      assignedRegisterId: usrRole === 'cashier' ? usrRegId : undefined,
    });
    setUsrName('');
    setUsrUsername('');
    setUsrPin('');
  };

  return (
    <div className="w-full p-3 sm:p-4 lg:p-5 2xl:p-6 max-w-[2400px] mx-auto space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Configuración del Sistema, Rubro e Impresoras</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Adapte formularios de productos a cualquier negocio, gestione tasas BCV, impresoras fiscales, cajas y usuarios.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1 bg-slate-200/70 p-1 rounded-lg border border-slate-300">
          {[
            { id: 'RUBRO', label: 'Rubro y Formularios Dinámicos' },
            { id: 'BCV', label: 'Tasas BCV / Multi-Moneda' },
            { id: 'PRINTERS', label: 'Impresoras Fiscales y Térmicas' },
            { id: 'CAJAS_USERS', label: 'Cajas y Usuarios (Roles)' },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id as typeof tab)}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                tab === t.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* TAB 1: DYNAMIC RUBRO & COMPANY */}
      {tab === 'RUBRO' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 space-y-6">
            {/* Company Fiscal Identity */}
            <form onSubmit={handleSaveCompany} className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 text-xs">
              <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2 border-b border-slate-200 pb-2.5">
                <Building2 className="w-4 h-4 text-[#EA580C]" />
                <span>Datos Fiscales de la Empresa</span>
              </h2>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Razón Social</label>
                <input type="text" value={companyName} onChange={(e) => setCompanyName(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">RIF SENIAT</label>
                <input type="text" value={companyRif} onChange={(e) => setCompanyRif(e.target.value)} className="w-full px-3 py-2 font-mono-num border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Dirección Fiscal</label>
                <input type="text" value={companyAddress} onChange={(e) => setCompanyAddress(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
              </div>
              <button type="submit" className="px-4 py-2 bg-[#1E293B] text-white font-semibold rounded-lg">
                Actualizar Datos Fiscales
              </button>
            </form>

            {/* Select Business Rubro */}
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 text-xs">
              <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2 border-b border-slate-200 pb-2.5">
                <Sliders className="w-4 h-4 text-[#EA580C]" />
                <span>Rubro / Giro del Negocio Activo</span>
              </h2>
              <div className="space-y-2">
                {rubros.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => handleSelectRubro(r.id)}
                    className={`w-full text-left p-3 rounded-lg border transition-colors ${
                      r.id === selectedRubroId ? 'border-[#EA580C] bg-orange-50' : 'border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <div className="font-bold text-slate-900">{r.name}</div>
                    <div className="text-[11px] text-slate-500 mt-0.5">{r.description}</div>
                  </button>
                ))}
              </div>
              <form onSubmit={handleCreateCustomRubro} className="pt-2 border-t border-slate-200 flex gap-2">
                <input
                  type="text"
                  value={newRubroName}
                  onChange={(e) => setNewRubroName(e.target.value)}
                  placeholder="Crear nuevo rubro (ej: Licorería, Librería...)"
                  className="flex-1 px-3 py-2 border border-slate-300 rounded-lg"
                />
                <button type="submit" className="px-3 py-2 bg-[#EA580C] text-white font-semibold rounded-lg whitespace-nowrap">
                  Crear Rubro
                </button>
              </form>
            </div>
          </div>

          {/* Dynamic Form Fields Editor for Selected Rubro */}
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 space-y-5 text-xs">
            <div className="border-b border-slate-200 pb-3">
              <h2 className="text-sm font-bold text-slate-900">
                Constructor de Formulario Dinámico — {activeRubro?.name}
              </h2>
              <p className="text-slate-500 mt-0.5">
                Los campos configurados aquí aparecen automáticamente al registrar o editar productos en Inventario.
              </p>
            </div>

            <div>
              <h3 className="font-bold text-slate-700 uppercase mb-2">Campos Dinámicos Configurados</h3>
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                {activeRubro?.fields.map((f) => (
                  <div key={f.key} className="p-3 flex items-center justify-between gap-3">
                    <div>
                      <span className="font-semibold text-slate-900">{f.label}</span>
                      <span className="text-slate-500 ml-2 font-mono-num">
                        [{f.type}] {f.required ? '· Obligatorio' : '· Opcional'}
                      </span>
                      <div className="text-[11px] text-slate-500 mt-0.5">Aplica a: {f.categories?.join(', ') || 'Todas las categorías'}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRemoveField(f.key)}
                      className="p-1.5 text-slate-400 hover:text-red-600"
                      aria-label="Eliminar campo"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <form onSubmit={handleAddFieldToRubro} className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-3">
              <h4 className="font-bold text-slate-800">Agregar Nuevo Campo al Formulario de Producto</h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <input
                  type="text"
                  required
                  value={newFieldLabel}
                  onChange={(e) => setNewFieldLabel(e.target.value)}
                  placeholder="Nombre del campo (ej: Garantía, Serial)"
                  className="px-3 py-2 border border-slate-300 rounded-lg bg-white"
                />
                <select
                  value={newFieldType}
                  onChange={(e) => setNewFieldType(e.target.value as DynamicFieldType)}
                  className="px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  <option value="text">Texto Libre</option>
                  <option value="number">Numérico</option>
                  <option value="date">Fecha (Vencimiento)</option>
                  <option value="select">Lista Desplegable</option>
                  <option value="boolean">Casilla Sí/No</option>
                </select>
                <select value={newFieldCategory} onChange={(e) => setNewFieldCategory(e.target.value)} className="px-3 py-2 border border-slate-300 rounded-lg bg-white">
                  <option value="ALL">Todas las categorías</option>
                  {(activeRubro?.categories || []).map((category) => <option key={category} value={category}>{category}</option>)}
                </select>
                <label className="inline-flex items-center gap-2 px-2">
                  <input type="checkbox" checked={newFieldRequired} onChange={(e) => setNewFieldRequired(e.target.checked)} />
                  <span>Campo obligatorio</span>
                </label>
              </div>
              <button type="submit" className="px-4 py-2 bg-[#EA580C] text-white font-semibold rounded-lg inline-flex items-center gap-1.5">
                <Plus className="w-3.5 h-3.5" />
                <span>Agregar Campo Dinámico</span>
              </button>
            </form>

            {/* Categories */}
            <div className="pt-2 border-t border-slate-200 space-y-2.5">
              <h4 className="font-bold text-slate-800">Categorías del Rubro</h4>
              <div className="text-slate-700 leading-relaxed">
                {activeRubro?.categories.join(' · ')}
              </div>
              <form onSubmit={handleAddCategory} className="flex gap-2">
                <input
                  type="text"
                  value={newCategoryName}
                  onChange={(e) => setNewCategoryName(e.target.value)}
                  placeholder="Nueva categoría..."
                  className="px-3 py-1.5 border border-slate-300 rounded-lg"
                />
                <button type="submit" className="px-3 py-1.5 bg-[#1E293B] text-white font-semibold rounded-lg">
                  Añadir Categoría
                </button>
              </form>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: BCV EXCHANGE RATES */}
      {tab === 'BCV' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <form onSubmit={handleSaveRates} className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-4 text-xs">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Coins className="w-4 h-4 text-[#EA580C]" />
                <span>Múltiples Tasas de Cambio (BCV)</span>
              </h2>
              <button
                type="button"
                disabled={syncingBcv}
                onClick={handleSyncLiveBcv}
                className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 font-semibold rounded-lg inline-flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncingBcv ? 'animate-spin' : ''}`} />
                <span>Sincronizar BCV</span>
              </button>
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">Tasa Oficial BCV Dólar (Bs./USD)</label>
              <input type="number" step="0.01" required value={bcvUsd} onChange={(e) => setBcvUsd(e.target.value)} className="w-full px-3 py-2 font-mono-num text-sm font-bold border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Tasa Oficial BCV Euro (Bs./EUR)</label>
              <input type="number" step="0.01" required value={bcvEur} onChange={(e) => setBcvEur(e.target.value)} className="w-full px-3 py-2 font-mono-num text-sm font-bold border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Tasa Referencial / Comercial (Bs./USD)</label>
              <input type="number" step="0.01" required value={refUsd} onChange={(e) => setRefUsd(e.target.value)} className="w-full px-3 py-2 font-mono-num text-sm font-bold border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Tasa Activa en Terminales POS</label>
              <select
                value={activeRateSrc}
                onChange={(e) => setActiveRateSrc(e.target.value as ExchangeRatesState['activeRateSource'])}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg font-semibold"
              >
                <option value="BCV_USD">BCV Oficial USD ({rates.bcvUsd.toFixed(2)} Bs/$)</option>
                <option value="BCV_EUR">BCV Oficial EUR ({rates.bcvEur.toFixed(2)} Bs/€)</option>
                <option value="REFERENCIAL">Tasa Referencial ({rates.referentialUsd.toFixed(2)} Bs/$)</option>
              </select>
            </div>

            <div className="p-2.5 bg-slate-50 border border-slate-200 rounded-lg text-[11px] text-slate-600 space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  Fuente API:{' '}
                  <strong className="font-mono-num text-slate-800">
                    {rates.apiSourceUrl || 'https://bcv.today/api/v1/rate.json'}
                  </strong>
                </span>
                {rates.effectiveDate && (
                  <span className="font-mono-num text-slate-700">
                    Fecha valor BCV: <strong>{rates.effectiveDate}</strong>
                  </span>
                )}
              </div>
              {(rates.rawBcvUsd !== undefined || rates.rawBcvEur !== undefined) && (
                <div className="font-mono-num text-[10px] text-slate-500">
                  Valor oficial 4 dec.:{' '}
                  {rates.rawBcvUsd !== undefined && <span>USD {rates.rawBcvUsd.toFixed(4)}</span>}
                  {rates.rawBcvUsd !== undefined && rates.rawBcvEur !== undefined && ' · '}
                  {rates.rawBcvEur !== undefined && <span>EUR {rates.rawBcvEur.toFixed(4)}</span>}
                </div>
              )}
              <div className="text-[10px] text-slate-500">
                Todos los cálculos se efectúan con redondeo matemático oficial (half-up).
              </div>
            </div>

            {rateMsg && (
              <div
                className={`p-2.5 border rounded-lg ${
                  rateMsgIsError
                    ? 'bg-amber-50 border-amber-200 text-amber-800'
                    : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                }`}
              >
                {rateMsg}
              </div>
            )}

            <button type="submit" className="w-full py-2.5 bg-[#EA580C] hover:bg-[#C2410C] text-white font-semibold rounded-lg">
              Guardar y Aplicar a Todas las Cajas
            </button>
          </form>

          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 font-bold text-sm text-slate-900">
              Historial de Tasas de Cambio BCV
            </div>
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-500 uppercase">
                  <th className="py-2.5 px-4">Fecha Vigencia</th>
                  <th className="py-2.5 px-3 text-right">BCV USD</th>
                  <th className="py-2.5 px-3 text-right">BCV EUR</th>
                  <th className="py-2.5 px-3 text-right">Referencial</th>
                  <th className="py-2.5 px-4">Origen</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rates.history.map((h, i) => (
                  <tr key={i}>
                    <td className="py-2.5 px-4 font-mono-num text-[11px]">{formatDateTime(h.date)}</td>
                    <td className="py-2.5 px-3 text-right font-mono-num font-bold">{h.bcvUsd.toFixed(2)}</td>
                    <td className="py-2.5 px-3 text-right font-mono-num">{h.bcvEur.toFixed(2)}</td>
                    <td className="py-2.5 px-3 text-right font-mono-num">{h.referentialUsd.toFixed(2)}</td>
                    <td className="py-2.5 px-4 text-slate-600">{h.source}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: PRINTERS CATALOG & REAL CONNECTION WIZARD */}
      {tab === 'PRINTERS' && (
        <PrinterCatalogManager
          printers={printers}
          onSavePrinter={onSavePrinter}
          onDeletePrinter={onDeletePrinter}
          onProbeNetworkPrinter={onProbeNetworkPrinter}
          onPrintRawNetwork={onPrintRawNetwork}
        />
      )}

      {/* TAB 4: CAJAS & USERS */}
      {tab === 'CAJAS_USERS' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 text-xs">
          {/* Cajas */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <h2 className="text-sm font-bold text-slate-900 border-b border-slate-200 pb-2.5">
              Cajas Registradoras
            </h2>
            <div className="divide-y divide-slate-100">
              {registers.map((r) => (
                <div key={r.id} className="py-2.5 flex justify-between items-center">
                  <div>
                    <div className="font-bold text-slate-900">{r.code} — {r.name}</div>
                    <div className="text-slate-500">
                      Impresora: {printers.find((p) => p.id === r.printerId)?.name || 'Sin asignar'}
                    </div>
                  </div>
                  <span className="font-semibold text-slate-700">{r.status}</span>
                </div>
              ))}
            </div>
            <form onSubmit={handleAddRegister} className="pt-3 border-t border-slate-200 space-y-2.5">
              <div className="font-bold text-slate-800">Nueva Caja</div>
              <div className="grid grid-cols-2 gap-2">
                <input type="text" required value={regCode} onChange={(e) => setRegCode(e.target.value)} placeholder="CAJA 04" className="px-3 py-2 border border-slate-300 rounded-lg font-mono-num" />
                <input type="text" required value={regName} onChange={(e) => setRegName(e.target.value)} placeholder="Nombre de caja" className="px-3 py-2 border border-slate-300 rounded-lg" />
              </div>
              <select value={regPrinterId} onChange={(e) => setRegPrinterId(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-lg">
                {printers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              <button type="submit" className="px-4 py-2 bg-[#1E293B] text-white font-semibold rounded-lg">Crear Caja</button>
            </form>
          </div>

          {/* Users & Roles */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <h2 className="text-sm font-bold text-slate-900 border-b border-slate-200 pb-2.5 flex items-center gap-2">
              <Users className="w-4 h-4 text-[#EA580C]" />
              <span>Usuarios y Control de Acceso (Admin / Cajero)</span>
            </h2>
            <div className="divide-y divide-slate-100">
              {users.map((u) => (
                <div key={u.id} className="py-2.5 flex justify-between items-center">
                  <div>
                    <div className="font-bold text-slate-900">{u.name}</div>
                    <div className="text-slate-500 font-mono-num">
                      @{u.username} · {u.role === 'admin' ? 'Administrador Total' : `Cajero (${registers.find((r) => r.id === u.assignedRegisterId)?.code || 'Caja'})`}
                    </div>
                  </div>
                  <span className={`font-semibold ${u.role === 'admin' ? 'text-[#EA580C]' : 'text-slate-700'}`}>
                    {u.role === 'admin' ? 'ADMIN' : 'CAJERO'}
                  </span>
                </div>
              ))}
            </div>
            <form onSubmit={handleAddUser} className="pt-3 border-t border-slate-200 space-y-2.5">
              <div className="font-bold text-slate-800">Crear Usuario Multiusuario</div>
              <div className="grid grid-cols-2 gap-2">
                <input type="text" required value={usrName} onChange={(e) => setUsrName(e.target.value)} placeholder="Nombre completo" className="px-3 py-2 border border-slate-300 rounded-lg" />
                <input type="text" required value={usrUsername} onChange={(e) => setUsrUsername(e.target.value)} placeholder="Usuario (login)" className="px-3 py-2 border border-slate-300 rounded-lg" />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <input type="text" required value={usrPin} onChange={(e) => setUsrPin(e.target.value)} placeholder="PIN (4 dígitos)" className="px-3 py-2 font-mono-num border border-slate-300 rounded-lg" />
                <select value={usrRole} onChange={(e) => setUsrRole(e.target.value as 'admin' | 'cashier')} className="px-2 py-2 border border-slate-300 rounded-lg">
                  <option value="cashier">Cajero (Solo POS)</option>
                  <option value="admin">Administrador</option>
                </select>
                {usrRole === 'cashier' && (
                  <select value={usrRegId} onChange={(e) => setUsrRegId(e.target.value)} className="px-2 py-2 border border-slate-300 rounded-lg">
                    {registers.map((r) => <option key={r.id} value={r.id}>{r.code}</option>)}
                  </select>
                )}
              </div>
              <button type="submit" className="px-4 py-2 bg-[#EA580C] text-white font-semibold rounded-lg">Guardar Usuario</button>
            </form>
          </div>

          {/* Local SQLite Database Card */}
          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="space-y-1.5 min-w-0">
              <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
                <Database className="w-4 h-4 text-amber-600 shrink-0" />
                <span>Base de Datos Local SQLite — ZENTALY POS</span>
                <span className="px-2 py-0.5 text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 rounded">
                  {dbInfo ? dbInfo.journalMode : 'SQLITE'}
                </span>
              </div>
              {dbInfo ? (
                <>
                  <div className="text-slate-600 font-mono-num text-[11px] break-all">
                    {dbInfo.engine} · Archivo: <strong>{dbInfo.fileName}</strong> · Tamaño: <strong>{(dbInfo.sizeBytes / 1024).toFixed(1)} KB</strong>
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-500 font-mono-num">
                    <span>Productos: {dbInfo.tableCounts.products}</span>
                    <span>Ventas: {dbInfo.tableCounts.sales}</span>
                    <span>Clientes: {dbInfo.tableCounts.clients}</span>
                    <span>Kardex: {dbInfo.tableCounts.kardex}</span>
                    <span>Impresoras: {dbInfo.tableCounts.printers}</span>
                    <span>Actualizado: {formatDateTime(dbInfo.lastModified)}</span>
                  </div>
                </>
              ) : (
                <div className="text-slate-500 text-[11px]">{dbError || 'Consultando motor SQLite local...'}</div>
              )}
            </div>
            <button
              type="button"
              disabled={backingUp}
              onClick={handleBackupSqlite}
              className="px-4 py-2.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-amber-300 font-bold rounded-lg flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
            >
              <Download className="w-4 h-4" />
              <span>{backingUp ? 'Generando respaldo...' : 'Descargar Respaldo .sqlite'}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
