import { useState } from 'react';
import { DollarSign, Plus, Printer, Receipt, Users, X } from 'lucide-react';
import type { BusinessSettings, Client, ExchangeRatesState, Product, PurchaseRecord } from '../types.ts';
import { formatBs, formatDateOnly, formatUsd } from '../utils/formatters.ts';

interface PurchasesClientsModuleProps {
  mode: 'CLIENTS' | 'PURCHASES';
  settings?: BusinessSettings;
  clients: Client[];
  purchases: PurchaseRecord[];
  products: Product[];
  rates: ExchangeRatesState;
  onSaveClient: (client: Partial<Client>) => Promise<Client>;
  onAbonoClient: (clientId: string, amountUsd: number) => Promise<void>;
  onCreatePurchase: (purchase: Omit<PurchaseRecord, 'id' | 'createdBy'>) => Promise<void>;
}

export function PurchasesClientsModule({
  mode,
  settings,
  clients,
  purchases,
  products,
  rates,
  onSaveClient,
  onAbonoClient,
  onCreatePurchase,
}: PurchasesClientsModuleProps) {
  // Client state
  const [showCliForm, setShowCliForm] = useState(false);
  const [cliRif, setCliRif] = useState('');
  const [cliName, setCliName] = useState('');
  const [cliTier, setCliTier] = useState<Client['tier']>('Detal');
  const [cliDiscount, setCliDiscount] = useState('0');
  const [cliPhone, setCliPhone] = useState('');
  const [cliAddress, setCliAddress] = useState('');
  const [cliCreditLimit, setCliCreditLimit] = useState('500');
  const [abonoTarget, setAbonoTarget] = useState<Client | null>(null);
  const [abonoAmount, setAbonoAmount] = useState('');

  // Purchase state
  const [showPurchaseForm, setShowPurchaseForm] = useState(false);
  const [supRif, setSupRif] = useState('');
  const [supName, setSupName] = useState('');
  const [invNum, setInvNum] = useState('');
  const [ctrlNum, setCtrlNum] = useState('');
  const [isFiscalPur, setIsFiscalPur] = useState(true);
  const [purProductId, setPurProductId] = useState(products[0]?.id || '');
  const [purQty, setPurQty] = useState('20');
  const [purCost, setPurCost] = useState('1.00');
  const [withholdPct, setWithholdPct] = useState('75');
  const [retentionPreview, setRetentionPreview] = useState<PurchaseRecord | null>(null);

  const handleSaveCli = async (e: React.FormEvent) => {
    e.preventDefault();
    await onSaveClient({
      rifOrCedula: cliRif.trim().toUpperCase(),
      name: cliName.trim(),
      tier: cliTier,
      discountPercent: Number(cliDiscount || 0),
      phone: cliPhone.trim(),
      address: cliAddress.trim(),
      creditLimitUsd: Number(cliCreditLimit || 0),
    });
    setShowCliForm(false);
    setCliRif('');
    setCliName('');
    setCliPhone('');
    setCliAddress('');
  };

  const handleSaveAbono = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!abonoTarget) return;
    await onAbonoClient(abonoTarget.id, Number(abonoAmount || 0));
    setAbonoTarget(null);
    setAbonoAmount('');
  };

  const handleSavePurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    const prod = products.find((p) => p.id === purProductId);
    if (!prod) return;
    const qty = Number(purQty || 0);
    const cost = Number(purCost || 0);
    const base = Number((qty * cost).toFixed(2));
    const iva = isFiscalPur && prod.taxType !== 'exempt_0' ? Number((base * 0.16).toFixed(2)) : 0;
    const exempt = !isFiscalPur || prod.taxType === 'exempt_0' ? base : 0;
    const base16 = isFiscalPur && prod.taxType !== 'exempt_0' ? base : 0;
    const withheld = Number((iva * (Number(withholdPct || 0) / 100)).toFixed(2));
    const totalUsd = Number((base + iva).toFixed(2));

    await onCreatePurchase({
      date: new Date().toISOString(),
      invoiceNumber: invNum.trim(),
      controlNumber: isFiscalPur ? ctrlNum.trim() : 'NO-FISCAL',
      supplierRif: supRif.trim().toUpperCase(),
      supplierName: supName.trim(),
      isFiscal: isFiscalPur,
      exchangeRateUsed: rates.bcvUsd,
      exemptUsd: exempt,
      taxableBase16Usd: base16,
      iva16Usd: iva,
      ivaWithheldUsd: withheld,
      totalUsd,
      totalVes: Number((totalUsd * rates.bcvUsd).toFixed(2)),
      items: [
        {
          productId: prod.id,
          sku: prod.sku,
          name: prod.name,
          quantity: qty,
          unitCostUsd: cost,
          taxType: prod.taxType,
        },
      ],
    });
    setShowPurchaseForm(false);
    setSupRif('');
    setSupName('');
    setInvNum('');
    setCtrlNum('');
  };

  if (mode === 'CLIENTS') {
    return (
      <div className="w-full p-3 sm:p-4 lg:p-5 2xl:p-6 max-w-[2400px] mx-auto space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
              <Users className="w-5 h-5 text-[#EA580C]" />
              <span>Gestión de Clientes Multi-Moneda y Cuentas por Cobrar</span>
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Control de tarifas, descuentos automáticos, saldos en USD y equivalentes en Bolívares a tasa BCV ({rates.bcvUsd.toFixed(2)} Bs/$).
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowCliForm(true)}
            className="px-4 py-2 bg-[#EA580C] hover:bg-[#C2410C] text-white text-xs font-semibold rounded-lg flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            <span>Nuevo Cliente</span>
          </button>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-500 uppercase">
                  <th className="py-3 px-4">RIF / Cédula</th>
                  <th className="py-3 px-3">Nombre / Razón Social</th>
                  <th className="py-3 px-3">Tarifa / Desc.</th>
                  <th className="py-3 px-3">Contacto / Dirección</th>
                  <th className="py-3 px-3 text-right">Límite Créd. ($)</th>
                  <th className="py-3 px-3 text-right">Saldo USD</th>
                  <th className="py-3 px-3 text-right">Saldo Bs. (BCV)</th>
                  <th className="py-3 px-4 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {clients.map((c) => (
                  <tr key={c.id} className="hover:bg-slate-50">
                    <td className="py-3 px-4 font-mono-num font-bold text-slate-900">{c.rifOrCedula}</td>
                    <td className="py-3 px-3 font-semibold text-slate-900">{c.name}</td>
                    <td className="py-3 px-3">
                      <span className="font-semibold text-slate-800">{c.tier}</span>{' '}
                      <span className="text-slate-500">({c.discountPercent}%)</span>
                    </td>
                    <td className="py-3 px-3 text-slate-600">
                      <div>{c.phone}</div>
                      <div className="text-[11px] text-slate-400 truncate max-w-xs">{c.address}</div>
                    </td>
                    <td className="py-3 px-3 text-right font-mono-num text-slate-700">{formatUsd(c.creditLimitUsd)}</td>
                    <td className={`py-3 px-3 text-right font-mono-num font-bold ${c.balanceUsd > 0 ? 'text-red-700' : 'text-emerald-700'}`}>
                      {formatUsd(c.balanceUsd)}
                    </td>
                    <td className="py-3 px-3 text-right font-mono-num text-slate-700">
                      {formatBs(c.balanceUsd * rates.bcvUsd)}
                    </td>
                    <td className="py-3 px-4 text-right">
                      {c.balanceUsd > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setAbonoTarget(c);
                            setAbonoAmount(c.balanceUsd.toFixed(2));
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#1E293B] text-white rounded text-[11px] font-medium hover:bg-slate-800"
                        >
                          <DollarSign className="w-3 h-3" />
                          <span>Registrar Abono</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {showCliForm && (
          <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
            <form onSubmit={handleSaveCli} className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-lg p-5 space-y-3 text-xs">
              <div className="flex justify-between items-center pb-2 border-b border-slate-200">
                <h3 className="text-sm font-bold text-slate-900">Registrar Nuevo Cliente</h3>
                <button type="button" onClick={() => setShowCliForm(false)}><X className="w-4 h-4 text-slate-400" /></button>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">RIF / Cédula *</label>
                  <input type="text" required value={cliRif} onChange={(e) => setCliRif(e.target.value)} placeholder="V-14.892.301" className="w-full px-3 py-2 font-mono-num border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Teléfono</label>
                  <input type="text" value={cliPhone} onChange={(e) => setCliPhone(e.target.value)} placeholder="0414-..." className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Nombre / Razón Social *</label>
                <input type="text" required value={cliName} onChange={(e) => setCliName(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Tarifa</label>
                  <select value={cliTier} onChange={(e) => setCliTier(e.target.value as Client['tier'])} className="w-full px-2.5 py-2 border border-slate-300 rounded-lg">
                    <option value="Detal">Detal</option>
                    <option value="Contratista">Contratista</option>
                    <option value="Mayorista">Mayorista</option>
                    <option value="VIP">VIP</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Descuento %</label>
                  <input type="number" step="0.5" value={cliDiscount} onChange={(e) => setCliDiscount(e.target.value)} className="w-full px-3 py-2 font-mono-num border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Límite Créd. $</label>
                  <input type="number" step="1" value={cliCreditLimit} onChange={(e) => setCliCreditLimit(e.target.value)} className="w-full px-3 py-2 font-mono-num border border-slate-300 rounded-lg" />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Dirección Fiscal</label>
                <input type="text" value={cliAddress} onChange={(e) => setCliAddress(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowCliForm(false)} className="px-4 py-2 border border-slate-300 rounded-lg">Cancelar</button>
                <button type="submit" className="px-4 py-2 bg-[#EA580C] text-white font-semibold rounded-lg">Guardar Cliente</button>
              </div>
            </form>
          </div>
        )}

        {abonoTarget && (
          <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
            <form onSubmit={handleSaveAbono} className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-sm p-5 space-y-3 text-xs">
              <h3 className="text-sm font-bold text-slate-900">Abono Multi-Moneda — {abonoTarget.name}</h3>
              <p className="text-slate-600">
                Saldo pendiente: <strong className="font-mono-num">{formatUsd(abonoTarget.balanceUsd)}</strong> ({formatBs(abonoTarget.balanceUsd * rates.bcvUsd)})
              </p>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Monto del Abono en USD ($)</label>
                <input type="number" step="0.01" min="0.01" required value={abonoAmount} onChange={(e) => setAbonoAmount(e.target.value)} className="w-full px-3 py-2 font-mono-num border border-slate-300 rounded-lg" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setAbonoTarget(null)} className="px-3 py-1.5 border border-slate-300 rounded-lg">Cancelar</button>
                <button type="submit" className="px-3 py-1.5 bg-[#EA580C] text-white font-semibold rounded-lg">Aplicar Abono</button>
              </div>
            </form>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="w-full p-3 sm:p-4 lg:p-5 2xl:p-6 max-w-[2400px] mx-auto space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <Receipt className="w-5 h-5 text-[#EA580C]" />
            <span>Registro de Compras e Ingreso a Inventario Dual</span>
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Cada compra registrada incrementa el Stock Fiscal o No Fiscal, genera entrada en Kardex y alimenta el Libro de Compras SENIAT.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowPurchaseForm(true)}
          className="px-4 py-2 bg-[#EA580C] hover:bg-[#C2410C] text-white text-xs font-semibold rounded-lg flex items-center gap-1.5"
        >
          <Plus className="w-4 h-4" />
          <span>Registrar Factura de Compra</span>
        </button>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-500 uppercase">
                <th className="py-3 px-4">Fecha</th>
                <th className="py-3 px-3">Proveedor / RIF</th>
                <th className="py-3 px-3">Factura / Control</th>
                <th className="py-3 px-3">Tipo</th>
                <th className="py-3 px-3 text-right">IVA 16% ($)</th>
                <th className="py-3 px-3 text-right">Ret. IVA ($)</th>
                <th className="py-3 px-3 text-right">Total USD</th>
                <th className="py-3 px-3 text-right">Total Bs.</th>
                <th className="py-3 px-4 text-right">Comprobante</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {purchases.map((p) => (
                <tr key={p.id} className="hover:bg-slate-50">
                  <td className="py-3 px-4 font-mono-num text-[11px]">{formatDateOnly(p.date)}</td>
                  <td className="py-3 px-3">
                    <div className="font-semibold text-slate-900">{p.supplierName}</div>
                    <div className="font-mono-num text-[11px] text-slate-500">{p.supplierRif}</div>
                  </td>
                  <td className="py-3 px-3 font-mono-num">
                    <div className="font-bold">{p.invoiceNumber}</div>
                    <div className="text-[11px] text-slate-500">{p.controlNumber}</div>
                  </td>
                  <td className="py-3 px-3 font-semibold">{p.isFiscal ? 'Fiscal' : 'No Fiscal'}</td>
                  <td className="py-3 px-3 text-right font-mono-num">{formatUsd(p.iva16Usd)}</td>
                  <td className="py-3 px-3 text-right font-mono-num text-emerald-700 font-semibold">{formatUsd(p.ivaWithheldUsd)}</td>
                  <td className="py-3 px-3 text-right font-mono-num font-bold text-slate-900">{formatUsd(p.totalUsd)}</td>
                  <td className="py-3 px-3 text-right font-mono-num text-slate-700">{formatBs(p.totalVes)}</td>
                  <td className="py-3 px-4 text-right">
                    {p.isFiscal && p.ivaWithheldUsd > 0 ? (
                      <button
                        type="button"
                        onClick={() => setRetentionPreview(p)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded text-[11px] font-medium hover:bg-slate-100 text-slate-700"
                      >
                        <Printer className="w-3 h-3" />
                        <span>Retención IVA</span>
                      </button>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {showPurchaseForm && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <form onSubmit={handleSavePurchase} className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-lg p-5 space-y-3 text-xs">
            <div className="flex justify-between items-center pb-2 border-b border-slate-200">
              <h3 className="text-sm font-bold text-slate-900">Nueva Compra / Reposición de Stock</h3>
              <button type="button" onClick={() => setShowPurchaseForm(false)}><X className="w-4 h-4 text-slate-400" /></button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">RIF Proveedor *</label>
                <input type="text" required value={supRif} onChange={(e) => setSupRif(e.target.value)} placeholder="J-30112233-4" className="w-full px-3 py-2 font-mono-num border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Tipo de Compra</label>
                <select value={isFiscalPur ? 'FISCAL' : 'NO_FISCAL'} onChange={(e) => setIsFiscalPur(e.target.value === 'FISCAL')} className="w-full px-3 py-2 border border-slate-300 rounded-lg">
                  <option value="FISCAL">Compra Fiscal (Libro + Stock Fiscal)</option>
                  <option value="NO_FISCAL">Compra No Fiscal (Stock No Fiscal)</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Razón Social Proveedor *</label>
              <input type="text" required value={supName} onChange={(e) => setSupName(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">N° Factura *</label>
                <input type="text" required value={invNum} onChange={(e) => setInvNum(e.target.value)} className="w-full px-3 py-2 font-mono-num border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">N° Control SENIAT</label>
                <input type="text" value={ctrlNum} onChange={(e) => setCtrlNum(e.target.value)} placeholder="00-001234" className="w-full px-3 py-2 font-mono-num border border-slate-300 rounded-lg" />
              </div>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Producto a Ingresar *</label>
              <select value={purProductId} onChange={(e) => setPurProductId(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-lg">
                {products.map((p) => (
                  <option key={p.id} value={p.id}>{p.sku} — {p.name}</option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Cantidad</label>
                <input type="number" step="any" min="0.01" required value={purQty} onChange={(e) => setPurQty(e.target.value)} className="w-full px-3 py-2 font-mono-num border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Costo Unit. ($)</label>
                <input type="number" step="0.01" min="0.01" required value={purCost} onChange={(e) => setPurCost(e.target.value)} className="w-full px-3 py-2 font-mono-num border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">% Ret. IVA</label>
                <select value={withholdPct} onChange={(e) => setWithholdPct(e.target.value)} className="w-full px-2 py-2 font-mono-num border border-slate-300 rounded-lg">
                  <option value="0">0%</option>
                  <option value="75">75%</option>
                  <option value="100">100%</option>
                </select>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowPurchaseForm(false)} className="px-4 py-2 border border-slate-300 rounded-lg">Cancelar</button>
              <button type="submit" className="px-4 py-2 bg-[#EA580C] text-white font-semibold rounded-lg">Registrar Compra</button>
            </div>
          </form>
        </div>
      )}
      {retentionPreview && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-xl overflow-hidden text-xs">
            <div className="px-5 py-3.5 bg-[#26323E] text-white flex items-center justify-between">
              <h3 className="text-sm font-bold">Comprobante de Retención de IVA (Providencia SNAT/2015/0049)</h3>
              <button type="button" onClick={() => setRetentionPreview(null)} className="text-slate-300 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <div className="grid grid-cols-2 gap-4 border border-slate-200 rounded-lg p-3 bg-slate-50">
                <div>
                  <div className="text-[11px] text-slate-500 font-semibold">Agente de Retención</div>
                  <div className="font-bold text-slate-900">{settings?.companyName || 'Empresa Comercial'}</div>
                  <div className="font-mono-num text-slate-600">RIF: {settings?.companyRif || 'J-00000000-0'}</div>
                </div>
                <div className="text-right">
                  <div className="text-[11px] text-slate-500 font-semibold">N° Comprobante</div>
                  <div className="font-mono-num font-bold text-slate-900">
                    {retentionPreview.date.slice(0, 7).replace('-', '')}000{retentionPreview.id.slice(-4).toUpperCase()}
                  </div>
                  <div className="text-slate-600">Fecha: {formatDateOnly(retentionPreview.date)}</div>
                </div>
              </div>

              <div className="border border-slate-200 rounded-lg p-3">
                <div className="text-[11px] text-slate-500 font-semibold">Sujeto Retenido (Proveedor)</div>
                <div className="font-bold text-slate-900">{retentionPreview.supplierName}</div>
                <div className="font-mono-num text-slate-600">RIF: {retentionPreview.supplierRif}</div>
              </div>

              <table className="w-full text-left border-collapse border border-slate-200">
                <thead>
                  <tr className="bg-slate-100 text-[11px] font-semibold text-slate-600 uppercase border-b border-slate-200">
                    <th className="py-2 px-3">Factura / Control</th>
                    <th className="py-2 px-3 text-right">Base Imp. (Bs.)</th>
                    <th className="py-2 px-3 text-right">IVA 16% (Bs.)</th>
                    <th className="py-2 px-3 text-right">IVA Retenido (Bs.)</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td className="py-2 px-3 font-mono-num">
                      <div>{retentionPreview.invoiceNumber}</div>
                      <div className="text-[10px] text-slate-500">{retentionPreview.controlNumber}</div>
                    </td>
                    <td className="py-2 px-3 text-right font-mono-num">
                      {formatBs(retentionPreview.taxableBase16Usd * retentionPreview.exchangeRateUsed)}
                    </td>
                    <td className="py-2 px-3 text-right font-mono-num">
                      {formatBs(retentionPreview.iva16Usd * retentionPreview.exchangeRateUsed)}
                    </td>
                    <td className="py-2 px-3 text-right font-mono-num font-bold text-emerald-700">
                      {formatBs(retentionPreview.ivaWithheldUsd * retentionPreview.exchangeRateUsed)}
                    </td>
                  </tr>
                </tbody>
              </table>
              <div className="text-[11px] text-slate-500 flex justify-between font-mono-num">
                <span>Ref. Retenido USD: {formatUsd(retentionPreview.ivaWithheldUsd)}</span>
                <span>Tasa BCV: {retentionPreview.exchangeRateUsed.toFixed(2)} Bs/$</span>
              </div>
            </div>
            <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => window.print()}
                className="px-3.5 py-2 bg-[#1E293B] text-white font-semibold rounded-lg flex items-center gap-1.5"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Imprimir Comprobante</span>
              </button>
              <button
                type="button"
                onClick={() => setRetentionPreview(null)}
                className="px-3.5 py-2 border border-slate-300 bg-white font-semibold rounded-lg text-slate-700"
              >
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
