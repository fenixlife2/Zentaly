import { useMemo, useState } from 'react';
import {
  Calendar,
  DollarSign,
  Download,
  Filter,
  History,
  Plus,
  Printer,
  Receipt,
  Search,
  Users,
  X,
} from 'lucide-react';
import type {
  BusinessSettings,
  Client,
  ExchangeRatesState,
  Product,
  PurchasePaymentMethod,
  PurchasePaymentTerms,
  PurchaseRecord,
} from '../types.ts';
import {
  exportCsvForAccountant,
  formatBs,
  formatDateOnly,
  formatUsd,
  roundOfficial,
} from '../utils/formatters.ts';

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

const PAYMENT_METHOD_OPTIONS: { value: PurchasePaymentMethod; label: string }[] = [
  { value: 'EFECTIVO_USD', label: 'Efectivo USD ($)' },
  { value: 'EFECTIVO_BS', label: 'Efectivo Bolívares (Bs.)' },
  { value: 'TRANSFERENCIA_BS', label: 'Transferencia Bancaria (Bs.)' },
  { value: 'PAGO_MOVIL_BS', label: 'Pago Móvil (Bs.)' },
  { value: 'ZELLE_USD', label: 'Zelle / Divisas Electrónicas ($)' },
  { value: 'PUNTO_DEBITO_BS', label: 'Punto de Venta / Débito (Bs.)' },
  { value: 'DIVISAS_EUR', label: 'Divisas EUR (€)' },
  { value: 'OTRO', label: 'Otro Medio de Pago' },
];

function getPaymentMethodLabel(code?: PurchasePaymentMethod): string {
  if (!code) return 'No especificado';
  return PAYMENT_METHOD_OPTIONS.find((o) => o.value === code)?.label || code;
}

function getTermsLabel(terms?: PurchasePaymentTerms): string {
  if (terms === 'CREDITO') return 'Crédito';
  if (terms === 'MIXTO') return 'Mixto';
  return 'Contado';
}

function parseFreeDecimal(raw: string, fallback = 0): number {
  const cleaned = raw.trim().replace(/\s+/g, '').replace(',', '.');
  if (!cleaned) return fallback;
  const num = Number(cleaned);
  return Number.isFinite(num) && num >= 0 ? num : fallback;
}

function getTodayDateInput(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDaysToDateInput(dateStr: string, days: number): string {
  const base = new Date(`${dateStr}T12:00:00`);
  if (Number.isNaN(base.getTime())) return '';
  base.setDate(base.getDate() + Math.max(0, Math.round(days)));
  const y = base.getFullYear();
  const m = String(base.getMonth() + 1).padStart(2, '0');
  const d = String(base.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getNormalizedPurchase(p: PurchaseRecord) {
  const rate = p.exchangeRateUsed > 0 ? p.exchangeRateUsed : 1;
  const ivaRate: 0 | 8 | 16 | 31 =
    p.ivaRatePercent !== undefined
      ? p.ivaRatePercent
      : p.taxableBase16Usd > 0 || p.iva16Usd > 0
      ? 16
      : 0;
  const taxableBaseUsd = p.taxableBaseUsd ?? (ivaRate > 0 ? p.taxableBase16Usd : 0);
  const ivaAmountUsd = p.ivaAmountUsd ?? p.iva16Usd ?? 0;
  const paymentTerms: PurchasePaymentTerms = p.paymentTerms || 'CONTADO';
  const totalPaidUsd =
    p.totalPaidUsd !== undefined
      ? p.totalPaidUsd
      : paymentTerms === 'CREDITO'
      ? 0
      : p.totalUsd;
  const accountsPayableUsd =
    p.accountsPayableUsd !== undefined
      ? p.accountsPayableUsd
      : Math.max(0, roundOfficial(p.totalUsd - totalPaidUsd, 2));
  const totalPaidVes = p.totalPaidVes !== undefined ? p.totalPaidVes : roundOfficial(totalPaidUsd * rate, 2);
  const accountsPayableVes =
    p.accountsPayableVes !== undefined ? p.accountsPayableVes : roundOfficial(accountsPayableUsd * rate, 2);

  return {
    rate,
    ivaRate,
    taxableBaseUsd,
    ivaAmountUsd,
    paymentTerms,
    totalPaidUsd,
    totalPaidVes,
    accountsPayableUsd,
    accountsPayableVes,
  };
}

type HistoryPeriodPreset = 'ALL' | 'TODAY' | 'LAST_7' | 'LAST_30' | 'THIS_MONTH' | 'SINGLE_DAY' | 'RANGE';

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
  const [historyTarget, setHistoryTarget] = useState<Client | null>(null);

  // Purchase module tabs
  const [purchaseTab, setPurchaseTab] = useState<'REGISTRO' | 'HISTORIAL'>('REGISTRO');

  // Purchase form state
  const [showPurchaseForm, setShowPurchaseForm] = useState(false);
  const [purDate, setPurDate] = useState(() => getTodayDateInput());
  const [purRateText, setPurRateText] = useState(() => rates.bcvUsd.toFixed(2));
  const [supRif, setSupRif] = useState('');
  const [supName, setSupName] = useState('');
  const [invNum, setInvNum] = useState('');
  const [ctrlNum, setCtrlNum] = useState('');
  const [isFiscalPur, setIsFiscalPur] = useState(true);
  const [purProductId, setPurProductId] = useState(products[0]?.id || '');
  const [purQty, setPurQty] = useState('20');
  const [purCost, setPurCost] = useState('1.00');
  const [taxableBaseText, setTaxableBaseText] = useState('20.00');
  const [baseManualOverride, setBaseManualOverride] = useState(false);
  const [ivaRatePercent, setIvaRatePercent] = useState<0 | 8 | 16 | 31>(16);
  const [withholdPct, setWithholdPct] = useState('75');
  const [paymentTerms, setPaymentTerms] = useState<PurchasePaymentTerms>('CONTADO');
  const [paymentMethod, setPaymentMethod] = useState<PurchasePaymentMethod>('TRANSFERENCIA_BS');
  const [creditDaysText, setCreditDaysText] = useState('30');
  const [mixedPaidText, setMixedPaidText] = useState('');
  const [formError, setFormError] = useState('');
  const [savingPurchase, setSavingPurchase] = useState(false);
  const [retentionPreview, setRetentionPreview] = useState<PurchaseRecord | null>(null);

  // History filters state
  const [periodPreset, setPeriodPreset] = useState<HistoryPeriodPreset>('ALL');
  const [filterDay, setFilterDay] = useState(() => getTodayDateInput());
  const [filterFrom, setFilterFrom] = useState(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
  });
  const [filterTo, setFilterTo] = useState(() => getTodayDateInput());
  const [filterSupplier, setFilterSupplier] = useState('ALL');
  const [filterTerms, setFilterTerms] = useState<'ALL' | PurchasePaymentTerms>('ALL');
  const [filterQuery, setFilterQuery] = useState('');

  // Open form with fresh defaults (always using current system BCV rate as default)
  const openNewPurchaseModal = () => {
    const qtyNum = 20;
    const costNum = 1.0;
    setPurDate(getTodayDateInput());
    setPurRateText(rates.bcvUsd.toFixed(2));
    setSupRif('');
    setSupName('');
    setInvNum('');
    setCtrlNum('');
    setIsFiscalPur(true);
    setPurProductId(products[0]?.id || '');
    setPurQty(String(qtyNum));
    setPurCost(costNum.toFixed(2));
    setTaxableBaseText((qtyNum * costNum).toFixed(2));
    setBaseManualOverride(false);
    setIvaRatePercent(16);
    setWithholdPct('75');
    setPaymentTerms('CONTADO');
    setPaymentMethod('TRANSFERENCIA_BS');
    setCreditDaysText('30');
    setMixedPaidText('');
    setFormError('');
    setShowPurchaseForm(true);
  };

  // Live purchase calculations
  const parsedRate = parseFreeDecimal(purRateText, 0);
  const effectiveRate = parsedRate > 0 ? parsedRate : rates.bcvUsd;
  const qtyNum = parseFreeDecimal(purQty, 0);
  const costNum = parseFreeDecimal(purCost, 0);
  const autoBaseUsd = roundOfficial(qtyNum * costNum, 2);
  const taxableBaseUsd = baseManualOverride
    ? roundOfficial(parseFreeDecimal(taxableBaseText, 0), 2)
    : autoBaseUsd;
  const ivaAmountUsd =
    ivaRatePercent > 0 ? roundOfficial(taxableBaseUsd * (ivaRatePercent / 100), 2) : 0;
  const ivaWithheldUsd =
    ivaRatePercent > 0 ? roundOfficial(ivaAmountUsd * (Number(withholdPct || 0) / 100), 2) : 0;
  const totalPurchaseUsd = roundOfficial(taxableBaseUsd + ivaAmountUsd, 2);
  const totalPurchaseVes = roundOfficial(totalPurchaseUsd * effectiveRate, 2);

  const parsedCreditDays = Math.max(0, Math.round(parseFreeDecimal(creditDaysText, 0)));
  const computedDueDate =
    paymentTerms === 'CREDITO' || paymentTerms === 'MIXTO'
      ? addDaysToDateInput(purDate, parsedCreditDays)
      : '';

  const totalPaidUsd =
    paymentTerms === 'CONTADO'
      ? totalPurchaseUsd
      : paymentTerms === 'CREDITO'
      ? 0
      : Math.min(totalPurchaseUsd, roundOfficial(parseFreeDecimal(mixedPaidText, 0), 2));
  const totalPaidVes = roundOfficial(totalPaidUsd * effectiveRate, 2);
  const totalCxpUsd = Math.max(0, roundOfficial(totalPurchaseUsd - totalPaidUsd, 2));
  const totalCxpVes = roundOfficial(totalCxpUsd * effectiveRate, 2);

  // Distinct suppliers for filter dropdown
  const supplierOptions = useMemo(() => {
    const map = new Map<string, { rif: string; name: string }>();
    for (const p of purchases) {
      const rifKey = (p.supplierRif || '').trim().toUpperCase();
      if (!rifKey) continue;
      if (!map.has(rifKey)) {
        map.set(rifKey, { rif: rifKey, name: p.supplierName || rifKey });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name, 'es'));
  }, [purchases]);

  const selectedSupplierAssociation = useMemo(() => {
    const product = products.find((item) => item.id === purProductId);
    const cleanRif = supRif.trim().toUpperCase();
    const cleanName = supName.trim().toLowerCase();
    return (product?.supplierAssociations || []).find((association) => {
      if (!association.active) return false;
      if (association.supplierRif && cleanRif) return association.supplierRif.trim().toUpperCase() === cleanRif;
      return Boolean(cleanName && association.supplierName.trim().toLowerCase() === cleanName);
    });
  }, [products, purProductId, supRif, supName]);

  // Filtered purchases for History tab
  const filteredHistory = useMemo(() => {
    const todayStr = getTodayDateInput();
    const last7Str = addDaysToDateInput(todayStr, -6);
    const last30Str = addDaysToDateInput(todayStr, -29);
    const monthPrefix = todayStr.slice(0, 7);
    const q = filterQuery.trim().toLowerCase();

    return purchases
      .filter((p) => {
        const d = (p.date || '').slice(0, 10);
        if (periodPreset === 'TODAY' && d !== todayStr) return false;
        if (periodPreset === 'LAST_7' && (d < last7Str || d > todayStr)) return false;
        if (periodPreset === 'LAST_30' && (d < last30Str || d > todayStr)) return false;
        if (periodPreset === 'THIS_MONTH' && !d.startsWith(monthPrefix)) return false;
        if (periodPreset === 'SINGLE_DAY' && filterDay && d !== filterDay) return false;
        if (periodPreset === 'RANGE') {
          if (filterFrom && d < filterFrom) return false;
          if (filterTo && d > filterTo) return false;
        }
        if (filterSupplier !== 'ALL' && (p.supplierRif || '').trim().toUpperCase() !== filterSupplier) {
          return false;
        }
        const norm = getNormalizedPurchase(p);
        if (filterTerms !== 'ALL' && norm.paymentTerms !== filterTerms) return false;
        if (q) {
          const hay = `${p.invoiceNumber} ${p.controlNumber} ${p.supplierName} ${p.supplierRif}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  }, [purchases, periodPreset, filterDay, filterFrom, filterTo, filterSupplier, filterTerms, filterQuery]);

  const historyTotals = useMemo(() => {
    return filteredHistory.reduce(
      (acc, p) => {
        const n = getNormalizedPurchase(p);
        acc.totalUsd += p.totalUsd;
        acc.totalVes += p.totalVes;
        acc.paidUsd += n.totalPaidUsd;
        acc.paidVes += n.totalPaidVes;
        acc.cxpUsd += n.accountsPayableUsd;
        acc.cxpVes += n.accountsPayableVes;
        acc.ivaUsd += n.ivaAmountUsd;
        acc.ivaVes += n.ivaAmountUsd * n.rate;
        return acc;
      },
      { totalUsd: 0, totalVes: 0, paidUsd: 0, paidVes: 0, cxpUsd: 0, cxpVes: 0, ivaUsd: 0, ivaVes: 0 },
    );
  }, [filteredHistory]);

  const handleExportHistoryCsv = () => {
    exportCsvForAccountant(
      `Historial_Compras_${getTodayDateInput()}.csv`,
      [
        'Fecha',
        'RIF Proveedor',
        'Proveedor',
        'Factura',
        'Control',
        'Documento',
        'Condición',
        'Días Crédito',
        'Vencimiento',
        'Medio de Pago',
        'Tasa BCV',
        'Base Imponible USD',
        'Alícuota IVA %',
        'IVA USD',
        'Retención IVA USD',
        'Total Pagado USD',
        'Total Pagado Bs',
        'Total CxP USD',
        'Total CxP Bs',
        'Total Compra USD',
        'Total Compra Bs',
      ],
      filteredHistory.map((p) => {
        const n = getNormalizedPurchase(p);
        return [
          formatDateOnly(p.date),
          p.supplierRif,
          p.supplierName,
          p.invoiceNumber,
          p.controlNumber,
          p.isFiscal ? 'Fiscal' : 'No Fiscal',
          getTermsLabel(n.paymentTerms),
          n.paymentTerms === 'CONTADO' ? '0' : String(p.creditDays || 0),
          p.dueDate ? formatDateOnly(p.dueDate) : '—',
          n.paymentTerms === 'CREDITO' ? 'Por pagar' : getPaymentMethodLabel(p.paymentMethod),
          n.rate.toFixed(2),
          n.taxableBaseUsd.toFixed(2),
          String(n.ivaRate),
          n.ivaAmountUsd.toFixed(2),
          p.ivaWithheldUsd.toFixed(2),
          n.totalPaidUsd.toFixed(2),
          n.totalPaidVes.toFixed(2),
          n.accountsPayableUsd.toFixed(2),
          n.accountsPayableVes.toFixed(2),
          p.totalUsd.toFixed(2),
          p.totalVes.toFixed(2),
        ];
      }),
    );
  };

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

  const handleQtyChange = (val: string) => {
    setPurQty(val);
    if (!baseManualOverride) {
      const next = roundOfficial(parseFreeDecimal(val, 0) * parseFreeDecimal(purCost, 0), 2);
      setTaxableBaseText(next.toFixed(2));
    }
  };

  const handleCostChange = (val: string) => {
    setPurCost(val);
    if (!baseManualOverride) {
      const next = roundOfficial(parseFreeDecimal(purQty, 0) * parseFreeDecimal(val, 0), 2);
      setTaxableBaseText(next.toFixed(2));
    }
  };

  const handleSavePurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    const prod = products.find((p) => p.id === purProductId);
    if (!prod) {
      setFormError('Seleccione un producto válido.');
      return;
    }
    if (!purDate) {
      setFormError('Indique la fecha de compra de la factura.');
      return;
    }
    if (parsedRate <= 0) {
      setFormError('Ingrese una tasa BCV válida mayor a cero.');
      return;
    }
    if (taxableBaseUsd <= 0) {
      setFormError('La base imponible debe ser mayor a cero.');
      return;
    }
    if ((paymentTerms === 'CREDITO' || paymentTerms === 'MIXTO') && parsedCreditDays <= 0) {
      setFormError('Indique el número de días del crédito (mayor a 0).');
      return;
    }
    if (paymentTerms === 'MIXTO') {
      const rawPaid = parseFreeDecimal(mixedPaidText, -1);
      if (rawPaid <= 0 || rawPaid >= totalPurchaseUsd) {
        setFormError('En compra Mixta el monto pagado debe ser mayor a 0 y menor al Total de la Compra.');
        return;
      }
    }

    const base16Usd = ivaRatePercent === 16 ? taxableBaseUsd : 0;
    const iva16Usd = ivaRatePercent === 16 ? ivaAmountUsd : 0;
    const exemptUsd = ivaRatePercent === 0 ? taxableBaseUsd : 0;

    setSavingPurchase(true);
    try {
      await onCreatePurchase({
        date: `${purDate}T12:00:00.000Z`,
        invoiceNumber: invNum.trim(),
        controlNumber: isFiscalPur ? ctrlNum.trim() : 'NO-FISCAL',
        supplierRif: supRif.trim().toUpperCase(),
        supplierName: supName.trim(),
        isFiscal: isFiscalPur,
        exchangeRateUsed: effectiveRate,
        exemptUsd,
        taxableBase16Usd: base16Usd,
        iva16Usd,
        taxableBaseUsd,
        ivaRatePercent,
        ivaAmountUsd,
        ivaWithheldUsd,
        paymentTerms,
        paymentMethod: paymentTerms === 'CREDITO' ? undefined : paymentMethod,
        creditDays: paymentTerms === 'CONTADO' ? 0 : parsedCreditDays,
        dueDate: computedDueDate ? `${computedDueDate}T12:00:00.000Z` : undefined,
        totalPaidUsd,
        totalPaidVes,
        accountsPayableUsd: totalCxpUsd,
        accountsPayableVes: totalCxpVes,
        totalUsd: totalPurchaseUsd,
        totalVes: totalPurchaseVes,
        items: [
          {
            productId: prod.id,
            sku: prod.sku,
            name: prod.name,
            quantity: qtyNum,
            unitCostUsd: costNum,
            supplierProductCode: selectedSupplierAssociation?.supplierProductCode,
            supplierAssociationId: selectedSupplierAssociation?.id,
            taxType:
              ivaRatePercent === 0
                ? 'exempt_0'
                : ivaRatePercent === 8
                ? 'reduced_8'
                : 'general_16',
          },
        ],
      });
      setShowPurchaseForm(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'No se pudo registrar la compra.');
    } finally {
      setSavingPurchase(false);
    }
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
                      <div className="flex flex-col items-end gap-1.5">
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
                        <button type="button" onClick={() => setHistoryTarget(c)} className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 text-slate-700 rounded text-[11px] font-medium hover:bg-slate-100">
                          <History className="w-3 h-3" />
                          <span>Historial ({c.paymentHistory?.length || 0})</span>
                        </button>
                      </div>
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

        {historyTarget && (
          <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
            <div className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-2xl max-h-[85vh] overflow-hidden flex flex-col text-xs">
              <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Historial de abonos — {historyTarget.name}</h3>
                  <p className="text-slate-500 mt-0.5">Saldo actual: {formatUsd(historyTarget.balanceUsd)}</p>
                </div>
                <button type="button" onClick={() => setHistoryTarget(null)} className="text-slate-500 hover:text-slate-900"><X className="w-4 h-4" /></button>
              </div>
              <div className="overflow-auto p-4">
                {!historyTarget.paymentHistory?.length ? (
                  <p className="py-8 text-center text-slate-500">No hay abonos registrados en el historial. Los abonos anteriores a esta actualización no se reconstruyen.</p>
                ) : (
                  <table className="w-full text-left border-collapse">
                    <thead><tr className="bg-slate-50 text-slate-500 uppercase"><th className="p-2">Fecha</th><th className="p-2 text-right">Monto USD</th><th className="p-2">Registrado por</th><th className="p-2">Origen / caja</th></tr></thead>
                    <tbody className="divide-y divide-slate-100">
                      {historyTarget.paymentHistory.map((payment) => (
                        <tr key={payment.id}>
                          <td className="p-2 whitespace-nowrap">{new Date(payment.date).toLocaleString()}</td>
                          <td className="p-2 text-right font-mono-num font-semibold">{formatUsd(payment.amountUsd)}</td>
                          <td className="p-2">{payment.userName} <span className="text-slate-400">({payment.role === 'cashier' ? 'Cajero' : 'Administrador'})</span></td>
                          <td className="p-2">{payment.origin === 'CAJA_EFECTIVO' ? `Efectivo · ${payment.registerId || 'Caja'}` : 'Registro administrativo · sin movimiento de caja'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
              <div className="px-4 py-3 border-t border-slate-200 flex justify-end"><button type="button" onClick={() => setHistoryTarget(null)} className="px-3 py-1.5 border border-slate-300 rounded-lg">Cerrar</button></div>
            </div>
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

  const retentionNorm = retentionPreview ? getNormalizedPurchase(retentionPreview) : null;

  return (
    <div className="w-full p-3 sm:p-4 lg:p-5 2xl:p-6 max-w-[2400px] mx-auto space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <Receipt className="w-5 h-5 text-[#EA580C]" />
            <span>Registro de Compras e Ingreso a Inventario Dual</span>
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Control de facturas de compra, IVA (0% / 8% / 16% / 31%), pagos de contado, crédito o mixto, CxP e historial por proveedor.
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={openNewPurchaseModal}
            className="px-4 py-2 bg-[#EA580C] hover:bg-[#C2410C] text-white text-xs font-semibold rounded-lg flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            <span>Registrar Factura de Compra</span>
          </button>
        </div>
      </div>

      {/* Sub-tabs */}
      <div className="flex items-center gap-2 border-b border-slate-200 overflow-x-auto">
        <button
          type="button"
          onClick={() => setPurchaseTab('REGISTRO')}
          className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-colors whitespace-nowrap flex items-center gap-1.5 ${
            purchaseTab === 'REGISTRO'
              ? 'border-[#EA580C] text-[#EA580C]'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <Receipt className="w-3.5 h-3.5" />
          <span>Registro de Compras ({purchases.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setPurchaseTab('HISTORIAL')}
          className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-colors whitespace-nowrap flex items-center gap-1.5 ${
            purchaseTab === 'HISTORIAL'
              ? 'border-[#EA580C] text-[#EA580C]'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <History className="w-3.5 h-3.5" />
          <span>Historial de Compras</span>
        </button>
      </div>

      {/* TAB 1: REGISTRO DE COMPRAS */}
      {purchaseTab === 'REGISTRO' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-500 uppercase">
                  <th className="py-3 px-4">Fecha</th>
                  <th className="py-3 px-3">Proveedor / RIF</th>
                  <th className="py-3 px-3">Factura / Control</th>
                  <th className="py-3 px-3">Condición</th>
                  <th className="py-3 px-3 text-right">Base + IVA</th>
                  <th className="py-3 px-3 text-right">Pagado (USD/Bs)</th>
                  <th className="py-3 px-3 text-right">CxP (USD/Bs)</th>
                  <th className="py-3 px-3 text-right">Total Compra</th>
                  <th className="py-3 px-4 text-right">Comprobante</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {purchases.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-10 text-center text-slate-400">
                      Aún no hay facturas de compra registradas.
                    </td>
                  </tr>
                ) : (
                  purchases.map((p) => {
                    const n = getNormalizedPurchase(p);
                    return (
                      <tr key={p.id} className="hover:bg-slate-50">
                        <td className="py-3 px-4 font-mono-num text-[11px] whitespace-nowrap">
                          <div>{formatDateOnly(p.date)}</div>
                          <div className="text-[10px] text-slate-400">BCV: {n.rate.toFixed(2)}</div>
                        </td>
                        <td className="py-3 px-3">
                          <div className="font-semibold text-slate-900">{p.supplierName}</div>
                          <div className="font-mono-num text-[11px] text-slate-500">{p.supplierRif}</div>
                        </td>
                        <td className="py-3 px-3 font-mono-num">
                          <div className="font-bold text-slate-900">{p.invoiceNumber}</div>
                          <div className="text-[10px] text-slate-500">
                            {p.isFiscal ? `Fiscal · ${p.controlNumber}` : 'No Fiscal'}
                          </div>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <div className="font-semibold text-slate-800">{getTermsLabel(n.paymentTerms)}</div>
                          <div className="text-[10px] text-slate-500">
                            {n.paymentTerms === 'CONTADO'
                              ? getPaymentMethodLabel(p.paymentMethod)
                              : `${p.creditDays || 0} días${p.dueDate ? ` · Vence ${formatDateOnly(p.dueDate)}` : ''}`}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono-num whitespace-nowrap">
                          <div className="text-slate-800">{formatUsd(n.taxableBaseUsd)}</div>
                          <div className="text-[10px] text-emerald-700">
                            IVA {n.ivaRate}%: {formatUsd(n.ivaAmountUsd)}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono-num whitespace-nowrap">
                          <div className="font-semibold text-emerald-700">{formatUsd(n.totalPaidUsd)}</div>
                          <div className="text-[10px] text-slate-500">{formatBs(n.totalPaidVes)}</div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono-num whitespace-nowrap">
                          <div className={`font-semibold ${n.accountsPayableUsd > 0 ? 'text-amber-700' : 'text-slate-400'}`}>
                            {formatUsd(n.accountsPayableUsd)}
                          </div>
                          <div className="text-[10px] text-slate-500">{formatBs(n.accountsPayableVes)}</div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono-num whitespace-nowrap">
                          <div className="font-bold text-slate-900">{formatUsd(p.totalUsd)}</div>
                          <div className="text-[10px] text-slate-500">{formatBs(p.totalVes)}</div>
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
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
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: HISTORIAL DE COMPRAS */}
      {purchaseTab === 'HISTORIAL' && (
        <div className="space-y-4">
          {/* Filter Bar */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-bold text-slate-800 flex items-center gap-1.5">
                <Filter className="w-4 h-4 text-[#EA580C]" />
                <span>Filtros del Historial de Compras</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setPeriodPreset('ALL');
                    setFilterSupplier('ALL');
                    setFilterTerms('ALL');
                    setFilterQuery('');
                  }}
                  className="px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:text-slate-900 border border-slate-300 rounded-md"
                >
                  Limpiar filtros
                </button>
                <button
                  type="button"
                  onClick={handleExportHistoryCsv}
                  className="px-3 py-1.5 bg-[#1E293B] hover:bg-slate-800 text-white text-[11px] font-semibold rounded-md flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Exportar CSV</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1 flex items-center gap-1">
                  <Calendar className="w-3 h-3" />
                  <span>Día / Período</span>
                </label>
                <select
                  value={periodPreset}
                  onChange={(e) => setPeriodPreset(e.target.value as HistoryPeriodPreset)}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  <option value="ALL">Todas las fechas</option>
                  <option value="TODAY">Hoy</option>
                  <option value="LAST_7">Últimos 7 días</option>
                  <option value="LAST_30">Últimos 30 días</option>
                  <option value="THIS_MONTH">Mes actual</option>
                  <option value="SINGLE_DAY">Día específico</option>
                  <option value="RANGE">Rango de fechas (Período)</option>
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">Proveedor</label>
                <select
                  value={filterSupplier}
                  onChange={(e) => setFilterSupplier(e.target.value)}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  <option value="ALL">Todos los Proveedores</option>
                  {supplierOptions.map((s) => (
                    <option key={s.rif} value={s.rif}>
                      {s.name} ({s.rif})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">Condición de Pago</label>
                <select
                  value={filterTerms}
                  onChange={(e) => setFilterTerms(e.target.value as 'ALL' | PurchasePaymentTerms)}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  <option value="ALL">Todas (Contado / Crédito / Mixto)</option>
                  <option value="CONTADO">Contado</option>
                  <option value="CREDITO">Crédito</option>
                  <option value="MIXTO">Mixto</option>
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">Buscar Factura / RIF</label>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={filterQuery}
                    onChange={(e) => setFilterQuery(e.target.value)}
                    placeholder="N° factura, control o RIF..."
                    className="w-full pl-8 pr-2.5 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
            </div>

            {periodPreset === 'SINGLE_DAY' && (
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 pt-1">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">Fecha exacta</label>
                  <input
                    type="date"
                    value={filterDay}
                    onChange={(e) => setFilterDay(e.target.value)}
                    className="w-full px-2.5 py-2 font-mono-num border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
            )}

            {periodPreset === 'RANGE' && (
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 pt-1">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">Desde</label>
                  <input
                    type="date"
                    value={filterFrom}
                    onChange={(e) => setFilterFrom(e.target.value)}
                    className="w-full px-2.5 py-2 font-mono-num border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">Hasta</label>
                  <input
                    type="date"
                    value={filterTo}
                    onChange={(e) => setFilterTo(e.target.value)}
                    className="w-full px-2.5 py-2 font-mono-num border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Filtered KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <div className="bg-white border border-slate-200 rounded-xl p-3.5">
              <div className="text-[11px] font-semibold text-slate-500 uppercase">Total Compra ({filteredHistory.length})</div>
              <div className="text-lg font-bold font-mono-num text-slate-900 mt-1">{formatUsd(historyTotals.totalUsd)}</div>
              <div className="text-[11px] font-mono-num text-slate-500">{formatBs(historyTotals.totalVes)}</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-3.5">
              <div className="text-[11px] font-semibold text-emerald-700 uppercase">Total Pagado</div>
              <div className="text-lg font-bold font-mono-num text-emerald-700 mt-1">{formatUsd(historyTotals.paidUsd)}</div>
              <div className="text-[11px] font-mono-num text-slate-500">{formatBs(historyTotals.paidVes)}</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-3.5">
              <div className="text-[11px] font-semibold text-amber-700 uppercase">Total CxP (Por Pagar)</div>
              <div className="text-lg font-bold font-mono-num text-amber-700 mt-1">{formatUsd(historyTotals.cxpUsd)}</div>
              <div className="text-[11px] font-mono-num text-slate-500">{formatBs(historyTotals.cxpVes)}</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-3.5">
              <div className="text-[11px] font-semibold text-slate-500 uppercase">Total IVA Compras</div>
              <div className="text-lg font-bold font-mono-num text-slate-900 mt-1">{formatUsd(historyTotals.ivaUsd)}</div>
              <div className="text-[11px] font-mono-num text-slate-500">{formatBs(historyTotals.ivaVes)}</div>
            </div>
          </div>

          {/* Filtered Table */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-500 uppercase">
                    <th className="py-3 px-3">Fecha</th>
                    <th className="py-3 px-3">Proveedor / RIF</th>
                    <th className="py-3 px-3">Factura / Control</th>
                    <th className="py-3 px-3">Tipo</th>
                    <th className="py-3 px-3">Condición / Pago</th>
                    <th className="py-3 px-3 text-right">Tasa BCV</th>
                    <th className="py-3 px-3 text-right">Base Imp. / IVA</th>
                    <th className="py-3 px-3 text-right">Pagado (USD/Bs)</th>
                    <th className="py-3 px-3 text-right">CxP (USD/Bs)</th>
                    <th className="py-3 px-3 text-right">Total Compra</th>
                    <th className="py-3 px-3 text-right">Ret. IVA</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredHistory.length === 0 ? (
                    <tr>
                      <td colSpan={11} className="py-10 text-center text-slate-400">
                        No se encontraron compras con los filtros seleccionados.
                      </td>
                    </tr>
                  ) : (
                    filteredHistory.map((p) => {
                      const n = getNormalizedPurchase(p);
                      return (
                        <tr key={p.id} className="hover:bg-slate-50">
                          <td className="py-2.5 px-3 font-mono-num text-[11px] whitespace-nowrap">
                            {formatDateOnly(p.date)}
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="font-semibold text-slate-900">{p.supplierName}</div>
                            <div className="font-mono-num text-[10px] text-slate-500">{p.supplierRif}</div>
                          </td>
                          <td className="py-2.5 px-3 font-mono-num whitespace-nowrap">
                            <div className="font-bold text-slate-900">{p.invoiceNumber}</div>
                            <div className="text-[10px] text-slate-500">{p.controlNumber}</div>
                          </td>
                          <td className="py-2.5 px-3 font-semibold whitespace-nowrap">
                            {p.isFiscal ? 'Fiscal' : 'No Fiscal'}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <div className="font-semibold text-slate-800">{getTermsLabel(n.paymentTerms)}</div>
                            <div className="text-[10px] text-slate-500">
                              {n.paymentTerms === 'CONTADO'
                                ? getPaymentMethodLabel(p.paymentMethod)
                                : n.paymentTerms === 'CREDITO'
                                ? `${p.creditDays || 0} días${p.dueDate ? ` · Vence ${formatDateOnly(p.dueDate)}` : ''}`
                                : `${getPaymentMethodLabel(p.paymentMethod)} · ${p.creditDays || 0}d`}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono-num whitespace-nowrap">
                            {n.rate.toFixed(2)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono-num whitespace-nowrap">
                            <div>{formatUsd(n.taxableBaseUsd)}</div>
                            <div className="text-[10px] text-slate-500">
                              IVA {n.ivaRate}% ({formatUsd(n.ivaAmountUsd)})
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono-num whitespace-nowrap">
                            <div className="font-semibold text-emerald-700">{formatUsd(n.totalPaidUsd)}</div>
                            <div className="text-[10px] text-slate-500">{formatBs(n.totalPaidVes)}</div>
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono-num whitespace-nowrap">
                            <div className={`font-semibold ${n.accountsPayableUsd > 0 ? 'text-amber-700' : 'text-slate-400'}`}>
                              {formatUsd(n.accountsPayableUsd)}
                            </div>
                            <div className="text-[10px] text-slate-500">{formatBs(n.accountsPayableVes)}</div>
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono-num whitespace-nowrap">
                            <div className="font-bold text-slate-900">{formatUsd(p.totalUsd)}</div>
                            <div className="text-[10px] text-slate-500">{formatBs(p.totalVes)}</div>
                          </td>
                          <td className="py-2.5 px-3 text-right whitespace-nowrap">
                            {p.isFiscal && p.ivaWithheldUsd > 0 ? (
                              <button
                                type="button"
                                onClick={() => setRetentionPreview(p)}
                                className="inline-flex items-center gap-1 px-2 py-1 border border-slate-300 rounded text-[10px] font-medium hover:bg-slate-100 text-slate-700"
                              >
                                <Printer className="w-3 h-3" />
                                <span>{formatUsd(p.ivaWithheldUsd)}</span>
                              </button>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: NUEVA COMPRA / REPOSICIÓN DE STOCK */}
      {showPurchaseForm && (
        <div className="fixed inset-0 z-50 bg-slate-900/65 flex items-center justify-center p-2 sm:p-4">
          <form
            onSubmit={handleSavePurchase}
            className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-2xl max-h-[92dvh] flex flex-col overflow-hidden text-xs"
          >
            {/* Modal Header */}
            <div className="px-4 sm:px-5 py-3 bg-[#1E293B] text-white flex items-center justify-between shrink-0">
              <div>
                <h3 className="text-sm font-bold">Nueva Compra / Reposición de Stock</h3>
                <p className="text-[11px] text-slate-300">Dualidad USD / Bs. · Contado, Crédito o Mixto · IVA 0% / 8% / 16% / 31%</p>
              </div>
              <button type="button" onClick={() => setShowPurchaseForm(false)} className="text-slate-300 hover:text-white p-1">
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Scrollable Form Body */}
            <div className="p-4 sm:p-5 space-y-4 overflow-y-auto flex-1">
              {/* Row 1: Fecha de factura + Tasa BCV editable */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Fecha de Compra (Factura) *</label>
                  <input
                    type="date"
                    required
                    value={purDate}
                    onChange={(e) => setPurDate(e.target.value)}
                    className="w-full px-3 py-2 font-mono-num border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Tasa BCV Aplicada (Bs/$) *</label>
                  <input
                    type="text"
                    inputMode="decimal"
                    required
                    value={purRateText}
                    onChange={(e) => setPurRateText(e.target.value)}
                    placeholder={rates.bcvUsd.toFixed(2)}
                    className="w-full px-3 py-2 font-mono-num border border-slate-300 rounded-lg"
                  />
                  <div className="text-[10px] text-slate-400 mt-0.5">
                    Actual sistema: {rates.bcvUsd.toFixed(2)} Bs/$ (editable)
                  </div>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Documento / Inventario</label>
                  <select
                    value={isFiscalPur ? 'FISCAL' : 'NO_FISCAL'}
                    onChange={(e) => setIsFiscalPur(e.target.value === 'FISCAL')}
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="FISCAL">Compra Fiscal (Libro + Stock F.)</option>
                    <option value="NO_FISCAL">Compra No Fiscal (Stock NF)</option>
                  </select>
                </div>
              </div>

              {/* Row 2: Proveedor */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">RIF Proveedor *</label>
                  <input
                    type="text"
                    required
                    value={supRif}
                    onChange={(e) => setSupRif(e.target.value)}
                    placeholder="J-30112233-4"
                    className="w-full px-3 py-2 font-mono-num border border-slate-300 rounded-lg"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-700 mb-1">Razón Social Proveedor *</label>
                  <input
                    type="text"
                    required
                    value={supName}
                    onChange={(e) => setSupName(e.target.value)}
                    placeholder="Nombre o razón social del proveedor"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              {/* Row 3: Factura + Control */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">N° Factura *</label>
                  <input
                    type="text"
                    required
                    value={invNum}
                    onChange={(e) => setInvNum(e.target.value)}
                    placeholder="00012345"
                    className="w-full px-3 py-2 font-mono-num border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">N° Control SENIAT</label>
                  <input
                    type="text"
                    value={ctrlNum}
                    onChange={(e) => setCtrlNum(e.target.value)}
                    placeholder="00-001234"
                    className="w-full px-3 py-2 font-mono-num border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              {/* Row 4: Producto, Cantidad, Costo */}
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Producto a Ingresar *</label>
                  <select
                    value={purProductId}
                    onChange={(e) => setPurProductId(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.sku} — {p.name}
                      </option>
                    ))}
                  </select>
                </div>
                {selectedSupplierAssociation ? (
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
                    <strong>Referencia del proveedor:</strong> {selectedSupplierAssociation.supplierProductCode}
                    {selectedSupplierAssociation.supplierBarcode ? ' · Código de barras: ' + selectedSupplierAssociation.supplierBarcode : ''}
                    {selectedSupplierAssociation.catalogReference ? ' · Catálogo: ' + selectedSupplierAssociation.catalogReference : ''}
                    {typeof selectedSupplierAssociation.lastPurchaseCostUsd === 'number' ? ' · Último costo USD: ' + formatUsd(selectedSupplierAssociation.lastPurchaseCostUsd) : ''}
                  </div>
                ) : supName.trim() || supRif.trim() ? (
                  <p className="text-xs text-amber-700">Este producto no tiene una asociación activa para el proveedor indicado. Puede registrarla en Inventario → Editar producto → Proveedores Asociados al producto.</p>
                ) : null}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Cantidad</label>
                    <input
                      type="text"
                      inputMode="decimal"
                      required
                      value={purQty}
                      onChange={(e) => handleQtyChange(e.target.value)}
                      className="w-full px-3 py-2 font-mono-num border border-slate-300 rounded-lg bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Costo Unit. ($)</label>
                    <input
                      type="text"
                      inputMode="decimal"
                      required
                      value={purCost}
                      onChange={(e) => handleCostChange(e.target.value)}
                      className="w-full px-3 py-2 font-mono-num border border-slate-300 rounded-lg bg-white"
                    />
                  </div>
                </div>
              </div>

              {/* Row 5: Condición de Compra (Contado / Crédito / Mixto) */}
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Tipo / Condición de Compra *</label>
                    <select
                      value={paymentTerms}
                      onChange={(e) => {
                        const next = e.target.value as PurchasePaymentTerms;
                        setPaymentTerms(next);
                        if (next === 'MIXTO' && !mixedPaidText && totalPurchaseUsd > 0) {
                          setMixedPaidText((totalPurchaseUsd / 2).toFixed(2));
                        }
                      }}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white font-semibold"
                    >
                      <option value="CONTADO">Contado (Pagada totalmente)</option>
                      <option value="CREDITO">Crédito (Cuenta por Pagar CxP)</option>
                      <option value="MIXTO">Mixto (Parte pagada y resto a crédito)</option>
                    </select>
                  </div>

                  {paymentTerms === 'CONTADO' && (
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Medio de Pago *</label>
                      <select
                        value={paymentMethod}
                        onChange={(e) => setPaymentMethod(e.target.value as PurchasePaymentMethod)}
                        className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                      >
                        {PAYMENT_METHOD_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {paymentTerms === 'CREDITO' && (
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Número de Días de Crédito *</label>
                      <input
                        type="number"
                        min="1"
                        step="1"
                        required
                        value={creditDaysText}
                        onChange={(e) => setCreditDaysText(e.target.value)}
                        placeholder="Ej: 15, 30, 45"
                        className="w-full px-3 py-2 font-mono-num border border-slate-300 rounded-lg bg-white"
                      />
                      {computedDueDate && (
                        <div className="text-[10px] text-amber-700 mt-0.5 font-medium">
                          Vencimiento estimado: {formatDateOnly(`${computedDueDate}T12:00:00Z`)}
                        </div>
                      )}
                    </div>
                  )}

                  {paymentTerms === 'MIXTO' && (
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Número de Días de Crédito *</label>
                      <input
                        type="number"
                        min="1"
                        step="1"
                        required
                        value={creditDaysText}
                        onChange={(e) => setCreditDaysText(e.target.value)}
                        placeholder="Ej: 15, 30"
                        className="w-full px-3 py-2 font-mono-num border border-slate-300 rounded-lg bg-white"
                      />
                      {computedDueDate && (
                        <div className="text-[10px] text-amber-700 mt-0.5 font-medium">
                          Vencimiento saldo CxP: {formatDateOnly(`${computedDueDate}T12:00:00Z`)}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {paymentTerms === 'MIXTO' && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 border-t border-slate-200">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Medio de Pago (Abono Inicial) *</label>
                      <select
                        value={paymentMethod}
                        onChange={(e) => setPaymentMethod(e.target.value as PurchasePaymentMethod)}
                        className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                      >
                        {PAYMENT_METHOD_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Monto Pagado Hoy (USD $) *</label>
                      <input
                        type="text"
                        inputMode="decimal"
                        required
                        value={mixedPaidText}
                        onChange={(e) => setMixedPaidText(e.target.value)}
                        placeholder="0.00"
                        className="w-full px-3 py-2 font-mono-num border border-slate-300 rounded-lg bg-white"
                      />
                      <div className="text-[10px] text-slate-500 mt-0.5 font-mono-num">
                        Equiv.: {formatBs(totalPaidVes)} · Resto a CxP: {formatUsd(totalCxpUsd)}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Row 6: Base Imponible + Tipo de IVA (0/8/16/31) + % Ret. IVA (ALWAYS visible) */}
              <div className="p-3 bg-white border border-slate-200 rounded-lg space-y-3">
                <div className="text-[11px] font-bold uppercase tracking-wide text-slate-600">
                  Base Imponible e IVA Aplicable
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="font-semibold text-slate-700">Base Imponible ($)</label>
                      {baseManualOverride && (
                        <button
                          type="button"
                          onClick={() => {
                            setBaseManualOverride(false);
                            setTaxableBaseText(autoBaseUsd.toFixed(2));
                          }}
                          className="text-[10px] text-[#EA580C] font-semibold hover:underline"
                        >
                          Auto
                        </button>
                      )}
                    </div>
                    <input
                      type="text"
                      inputMode="decimal"
                      required
                      value={baseManualOverride ? taxableBaseText : autoBaseUsd.toFixed(2)}
                      onChange={(e) => {
                        setBaseManualOverride(true);
                        setTaxableBaseText(e.target.value);
                      }}
                      className="w-full px-3 py-2 font-mono-num border border-slate-300 rounded-lg"
                    />
                    <div className="text-[10px] text-slate-500 mt-0.5 font-mono-num">
                      Bs.: {formatBs(taxableBaseUsd * effectiveRate)}
                    </div>
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Tipo de IVA (si corresponde)</label>
                    <select
                      value={String(ivaRatePercent)}
                      onChange={(e) => setIvaRatePercent(Number(e.target.value) as 0 | 8 | 16 | 31)}
                      className="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white font-semibold"
                    >
                      <option value="16">IVA General (16%)</option>
                      <option value="8">IVA Reducido (8%)</option>
                      <option value="31">IVA Adicional (31%)</option>
                      <option value="0">Exento / Sin IVA (0%)</option>
                    </select>
                    <div className="text-[10px] text-emerald-700 mt-0.5 font-mono-num">
                      IVA: {formatUsd(ivaAmountUsd)} · {formatBs(ivaAmountUsd * effectiveRate)}
                    </div>
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">% Ret. IVA</label>
                    <select
                      value={withholdPct}
                      onChange={(e) => setWithholdPct(e.target.value)}
                      disabled={ivaRatePercent === 0}
                      className="w-full px-2.5 py-2 font-mono-num border border-slate-300 rounded-lg bg-white disabled:bg-slate-100 disabled:text-slate-400"
                    >
                      <option value="0">0%</option>
                      <option value="75">75%</option>
                      <option value="100">100%</option>
                    </select>
                    <div className="text-[10px] text-slate-500 mt-0.5 font-mono-num">
                      Ret.: {formatUsd(ivaWithheldUsd)} · {formatBs(ivaWithheldUsd * effectiveRate)}
                    </div>
                  </div>
                </div>
              </div>

              {/* Row 7: Dual-currency Summary (Total Pagado, Total CxP, Total Compra) */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3">
                  <div className="text-[10px] font-bold uppercase text-emerald-800">Total Pagado</div>
                  <div className="text-base font-bold font-mono-num text-emerald-800 mt-0.5">{formatUsd(totalPaidUsd)}</div>
                  <div className="text-[11px] font-mono-num text-emerald-700">{formatBs(totalPaidVes)}</div>
                </div>
                <div className="bg-amber-50 border border-amber-200 rounded-lg p-3">
                  <div className="text-[10px] font-bold uppercase text-amber-800">Total CxP (Por Pagar)</div>
                  <div className="text-base font-bold font-mono-num text-amber-800 mt-0.5">{formatUsd(totalCxpUsd)}</div>
                  <div className="text-[11px] font-mono-num text-amber-700">{formatBs(totalCxpVes)}</div>
                </div>
                <div className="bg-[#1E293B] border border-slate-700 rounded-lg p-3 text-white">
                  <div className="text-[10px] font-bold uppercase text-amber-400">Total Compra</div>
                  <div className="text-base font-bold font-mono-num text-white mt-0.5">{formatUsd(totalPurchaseUsd)}</div>
                  <div className="text-[11px] font-mono-num text-slate-300">{formatBs(totalPurchaseVes)}</div>
                </div>
              </div>

              {formError && (
                <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-red-700 text-xs font-medium">
                  {formError}
                </div>
              )}
            </div>

            {/* Sticky Footer */}
            <div className="px-4 sm:px-5 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setShowPurchaseForm(false)}
                className="px-4 py-2 border border-slate-300 bg-white rounded-lg font-semibold text-slate-700"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={savingPurchase}
                className="px-5 py-2 bg-[#EA580C] hover:bg-[#C2410C] disabled:opacity-60 text-white font-bold rounded-lg"
              >
                {savingPurchase ? 'Registrando...' : 'Registrar Compra'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* RETENTION PREVIEW MODAL */}
      {retentionPreview && retentionNorm && (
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
                    <th className="py-2 px-3 text-right">IVA {retentionNorm.ivaRate}% (Bs.)</th>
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
                      {formatBs(retentionNorm.taxableBaseUsd * retentionNorm.rate)}
                    </td>
                    <td className="py-2 px-3 text-right font-mono-num">
                      {formatBs(retentionNorm.ivaAmountUsd * retentionNorm.rate)}
                    </td>
                    <td className="py-2 px-3 text-right font-mono-num font-bold text-emerald-700">
                      {formatBs(retentionPreview.ivaWithheldUsd * retentionNorm.rate)}
                    </td>
                  </tr>
                </tbody>
              </table>
              <div className="text-[11px] text-slate-500 flex justify-between font-mono-num">
                <span>Ref. Retenido USD: {formatUsd(retentionPreview.ivaWithheldUsd)}</span>
                <span>Tasa BCV: {retentionNorm.rate.toFixed(2)} Bs/$</span>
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
