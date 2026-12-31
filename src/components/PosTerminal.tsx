import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Banknote,
  Calculator,
  ChevronDown,
  ChevronUp,
  CreditCard,
  FileText,
  Layers,
  PauseCircle,
  Plus,
  Search,
  Smartphone,
  Trash2,
  UserCheck,
  UserPlus,
  X,
} from 'lucide-react';
import type {
  BusinessSettings,
  CashRegister,
  Client,
  DocumentKind,
  ExchangeRatesState,
  PaymentBreakdown,
  PaymentMethodCode,
  PrinterConfig,
  Product,
  RegisterSession,
  SaleLineItem,
  SaleRecord,
  UserAccount,
} from '../types.ts';
import { formatBs, formatUsd, roundOfficial } from '../utils/formatters.ts';
import { ReceiptPrintModal } from './ReceiptPrintModal.tsx';
import { RegisterControlModal } from './RegisterControlModal.tsx';

interface PosTerminalProps {
  user: Omit<UserAccount, 'pin'>;
  settings: BusinessSettings;
  rates: ExchangeRatesState;
  products: Product[];
  clients: Client[];
  registers: CashRegister[];
  sessions: RegisterSession[];
  printers: PrinterConfig[];
  cashMovements: import('../types.ts').CashMovement[];
  sales: SaleRecord[];
  isOffline: boolean;
  onCompleteSale: (sale: Omit<SaleRecord, 'id'>) => Promise<SaleRecord>;
  onSaveClient: (client: Partial<Client>) => Promise<Client>;
  onOpenRegister: (registerId: string, openingUsd: number, openingBs: number) => Promise<void>;
  onCloseRegister: (registerId: string, countedUsd: number, countedBs: number, notes: string) => Promise<void>;
  onAddCashMovement: (
    registerId: string,
    payload: { type: 'INGRESO_EFECTIVO' | 'RETIRO_BOVEDA' | 'GASTO_CAJA_CHICA'; currency: 'USD' | 'VES'; amount: number; reason: string },
  ) => Promise<void>;
}

interface CartRow {
  product: Product;
  unitIndex: number;
  quantity: number;
  discountPercent: number;
}

interface SuspendedTicket {
  id: string;
  label: string;
  savedAt: string;
  clientId: string;
  rows: CartRow[];
  isFiscal: boolean;
}

export function PosTerminal({
  user,
  settings,
  rates,
  products,
  clients,
  registers,
  sessions,
  printers,
  cashMovements,
  sales,
  isOffline,
  onCompleteSale,
  onSaveClient,
  onOpenRegister,
  onCloseRegister,
  onAddCashMovement,
}: PosTerminalProps) {
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [showDropdown, setShowDropdown] = useState(false);

  // Active Register selection (locked to assigned register for cashiers if assigned)
  const defaultRegisterId = user.assignedRegisterId || registers[0]?.id || 'caja-03';
  const [activeRegisterId, setActiveRegisterId] = useState(defaultRegisterId);
  const activeRegister = registers.find((r) => r.id === activeRegisterId) || registers[0];
  const activeSession = sessions.find((s) => s.id === activeRegister?.currentSessionId);
  const activePrinter = printers.find((p) => p.id === activeRegister?.printerId) || printers[0];

  // Billing Mode: Fiscal (SENIAT) vs No Fiscal (Nota de Entrega / Dual Inventory)
  const [isFiscalSale, setIsFiscalSale] = useState(true);

  // Active Client (default to Juan Carlos Pérez if present so discount showcase matches reference, or Consumidor Final)
  const [selectedClientId, setSelectedClientId] = useState<string>(
    clients.find((c) => c.id === 'cli-jcperez')?.id || clients[0]?.id || 'cli-final',
  );
  const activeClient = clients.find((c) => c.id === selectedClientId) || clients[0];

  // Initial showcase cart matching the reference screenshot items
  const [cart, setCart] = useState<CartRow[]>(() => {
    const pick = (sku: string) => products.find((p) => p.sku === sku);
    const initialRows: CartRow[] = [];
    const p1 = pick('100452');
    const p2 = pick('201884');
    const p3 = pick('304112');
    const p4 = pick('409221');
    const p5 = pick('105670');
    const p6 = pick('501239');
    if (p1) initialRows.push({ product: p1, unitIndex: 0, quantity: 24.5, discountPercent: 0 });
    if (p2) initialRows.push({ product: p2, unitIndex: 0, quantity: 4, discountPercent: 0 });
    if (p3) initialRows.push({ product: p3, unitIndex: 0, quantity: 1.75, discountPercent: 5 });
    if (p4) initialRows.push({ product: p4, unitIndex: 0, quantity: 1, discountPercent: 0 });
    if (p5) initialRows.push({ product: p5, unitIndex: 0, quantity: 2, discountPercent: 0 });
    if (p6) initialRows.push({ product: p6, unitIndex: 0, quantity: 50, discountPercent: 0 });
    return initialRows;
  });

  const [selectedRowIdx, setSelectedRowIdx] = useState<number>(0);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethodCode>('EFECTIVO_USD');
  const [applyIgtfCashUsd, setApplyIgtfCashUsd] = useState<boolean>(false);
  const [amountReceivedInput, setAmountReceivedInput] = useState<string>('125.00');
  const [processing, setProcessing] = useState(false);
  const [feedbackMsg, setFeedbackMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Modals
  const [showClientModal, setShowClientModal] = useState(false);
  const [showMixModal, setShowMixModal] = useState(false);
  const [showRegisterModal, setShowRegisterModal] = useState(false);
  const [showSuspendedModal, setShowSuspendedModal] = useState(false);
  const [showShiftSalesModal, setShowShiftSalesModal] = useState(false);
  const [showDiscountModal, setShowDiscountModal] = useState(false);
  const [discountInput, setDiscountInput] = useState('0');
  const [printModalSale, setPrintModalSale] = useState<SaleRecord | null>(null);
  const [showXReportModal, setShowXReportModal] = useState(false);

  // Suspended Tickets
  const [suspendedTickets, setSuspendedTickets] = useState<SuspendedTicket[]>([]);

  // Mixed Payment state
  const emptyMixPayment = (): PaymentBreakdown => ({
    efectivoUsd: 0,
    efectivoBs: 0,
    puntoDebitoBs: 0,
    biopagoBs: 0,
    transferenciaBs: 0,
    pagoMovilBs: 0,
    zelleUsd: 0,
    casheaUsd: 0,
    creditoUsd: 0,
  });
  const [mixPay, setMixPay] = useState<PaymentBreakdown>(emptyMixPayment);

  // New Client Quick Form inside modal
  const [newCliRif, setNewCliRif] = useState('');
  const [newCliName, setNewCliName] = useState('');
  const [newCliPhone, setNewCliPhone] = useState('');
  const [newCliTier, setNewCliTier] = useState<Client['tier']>('Detal');

  const activeRate =
    rates.activeRateSource === 'BCV_EUR'
      ? rates.bcvEur
      : rates.activeRateSource === 'REFERENCIAL'
      ? rates.referentialUsd
      : rates.bcvUsd;

  // Keep products synced inside cart rows when inventory updates
  const syncedCart = useMemo(() => {
    return cart.map((row) => {
      const fresh = products.find((p) => p.id === row.product.id);
      return fresh ? { ...row, product: fresh } : row;
    });
  }, [cart, products]);

  // Line item calculations
  const computedItems: SaleLineItem[] = useMemo(() => {
    return syncedCart.map((row) => {
      const unitOpt = row.product.unitOptions[row.unitIndex] || row.product.unitOptions[0] || {
        code: row.product.baseUnit,
        label: row.product.baseUnit,
        factor: 1,
        priceUsd: row.product.priceUsd,
      };
      const gross = row.quantity * unitOpt.priceUsd;
      const discountAmt = gross * (row.discountPercent / 100);
      const net = gross - discountAmt;
      const taxRate =
        !isFiscalSale || row.product.taxType === 'exempt_0'
          ? 0
          : row.product.taxType === 'reduced_8'
          ? settings.ivaReducedPercent / 100
          : settings.ivaGeneralPercent / 100;
      const taxUsd = net * taxRate;
      return {
        productId: row.product.id,
        sku: row.product.sku,
        name: row.product.name,
        unitCode: unitOpt.code,
        unitLabel: unitOpt.label,
        packLabel: row.product.packUnitLabel,
        factor: unitOpt.factor,
        quantity: row.quantity,
        baseQuantity: roundOfficial(row.quantity * unitOpt.factor, 4),
        unitPriceUsd: unitOpt.priceUsd,
        discountPercent: row.discountPercent,
        taxType: isFiscalSale ? row.product.taxType : 'exempt_0',
        subtotalUsd: roundOfficial(net, 2),
        taxUsd: roundOfficial(taxUsd, 2),
        totalUsd: roundOfficial(roundOfficial(net, 2) + roundOfficial(taxUsd, 2), 2),
      };
    });
  }, [syncedCart, isFiscalSale, settings]);

  const totals = useMemo(() => {
    let rawSubtotal = 0;
    let discountUsd = 0;
    let exemptBaseUsd = 0;
    let taxableBase16Usd = 0;
    let taxableBase8Usd = 0;
    let iva16Usd = 0;
    let iva8Usd = 0;

    syncedCart.forEach((row, idx) => {
      const line = computedItems[idx];
      const unitOpt = row.product.unitOptions[row.unitIndex] || row.product.unitOptions[0];
      const gross = row.quantity * (unitOpt?.priceUsd ?? row.product.priceUsd);
      rawSubtotal += gross;
      discountUsd += gross * (row.discountPercent / 100);
      if (line.taxType === 'exempt_0') {
        exemptBaseUsd += line.subtotalUsd;
      } else if (line.taxType === 'reduced_8') {
        taxableBase8Usd += line.subtotalUsd;
        iva8Usd += line.taxUsd;
      } else {
        taxableBase16Usd += line.subtotalUsd;
        iva16Usd += line.taxUsd;
      }
    });

    const beforeIgtf = roundOfficial(
      exemptBaseUsd + taxableBase16Usd + taxableBase8Usd + iva16Usd + iva8Usd,
      2,
    );
    const igtf3Usd =
      isFiscalSale && applyIgtfCashUsd && paymentMethod === 'EFECTIVO_USD'
        ? roundOfficial(beforeIgtf * (settings.igtfPercent / 100), 2)
        : 0;
    const totalUsd = roundOfficial(beforeIgtf + igtf3Usd, 2);
    const totalVes = roundOfficial(totalUsd * activeRate, 2);
    const totalQtyCount = syncedCart.reduce((acc, r) => acc + r.quantity, 0);

    return {
      rawSubtotal: roundOfficial(rawSubtotal, 2),
      discountUsd: roundOfficial(discountUsd, 2),
      exemptBaseUsd: roundOfficial(exemptBaseUsd, 2),
      taxableBase16Usd: roundOfficial(taxableBase16Usd, 2),
      taxableBase8Usd: roundOfficial(taxableBase8Usd, 2),
      iva16Usd: roundOfficial(iva16Usd, 2),
      iva8Usd: roundOfficial(iva8Usd, 2),
      igtf3Usd,
      totalUsd,
      totalVes,
      totalQtyCount: roundOfficial(totalQtyCount, 2),
    };
  }, [syncedCart, computedItems, isFiscalSale, applyIgtfCashUsd, paymentMethod, settings.igtfPercent, activeRate]);

  const receivedUsdNum = Number(amountReceivedInput || 0);
  const changeUsd = Math.max(0, roundOfficial(receivedUsdNum - totals.totalUsd, 2));
  const receivedBsNum = Number(amountReceivedInput || 0);
  const changeBs = Math.max(0, roundOfficial(receivedBsNum - totals.totalVes, 2));
  const selectPaymentMethod = (method: PaymentMethodCode) => {
    setPaymentMethod(method);
    if (method === 'EFECTIVO_USD') setAmountReceivedInput(totals.totalUsd.toFixed(2));
    if (method === 'EFECTIVO_BS') setAmountReceivedInput(totals.totalVes.toFixed(2));
  };

  // Search filter
  const searchResults = useMemo(() => {
    const raw = searchQuery.trim();
    const cleanQuery = raw.includes('*') ? raw.split('*')[1].trim() : raw;
    if (!cleanQuery) return products.slice(0, 8);
    const q = cleanQuery.toLowerCase();
    return products
      .filter(
        (p) =>
          p.sku.toLowerCase().includes(q) ||
          p.barcode.toLowerCase().includes(q) ||
          p.name.toLowerCase().includes(q) ||
          p.category.toLowerCase().includes(q) ||
          (p.supplierSearchCodes || (p.supplierAssociations || [])
            .filter((association) => association.active)
            .flatMap((association) => [association.supplierProductCode, association.supplierBarcode, association.catalogReference]
              .filter((code): code is string => Boolean(code && code.trim()))))
            .some((code) => code.toLowerCase().includes(q)),
      )
      .slice(0, 10);
  }, [searchQuery, products]);

  const addProductToCart = (product: Product, qtyOverride?: number) => {
    let qtyToAdd = qtyOverride ?? 1;
    if (qtyOverride === undefined && searchQuery.includes('*')) {
      const prefix = Number(searchQuery.split('*')[0]);
      if (Number.isFinite(prefix) && prefix > 0) qtyToAdd = prefix;
    }
    setCart((prev) => {
      const existingIdx = prev.findIndex((r) => r.product.id === product.id && r.unitIndex === 0);
      if (existingIdx >= 0) {
        const updated = [...prev];
        updated[existingIdx] = {
          ...updated[existingIdx],
          quantity: roundOfficial(updated[existingIdx].quantity + qtyToAdd, 2),
        };
        setSelectedRowIdx(existingIdx);
        return updated;
      }
      const defaultDisc = activeClient?.discountPercent || 0;
      const next = [...prev, { product, unitIndex: 0, quantity: qtyToAdd, discountPercent: defaultDisc }];
      setSelectedRowIdx(next.length - 1);
      return next;
    });
    setSearchQuery('');
    setShowDropdown(false);
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && searchResults.length > 0) {
      e.preventDefault();
      addProductToCart(searchResults[0]);
    } else if (e.key === 'Escape') {
      setShowDropdown(false);
    }
  };

  const cycleRowUnit = (idx: number) => {
    setCart((prev) =>
      prev.map((row, i) => {
        if (i !== idx) return row;
        const count = row.product.unitOptions.length;
        if (count <= 1) return row;
        return { ...row, unitIndex: (row.unitIndex + 1) % count };
      }),
    );
  };

  const updateRowQty = (idx: number, nextQty: number) => {
    const safe = Math.max(0.01, roundOfficial(nextQty, 2));
    setCart((prev) => prev.map((row, i) => (i === idx ? { ...row, quantity: safe } : row)));
  };

  const removeRow = (idx: number) => {
    setCart((prev) => prev.filter((_, i) => i !== idx));
    setSelectedRowIdx((prev) => Math.max(0, prev - 1));
  };

  const handleClearCart = () => {
    setCart([]);
    setFeedbackMsg(null);
  };

  const handleSuspendTicket = () => {
    if (syncedCart.length === 0) return;
    const ticket: SuspendedTicket = {
      id: `susp-${Date.now()}`,
      label: `${activeClient?.name || 'Mostrador'} (${syncedCart.length} ítems)`,
      savedAt: new Date().toLocaleTimeString('es-VE', { hour: '2-digit', minute: '2-digit' }),
      clientId: selectedClientId,
      rows: syncedCart,
      isFiscal: isFiscalSale,
    };
    setSuspendedTickets((prev) => [ticket, ...prev]);
    setCart([]);
    setFeedbackMsg({ type: 'ok', text: `Ticket suspendido en espera (${ticket.savedAt}).` });
  };

  const handleRestoreTicket = (t: SuspendedTicket) => {
    setCart(t.rows);
    setSelectedClientId(t.clientId);
    setIsFiscalSale(t.isFiscal);
    setSuspendedTickets((prev) => prev.filter((item) => item.id !== t.id));
    setShowSuspendedModal(false);
  };

  const handleCheckout = async (kind: DocumentKind = isFiscalSale ? 'FACTURA_FISCAL' : 'NOTA_ENTREGA_NO_FISCAL') => {
    if (syncedCart.length === 0) {
      setFeedbackMsg({ type: 'err', text: 'Agregue al menos un producto antes de facturar.' });
      return;
    }
    if (kind !== 'COTIZACION' && activeRegister?.status !== 'ABIERTA') {
      setFeedbackMsg({ type: 'err', text: `La ${activeRegister?.code} está cerrada. Abra la caja para facturar.` });
      setShowRegisterModal(true);
      return;
    }

    setProcessing(true);
    setFeedbackMsg(null);

    try {
      const breakdown: PaymentBreakdown = emptyMixPayment();
      if (paymentMethod === 'EFECTIVO_USD') breakdown.efectivoUsd = totals.totalUsd;
      else if (paymentMethod === 'EFECTIVO_BS') breakdown.efectivoBs = totals.totalVes;
      else if (paymentMethod === 'PUNTO_DEBITO') breakdown.puntoDebitoBs = totals.totalVes;
      else if (paymentMethod === 'BIOPAGO') breakdown.biopagoBs = totals.totalVes;
      else if (paymentMethod === 'TRANSFERENCIA_BS') breakdown.transferenciaBs = totals.totalVes;
      else if (paymentMethod === 'PAGO_MOVIL_TRANSF') breakdown.pagoMovilBs = totals.totalVes;
      else if (paymentMethod === 'ZELLE_USD') breakdown.zelleUsd = totals.totalUsd;
      else if (paymentMethod === 'CASHEA_USD') breakdown.casheaUsd = totals.totalUsd;
      else if (paymentMethod === 'CREDITO') breakdown.creditoUsd = totals.totalUsd;
      else if (paymentMethod === 'MIXTO') Object.assign(breakdown, mixPay);

      const isQuote = kind === 'COTIZACION';
      const fiscalDoc = kind === 'FACTURA_FISCAL';

      const payload: Omit<SaleRecord, 'id'> = {
        documentKind: kind,
        invoiceNumber: isQuote
          ? `COT-${Date.now().toString().slice(-6)}`
          : isOffline
          ? `OFF-${Date.now().toString().slice(-6)}`
          : 'AUTO',
        controlNumber: fiscalDoc ? 'AUTO' : 'NO-FISCAL',
        fiscalPrinterSerial: fiscalDoc ? activePrinter?.serialNumber : undefined,
        date: new Date().toISOString(),
        registerId: activeRegister?.id || 'caja-03',
        sessionId: activeSession?.id,
        registerName: activeRegister?.code || 'CAJA 03',
        cashierId: user.id,
        cashierName: user.name,
        clientId: activeClient?.id || 'cli-final',
        clientRif: activeClient?.rifOrCedula || 'V-00.000.000',
        clientName: activeClient?.name || 'Consumidor Final',
        exchangeRateUsed: activeRate,
        eurRateUsed: rates.bcvEur,
        items: computedItems,
        subtotalUsd: totals.rawSubtotal,
        discountUsd: totals.discountUsd,
        exemptBaseUsd: totals.exemptBaseUsd,
        taxableBase16Usd: totals.taxableBase16Usd,
        taxableBase8Usd: totals.taxableBase8Usd,
        iva16Usd: totals.iva16Usd,
        iva8Usd: totals.iva8Usd,
        igtf3Usd: totals.igtf3Usd,
        totalUsd: totals.totalUsd,
        totalVes: totals.totalVes,
        paymentMethod,
        paymentBreakdown: breakdown,
        amountReceivedUsd: paymentMethod === 'EFECTIVO_USD' ? Math.max(receivedUsdNum, totals.totalUsd) : totals.totalUsd,
        changeUsd: paymentMethod === 'EFECTIVO_USD' ? changeUsd : 0,
        amountReceivedBs: paymentMethod === 'EFECTIVO_BS' ? Math.max(receivedBsNum, totals.totalVes) : 0,
        changeBs: paymentMethod === 'EFECTIVO_BS' ? changeBs : 0,
        isFiscal: fiscalDoc,
        offlineCreated: isOffline,
        status: 'COMPLETADA',
      };

      const saved = await onCompleteSale(payload);
      setPrintModalSale(saved);
      if (!isQuote) {
        setCart([]);
      }
      setFeedbackMsg({
        type: 'ok',
        text: isQuote
          ? `Cotización ${saved.invoiceNumber} generada.`
          : isOffline
          ? `Factura ${saved.invoiceNumber} guardada en cola offline.`
          : `${fiscalDoc ? 'Factura Fiscal' : 'Nota de Entrega'} ${saved.invoiceNumber} emitida.`,
      });
    } catch (err) {
      setFeedbackMsg({ type: 'err', text: err instanceof Error ? err.message : 'Error al procesar venta.' });
    } finally {
      setProcessing(false);
    }
  };

  // Global keyboard shortcuts matching bottom bar
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (showClientModal || showMixModal || showRegisterModal || showDiscountModal || printModalSale) {
        if (e.key === 'Escape') {
          setShowClientModal(false);
          setShowMixModal(false);
          setShowRegisterModal(false);
          setShowDiscountModal(false);
          setPrintModalSale(null);
        }
        return;
      }

      if (e.key === 'F2') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === 'F3') {
        e.preventDefault();
        if (cart[selectedRowIdx]) cycleRowUnit(selectedRowIdx);
      } else if (e.key === 'F4') {
        e.preventDefault();
        handleCheckout();
      } else if (e.key === 'F5') {
        e.preventDefault();
        setShowClientModal(true);
      } else if (e.key === 'F6') {
        e.preventDefault();
        if (cart[selectedRowIdx]) {
          setDiscountInput(String(cart[selectedRowIdx].discountPercent));
          setShowDiscountModal(true);
        }
      } else if (e.key === 'F8') {
        e.preventDefault();
        handleCheckout('COTIZACION');
      } else if (e.key === 'F9') {
        e.preventDefault();
        handleSuspendTicket();
      } else if (e.key === 'F10') {
        e.preventDefault();
        handleClearCart();
      } else if (e.key === 'Delete') {
        if (document.activeElement?.tagName !== 'INPUT') {
          e.preventDefault();
          if (cart[selectedRowIdx]) removeRow(selectedRowIdx);
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        setSearchQuery('');
        setShowDropdown(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const handleApplyDiscount = (e: React.FormEvent) => {
    e.preventDefault();
    const val = Math.min(100, Math.max(0, Number(discountInput || 0)));
    setCart((prev) => prev.map((r, i) => (i === selectedRowIdx ? { ...r, discountPercent: val } : r)));
    setShowDiscountModal(false);
  };

  const handleCreateQuickClient = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCliRif.trim() || !newCliName.trim()) return;
    const discountMap: Record<Client['tier'], number> = {
      Detal: 0,
      Contratista: 5,
      Mayorista: 10,
      VIP: 12,
    };
    const created = await onSaveClient({
      rifOrCedula: newCliRif.trim().toUpperCase(),
      name: newCliName.trim(),
      phone: newCliPhone.trim(),
      tier: newCliTier,
      discountPercent: discountMap[newCliTier],
      address: 'Registrado desde Caja POS',
      creditLimitUsd: 0,
    });
    setSelectedClientId(created.id);
    setNewCliRif('');
    setNewCliName('');
    setNewCliPhone('');
    setShowClientModal(false);
  };

  const formatPackStock = (prod: Product) => {
    const qty = isFiscalSale ? prod.stockFiscal : prod.stockNoFiscal;
    if (prod.packFactor && prod.packFactor > 1 && prod.packUnitLabel) {
      const packs = Math.floor(qty / prod.packFactor);
      const rem = Number((qty % prod.packFactor).toFixed(2));
      return `${qty} ${prod.baseUnit.toLowerCase()} (${packs} ${prod.unitOptions[1]?.code.toLowerCase() || 'pack'} + ${rem})`;
    }
    return `${qty} ${prod.baseUnit.toLowerCase()}`;
  };

  return (
    <div className="flex flex-col h-full min-h-0 overflow-hidden bg-[#F1F5F9]">
      {/* Top Search & Client Strip (Compact, single-row on PC) */}
      <div className="px-2.5 sm:px-3 py-1.5 bg-[#F1F5F9] border-b border-slate-200 grid grid-cols-1 lg:grid-cols-12 gap-2 items-stretch shrink-0">
        {/* Search Input */}
        <div className="lg:col-span-7 xl:col-span-8 relative">
          <div className="bg-white border border-slate-300 rounded-lg h-full flex items-center px-3 py-1.5 shadow-xs focus-within:border-[#EA580C] focus-within:ring-2 focus-within:ring-[#EA580C]/20">
            <Search className="w-4 h-4 text-slate-400 mr-2 shrink-0" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onFocus={() => setShowDropdown(true)}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setShowDropdown(true);
              }}
              onKeyDown={handleSearchKeyDown}
              placeholder="[F2] Buscar por Código, Código de Barras o Descripción (Ej: cable, tubo, tornillo...)"
              className="w-full text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none bg-transparent"
            />
            <span className="hidden xl:inline-block text-xs text-slate-400 whitespace-nowrap shrink-0 ml-3">
              [*] Cantidad rápida (ej: 5*código)
            </span>
          </div>

          {/* Search Autocomplete Dropdown */}
          {showDropdown && searchResults.length > 0 && (
            <div className="absolute left-0 right-0 top-full mt-1 bg-white border border-slate-300 rounded-lg shadow-xl z-40 max-h-72 overflow-y-auto divide-y divide-slate-100">
              {searchResults.map((prod) => (
                <button
                  key={prod.id}
                  type="button"
                  onClick={() => addProductToCart(prod)}
                  className="w-full px-4 py-2.5 text-left hover:bg-orange-50/70 flex items-center justify-between gap-4 transition-colors"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono-num text-xs font-semibold text-slate-700">{prod.sku}</span>
                      <span className="text-sm font-medium text-slate-900 truncate">{prod.name}</span>
                    </div>
                    <div className="text-xs text-slate-500 mt-0.5">
                      {prod.category} · Código: {prod.barcode} · Stock Fiscal: {prod.stockFiscal} · No Fiscal: {prod.stockNoFiscal}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="font-mono-num text-sm font-bold text-[#EA580C]">{formatUsd(prod.priceUsd)}</div>
                    <div className="font-mono-num text-[11px] text-slate-500">{formatBs(prod.priceUsd * activeRate)}</div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Client & Exchange Rate Card */}
        <div className="lg:col-span-5 xl:col-span-4 bg-white border border-slate-300 rounded-lg px-2.5 py-1.5 flex items-center justify-between gap-2 shadow-xs">
          <div className="min-w-0 flex-1">
            <button
              type="button"
              onClick={() => setShowClientModal(true)}
              className="text-left group w-full"
            >
              <div className="text-[11px] font-bold text-slate-900 group-hover:text-[#EA580C] truncate leading-tight">
                [F5] CLIENTE: {activeClient?.name} ({activeClient?.rifOrCedula})
              </div>
            </button>
            <div className="flex items-center gap-1.5 mt-0.5 text-[10px] text-slate-600 truncate">
              <span className="font-medium text-slate-700">
                {activeClient?.tier} - {activeClient?.discountPercent || 0}% Desc.
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono-num font-semibold text-slate-800">
                BCV: {activeRate.toFixed(2)} Bs/$
              </span>
            </div>
          </div>

          <div className="flex flex-col items-end gap-1 shrink-0">
            <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-md border border-slate-200">
              <button
                type="button"
                onClick={() => setIsFiscalSale(true)}
                className={`px-2 py-1 text-[11px] font-semibold rounded transition-colors whitespace-nowrap ${
                  isFiscalSale ? 'bg-[#1E293B] text-white' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Fiscal SENIAT
              </button>
              <button
                type="button"
                onClick={() => setIsFiscalSale(false)}
                className={`px-2 py-1 text-[11px] font-semibold rounded transition-colors whitespace-nowrap ${
                  !isFiscalSale ? 'bg-[#EA580C] text-white' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                No Fiscal
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Main Split Workspace — strictly bounded to remaining viewport height */}
      <div className="flex-1 p-2 sm:p-2.5 grid grid-cols-1 lg:grid-cols-12 gap-2.5 min-h-0 overflow-hidden">
        {/* Left Cart Table */}
        <div className="lg:col-span-8 2xl:col-span-9 bg-white border border-slate-300 rounded-xl shadow-xs flex flex-col overflow-hidden min-h-0">
          {/* Quick Register Control Bar */}
          <div className="px-3 py-1.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2 text-[11px] shrink-0 overflow-x-auto">
            <div className="flex items-center gap-3">
              {user.role === 'admin' ? (
                <select
                  value={activeRegisterId}
                  onChange={(e) => setActiveRegisterId(e.target.value)}
                  className="font-semibold text-slate-800 bg-white border border-slate-300 rounded px-2 py-1 text-xs"
                >
                  {registers.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.code} ({r.status})
                    </option>
                  ))}
                </select>
              ) : (
                <span className="font-semibold text-slate-800">
                  {activeRegister?.code} · {activeRegister?.status}
                </span>
              )}
              <span className="text-slate-500">
                Impresora: <strong className="text-slate-800">{activePrinter?.brandLabel}</strong>
              </span>
            </div>

            <div className="flex items-center gap-2">
              {suspendedTickets.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowSuspendedModal(true)}
                  className="px-2.5 py-1 text-xs font-semibold text-amber-800 bg-amber-100 hover:bg-amber-200 rounded border border-amber-300 whitespace-nowrap"
                >
                  Tickets en Espera ({suspendedTickets.length})
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowShiftSalesModal(true)}
                className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded whitespace-nowrap"
              >
                Ventas del Turno ({sales.filter((s) => s.registerId === activeRegister?.id).length})
              </button>
              <button
                type="button"
                onClick={() => setShowRegisterModal(true)}
                className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded whitespace-nowrap"
              >
                {activeRegister?.status === 'ABIERTA' ? 'Arqueo / Cierre / Rep. X' : 'Abrir Caja'}
              </button>
            </div>
          </div>

          {/* Line Items Table — ONLY this region scrolls vertically when items exceed height */}
          <div className="flex-1 min-h-0 overflow-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-[10px] font-semibold text-slate-500 uppercase tracking-wider bg-slate-50/90 sticky top-0 z-10">
                  <th className="py-2 px-3 w-20">Código</th>
                  <th className="py-2 px-2">Descripción y Detalle</th>
                  <th className="py-2 px-2 w-48">Unidad [F3]</th>
                  <th className="py-2 px-2 w-24 text-center">Cant.</th>
                  <th className="py-2 px-2 w-24 text-right">P. Unit.</th>
                  <th className="py-2 px-1.5 w-14 text-right">Desc.</th>
                  <th className="py-2 px-3 w-24 text-right">Total ($)</th>
                  <th className="py-2 px-1.5 w-8"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {syncedCart.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-16 text-center text-slate-500">
                      <p className="text-sm font-medium text-slate-700">Lista de venta vacía</p>
                      <p className="text-xs text-slate-400 mt-1">
                        Presione [F2] o escanee un código de barras para agregar productos.
                      </p>
                    </td>
                  </tr>
                ) : (
                  syncedCart.map((row, idx) => {
                    const line = computedItems[idx];
                    const unitOpt = row.product.unitOptions[row.unitIndex] || row.product.unitOptions[0];
                    const isSelected = idx === selectedRowIdx;
                    const availableBucket = isFiscalSale ? row.product.stockFiscal : row.product.stockNoFiscal;
                    const lowStock = line.baseQuantity > availableBucket;

                    return (
                      <tr
                        key={`${row.product.id}-${idx}`}
                        onClick={() => setSelectedRowIdx(idx)}
                        className={`transition-colors cursor-pointer ${
                          isSelected ? 'bg-orange-50/50' : 'hover:bg-slate-50'
                        }`}
                      >
                        <td className="py-1.5 px-3 font-mono-num text-[11px] font-semibold text-slate-700 align-middle">
                          {row.product.sku}
                        </td>
                        <td className="py-1.5 px-2 align-middle">
                          <div className="font-medium text-slate-900 text-xs leading-tight">
                            {row.product.name}
                          </div>
                          <div className="text-[10px] text-slate-500 mt-0.5 flex items-center gap-1.5 leading-none">
                            <span>{row.product.category}</span>
                            <span aria-hidden="true">·</span>
                            <span>{isFiscalSale && row.product.taxType === 'exempt_0' ? 'Exento' : isFiscalSale ? 'IVA 16%' : 'No Fiscal'}</span>
                            {lowStock && (
                              <span className="text-red-600 font-semibold">· Stock bajo ({availableBucket})</span>
                            )}
                          </div>
                        </td>
                        <td className="py-1.5 px-2 align-middle">
                          <div className="flex flex-col items-start gap-0.5">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                cycleRowUnit(idx);
                              }}
                              className="inline-flex items-center rounded border border-[#EA580C]/70 overflow-hidden text-[10px] font-semibold hover:border-[#EA580C] transition-colors"
                              title="Clic o [F3] para alternar unidad/formato"
                            >
                              <span className="px-1.5 py-0.5 bg-orange-50 text-[#C2410C] font-mono-num">
                                {unitOpt?.code || row.product.baseUnit}
                              </span>
                              {row.product.unitOptions.length > 1 && (
                                <span className="px-1.5 py-0.5 bg-white text-slate-700 border-l border-[#EA580C]/30 truncate max-w-[115px]">
                                  {row.product.unitOptions[(row.unitIndex + 1) % row.product.unitOptions.length]?.label ||
                                    row.product.packUnitLabel}
                                </span>
                              )}
                            </button>
                            <span className="text-[9.5px] text-slate-500 leading-none truncate max-w-[180px]">
                              Stk {isFiscalSale ? 'F' : 'NF'}: {formatPackStock(row.product)}
                            </span>
                          </div>
                        </td>
                        <td className="py-1.5 px-2 align-middle">
                          <div className="flex items-center justify-center">
                            <div
                              className={`inline-flex items-center rounded-md border bg-white ${
                                isSelected ? 'border-[#EA580C] ring-1 ring-[#EA580C]/30' : 'border-slate-300'
                              }`}
                            >
                              <input
                                type="number"
                                step="any"
                                min="0.01"
                                value={row.quantity}
                                onChange={(e) => updateRowQty(idx, Number(e.target.value) || 0.01)}
                                onClick={(e) => e.stopPropagation()}
                                className="w-14 px-1.5 py-0.5 text-center font-mono-num text-xs font-semibold text-slate-900 focus:outline-none bg-transparent"
                              />
                              <div className="flex flex-col border-l border-slate-200">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    updateRowQty(idx, row.quantity + 1);
                                  }}
                                  className="px-1 py-0 hover:bg-slate-100 text-slate-500"
                                  aria-label="Aumentar cantidad"
                                >
                                  <ChevronUp className="w-2.5 h-2.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    updateRowQty(idx, Math.max(0.25, row.quantity - 1));
                                  }}
                                  className="px-1 py-0 hover:bg-slate-100 text-slate-500 border-t border-slate-200"
                                  aria-label="Disminuir cantidad"
                                >
                                  <ChevronDown className="w-2.5 h-2.5" />
                                </button>
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="py-1.5 px-2 text-right font-mono-num text-[11px] text-slate-800 align-middle whitespace-nowrap">
                          {formatUsd(line.unitPriceUsd)}/{line.unitCode.toLowerCase()}
                        </td>
                        <td className="py-1.5 px-1.5 text-right font-mono-num text-[11px] text-slate-700 align-middle">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedRowIdx(idx);
                              setDiscountInput(String(row.discountPercent));
                              setShowDiscountModal(true);
                            }}
                            className="hover:text-[#EA580C] underline-offset-2 hover:underline"
                          >
                            {row.discountPercent.toFixed(1)}%
                          </button>
                        </td>
                        <td className="py-1.5 px-3 text-right font-mono-num text-xs font-bold text-slate-900 align-middle">
                          {formatUsd(line.subtotalUsd)}
                        </td>
                        <td className="py-1.5 px-1.5 text-center align-middle">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              removeRow(idx);
                            }}
                            className="p-1 text-slate-400 hover:text-red-600 rounded transition-colors"
                            aria-label="Eliminar fila"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Table Footer */}
          <div className="px-3 py-1.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-[11px] text-slate-600 shrink-0">
            <span>
              <strong className="text-slate-800">{syncedCart.length}</strong> ítems{' '}
              <span aria-hidden="true">|</span> Cantidad:{' '}
              <strong className="font-mono-num text-slate-800">{totals.totalQtyCount}</strong> und/m
            </span>
            <span className="font-mono-num text-[10px] text-slate-500 truncate ml-2">
              {isFiscalSale ? 'Fiscal (Stock Fiscal)' : 'Nota Entrega (Stock No Fiscal)'}
            </span>
          </div>
        </div>

        {/* Right RESUMEN DE VENTA Panel — compact to fit all laptop & monitor heights */}
        <div className="lg:col-span-4 2xl:col-span-3 bg-white border border-slate-300 rounded-xl shadow-xs p-2.5 sm:p-3 flex flex-col justify-between gap-2 min-h-0 overflow-y-auto">
          <div className="space-y-2">
            <div className="border-b border-slate-200 pb-1.5 flex items-center justify-between">
              <h2 className="text-xs font-bold tracking-wide text-slate-800 uppercase">
                Resumen de Venta
              </h2>
              <span className="text-[10px] font-medium text-slate-500">
                {isFiscalSale ? 'Factura SENIAT' : 'Control Interno'}
              </span>
            </div>

            {/* Subtotals */}
            <div className="space-y-1 text-xs">
              <div className="flex justify-between text-slate-600">
                <span>Subtotal:</span>
                <span className="font-mono-num font-semibold text-slate-900">{formatUsd(totals.rawSubtotal)}</span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Descuento aplic.:</span>
                <span className="font-mono-num font-semibold text-slate-900">-{formatUsd(totals.discountUsd)}</span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>IVA ({isFiscalSale ? `${settings.ivaGeneralPercent}%` : '0%'}):</span>
                <span className="font-mono-num font-semibold text-slate-900">
                  {formatUsd(totals.iva16Usd + totals.iva8Usd)}
                </span>
              </div>
              {isFiscalSale && paymentMethod === 'EFECTIVO_USD' && (
                <div className="flex justify-between items-center text-slate-600 text-[11px]">
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={applyIgtfCashUsd}
                      onChange={(e) => setApplyIgtfCashUsd(e.target.checked)}
                      className="rounded border-slate-300 text-[#EA580C]"
                    />
                    <span>IGTF Divisas (3%):</span>
                  </label>
                  <span className="font-mono-num font-semibold text-slate-900">{formatUsd(totals.igtf3Usd)}</span>
                </div>
              )}
            </div>

            {/* Dark Total Box */}
            <div className="bg-[#26323E] text-white rounded-lg px-3 py-2.5 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[11px] font-bold uppercase tracking-wide text-white leading-tight">
                  Total a Pagar
                </div>
                <div className="text-[10px] text-slate-300 font-mono-num mt-0.5 truncate">
                  {formatBs(totals.totalVes)} · Tasa {activeRate.toFixed(2)}
                </div>
              </div>
              <div className="font-mono-num text-xl xl:text-2xl font-bold text-[#F97316] tracking-tight shrink-0">
                {formatUsd(totals.totalUsd)}
              </div>
            </div>

            {/* Payment Methods Grid */}
            <div className="grid grid-cols-2 gap-1.5">
              {([
                ['EFECTIVO_USD', 'EFECTIVO USD'],
                ['EFECTIVO_BS', 'EFECTIVO BS.'],
                ['PUNTO_DEBITO', 'TARJETA / PUNTO'],
                ['BIOPAGO', 'BIOPAGO'],
                ['TRANSFERENCIA_BS', 'TRANSFERENCIA'],
                ['ZELLE_USD', 'ZELLE'],
                ['CASHEA_USD', 'CASHEA'],
                ['PAGO_MOVIL_TRANSF', 'PAGO MÓVIL'],
              ] as Array<[PaymentMethodCode, string]>).map(([method, label]) => (
                <button
                  key={method}
                  type="button"
                  onClick={() => selectPaymentMethod(method)}
                  className={`px-2 py-2 rounded-md border text-[11px] font-semibold transition-colors whitespace-nowrap ${
                    paymentMethod === method
                      ? 'border-[#1E293B] bg-slate-100 text-slate-900 ring-1 ring-[#1E293B]'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => {
                  setPaymentMethod('MIXTO');
                  setMixPay({ ...emptyMixPayment(), efectivoUsd: totals.totalUsd });
                  setShowMixModal(true);
                }}
                className={`px-2 py-2 rounded-md border text-[11px] font-semibold transition-colors whitespace-nowrap ${
                  paymentMethod === 'MIXTO'
                    ? 'border-[#1E293B] bg-slate-100 text-slate-900 ring-1 ring-[#1E293B]'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                PAGO MIXTO
              </button>
              <button
                type="button"
                onClick={() => setPaymentMethod('CREDITO')}
                className={`px-2 py-2 rounded-md border text-[11px] font-semibold transition-colors whitespace-nowrap ${
                  paymentMethod === 'CREDITO'
                    ? 'border-[#1E293B] bg-slate-100 text-slate-900 ring-1 ring-[#1E293B]'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                CRÉDITO CLIENTE
              </button>
            </div>

            {/* Cash received and change, in the currency actually handed over */}
            {(paymentMethod === 'EFECTIVO_USD' || paymentMethod === 'EFECTIVO_BS') && (
              <div className="space-y-1 pt-0.5 border-t border-slate-100">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-slate-600">{paymentMethod === 'EFECTIVO_BS' ? 'Monto Recibido (Bs.):' : 'Monto Recibido ($):'}</span>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={paymentMethod === 'EFECTIVO_BS'
                      ? Math.max(receivedBsNum, totals.totalVes)
                      : Math.max(receivedUsdNum, totals.totalUsd)}
                    onChange={(e) => setAmountReceivedInput(e.target.value)}
                    className="w-28 px-2 py-1 text-right font-mono-num text-xs font-bold text-slate-900 border border-slate-300 rounded-md focus:outline-none focus:border-[#EA580C]"
                  />
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-xs text-slate-600">Cambio / Vuelto:</span>
                  <span className="font-mono-num text-xs font-bold text-slate-900">
                    {paymentMethod === 'EFECTIVO_BS'
                      ? `${formatBs(changeBs)} (${formatUsd(changeBs / activeRate)})`
                      : `${formatUsd(changeUsd)} (${formatBs(changeUsd * activeRate)})`}
                  </span>
                </div>
              </div>
            )}

            {feedbackMsg && (
              <div
                className={`px-2.5 py-1.5 rounded-md text-[11px] font-medium border leading-tight ${
                  feedbackMsg.type === 'ok'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-red-50 border-red-200 text-red-800'
                }`}
              >
                {feedbackMsg.text}
              </div>
            )}
          </div>

          {/* Primary & Compact 3-Column Secondary Action Buttons */}
          <div className="space-y-1.5 shrink-0 pt-1">
            <button
              type="button"
              disabled={processing}
              onClick={() => handleCheckout()}
              className="w-full py-2.5 px-3 bg-[#EA580C] hover:bg-[#C2410C] text-white text-xs xl:text-sm font-bold rounded-lg transition-colors shadow-sm disabled:opacity-50 whitespace-nowrap"
            >
              {processing
                ? 'Procesando Emisión...'
                : isFiscalSale
                ? '[F4] COBRAR Y EMITIR FACTURA'
                : '[F4] COBRAR NOTA DE ENTREGA'}
            </button>

            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={() => handleCheckout('COTIZACION')}
                className="py-1.5 px-1.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-[10px] font-semibold rounded-md transition-colors flex items-center justify-center gap-1 whitespace-nowrap"
                title="[F8] Cotización / Presupuesto"
              >
                <FileText className="w-3 h-3 shrink-0" />
                <span>[F8] Cotizar</span>
              </button>
              <button
                type="button"
                onClick={handleSuspendTicket}
                className="py-1.5 px-1.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-[10px] font-semibold rounded-md transition-colors flex items-center justify-center gap-1 whitespace-nowrap"
                title="[F9] Suspender Ticket (En espera)"
              >
                <PauseCircle className="w-3 h-3 shrink-0" />
                <span>[F9] Espera</span>
              </button>
              <button
                type="button"
                onClick={handleClearCart}
                className="py-1.5 px-1.5 bg-white hover:bg-red-50 border border-slate-300 hover:border-red-200 text-slate-700 hover:text-red-700 text-[10px] font-semibold rounded-md transition-colors whitespace-nowrap"
                title="[F10] Cancelar Venta"
              >
                [F10] Anular
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Keyboard Shortcut Bar — single compact horizontal row */}
      <div className="bg-[#1E293B] border-t border-slate-700 px-2 py-1 flex items-center justify-start xl:justify-center gap-1 overflow-x-auto shrink-0">
        {[
          { key: 'F2', label: 'Buscar', onClick: () => searchInputRef.current?.focus() },
          { key: 'F3', label: 'Unidad', onClick: () => cart[selectedRowIdx] && cycleRowUnit(selectedRowIdx) },
          { key: '*', label: 'Multiplicar', onClick: () => { setSearchQuery('5*'); searchInputRef.current?.focus(); } },
          { key: 'F4', label: 'Cobrar', onClick: () => handleCheckout() },
          { key: 'F5', label: 'Cliente', onClick: () => setShowClientModal(true) },
          {
            key: 'F6',
            label: 'Desc.',
            onClick: () => {
              if (cart[selectedRowIdx]) {
                setDiscountInput(String(cart[selectedRowIdx].discountPercent));
                setShowDiscountModal(true);
              }
            },
          },
          { key: 'F8', label: 'Cotizar', onClick: () => handleCheckout('COTIZACION') },
          { key: 'F9', label: 'Suspender', onClick: handleSuspendTicket },
          { key: 'F10', label: 'Anular', onClick: handleClearCart },
          { key: 'Supr', label: 'Quitar Fila', onClick: () => cart[selectedRowIdx] && removeRow(selectedRowIdx) },
          { key: 'Esc', label: 'Limpiar', onClick: () => { setSearchQuery(''); setShowDropdown(false); } },
        ].map((btn) => (
          <button
            key={btn.key}
            type="button"
            onClick={btn.onClick}
            className="px-2 py-1 rounded bg-[#2D3B49] hover:bg-[#3B4C5D] text-slate-200 text-[10.5px] font-medium border border-slate-600/80 transition-colors whitespace-nowrap shrink-0"
          >
            [{btn.key}] {btn.label}
          </button>
        ))}
      </div>

      {/* Modal: Client Selector & Quick Register [F5] */}
      {showClientModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-2xl overflow-hidden">
            <div className="px-5 py-3.5 bg-[#1E293B] text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <UserCheck className="w-4 h-4 text-[#F97316]" />
                <h3 className="text-sm font-semibold">Seleccionar o Registrar Cliente</h3>
              </div>
              <button type="button" onClick={() => setShowClientModal(false)} className="p-1 text-slate-300 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-5">
              <div>
                <h4 className="text-xs font-bold text-slate-700 uppercase mb-2">Clientes Registrados</h4>
                <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                  {clients.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => {
                        setSelectedClientId(c.id);
                        setShowClientModal(false);
                      }}
                      className={`w-full text-left p-2.5 rounded-lg border transition-colors ${
                        c.id === selectedClientId ? 'border-[#EA580C] bg-orange-50' : 'border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <div className="text-xs font-bold text-slate-900">{c.name}</div>
                      <div className="text-[11px] text-slate-500 mt-0.5 font-mono-num">
                        {c.rifOrCedula} · {c.tier} ({c.discountPercent}% desc.)
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              <form onSubmit={handleCreateQuickClient} className="space-y-3 border-t md:border-t-0 md:border-l border-slate-200 pt-4 md:pt-0 md:pl-5">
                <h4 className="text-xs font-bold text-slate-700 uppercase flex items-center gap-1.5">
                  <UserPlus className="w-3.5 h-3.5 text-[#EA580C]" />
                  <span>Registro Rápido</span>
                </h4>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">RIF / Cédula</label>
                  <input
                    type="text"
                    required
                    value={newCliRif}
                    onChange={(e) => setNewCliRif(e.target.value)}
                    placeholder="Ej: V-18.432.110 o J-40123456-0"
                    className="w-full px-3 py-1.5 text-xs font-mono-num border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Nombre / Razón Social</label>
                  <input
                    type="text"
                    required
                    value={newCliName}
                    onChange={(e) => setNewCliName(e.target.value)}
                    placeholder="Nombre completo o empresa"
                    className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">Teléfono</label>
                    <input
                      type="text"
                      value={newCliPhone}
                      onChange={(e) => setNewCliPhone(e.target.value)}
                      placeholder="0414-..."
                      className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">Tarifa</label>
                    <select
                      value={newCliTier}
                      onChange={(e) => setNewCliTier(e.target.value as Client['tier'])}
                      className="w-full px-2 py-1.5 text-xs border border-slate-300 rounded-lg"
                    >
                      <option value="Detal">Detal (0%)</option>
                      <option value="Contratista">Contratista (5%)</option>
                      <option value="Mayorista">Mayorista (10%)</option>
                      <option value="VIP">VIP (12%)</option>
                    </select>
                  </div>
                </div>
                <button
                  type="submit"
                  className="w-full py-2 px-3 bg-[#EA580C] hover:bg-[#C2410C] text-white text-xs font-semibold rounded-lg flex items-center justify-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Guardar y Seleccionar</span>
                </button>
              </form>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Pago Mixto — cada vía queda registrada por separado */}
      {showMixModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-lg overflow-hidden">
            <div className="px-5 py-3.5 bg-[#1E293B] text-white flex items-center justify-between">
              <h3 className="text-sm font-semibold">Desglose de Pago Mixto</h3>
              <button type="button" onClick={() => setShowMixModal(false)} className="p-1 text-slate-300"><X className="w-4 h-4" /></button>
            </div>
            <div className="p-5 space-y-3 text-xs max-h-[75vh] overflow-y-auto">
              <div className="p-3 bg-slate-100 rounded-lg flex justify-between font-semibold text-slate-900">
                <span>Total a Cubrir:</span>
                <span className="font-mono-num">{formatUsd(totals.totalUsd)} / {formatBs(totals.totalVes)}</span>
              </div>
              <div className="grid grid-cols-2 gap-3">
                {([
                  ['efectivoUsd', 'Efectivo USD ($)'],
                  ['zelleUsd', 'Zelle ($)'],
                  ['efectivoBs', 'Efectivo Bs.'],
                  ['puntoDebitoBs', 'Tarjeta / Punto (Bs.)'],
                  ['biopagoBs', 'Biopago (Bs.)'],
                  ['transferenciaBs', 'Transferencia (Bs.)'],
                  ['pagoMovilBs', 'Pago Móvil (Bs.)'],
                  ['casheaUsd', 'Cashea ($ equivalente)'],
                  ['creditoUsd', 'Crédito cliente ($)'],
                ] as Array<[keyof PaymentBreakdown, string]>).map(([field, label]) => (
                  <div key={field}>
                    <label className="block font-medium text-slate-700 mb-1">{label}</label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={mixPay[field]}
                      onChange={(e) => setMixPay((prev) => ({ ...prev, [field]: Math.max(0, Number(e.target.value) || 0) }))}
                      className="w-full px-2.5 py-1.5 font-mono-num border border-slate-300 rounded"
                    />
                  </div>
                ))}
              </div>
              <p className="text-[11px] text-slate-500">Cashea se registra como medio de pago independiente, no como efectivo disponible en caja. El total debe cuadrar con la tasa de la venta.</p>
              <div className="pt-2 flex justify-end gap-2">
                <button type="button" onClick={() => setShowMixModal(false)} className="px-4 py-2 border border-slate-300 rounded-lg font-medium">Listo</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Line Discount [F6] */}
      {showDiscountModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <form onSubmit={handleApplyDiscount} className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-xs p-5 space-y-3">
            <h3 className="text-sm font-bold text-slate-900">[F6] Descuento en Línea</h3>
            <p className="text-xs text-slate-500 truncate">{cart[selectedRowIdx]?.product.name}</p>
            <input
              type="number"
              step="0.5"
              min="0"
              max="100"
              autoFocus
              value={discountInput}
              onChange={(e) => setDiscountInput(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono-num border border-slate-300 rounded-lg"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowDiscountModal(false)} className="px-3 py-1.5 text-xs border border-slate-200 rounded-lg">
                Cancelar
              </button>
              <button type="submit" className="px-3 py-1.5 text-xs font-semibold bg-[#EA580C] text-white rounded-lg">
                Aplicar %
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Suspended Tickets */}
      {showSuspendedModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-md p-5 space-y-3">
            <div className="flex justify-between items-center">
              <h3 className="text-sm font-bold text-slate-900">Tickets Suspendidos</h3>
              <button type="button" onClick={() => setShowSuspendedModal(false)}><X className="w-4 h-4 text-slate-400" /></button>
            </div>
            <div className="space-y-2">
              {suspendedTickets.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => handleRestoreTicket(t)}
                  className="w-full text-left p-3 rounded-lg border border-slate-200 hover:border-[#EA580C] hover:bg-orange-50 flex justify-between items-center"
                >
                  <div>
                    <div className="text-xs font-bold text-slate-900">{t.label}</div>
                    <div className="text-[11px] text-slate-500">Guardado {t.savedAt} · {t.isFiscal ? 'Fiscal' : 'No Fiscal'}</div>
                  </div>
                  <span className="text-xs font-semibold text-[#EA580C]">Retomar</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Modal: Shift Sales Lookup / Reprint */}
      {showShiftSalesModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-2xl p-5 space-y-3 max-h-[85vh] flex flex-col">
            <div className="flex justify-between items-center pb-2 border-b border-slate-200">
              <h3 className="text-sm font-bold text-slate-900">
                Documentos Recientes — {activeRegister?.code}
              </h3>
              <button type="button" onClick={() => setShowShiftSalesModal(false)}>
                <X className="w-4 h-4 text-slate-400" />
              </button>
            </div>
            <div className="overflow-y-auto divide-y divide-slate-100 text-xs flex-1">
              {sales
                .filter((s) => s.registerId === activeRegister?.id)
                .slice(0, 20)
                .map((s) => (
                  <div key={s.id} className="py-2.5 flex items-center justify-between gap-3">
                    <div>
                      <div className="font-mono-num font-bold text-slate-900">
                        {s.invoiceNumber} · {s.isFiscal ? 'Fiscal' : 'No Fiscal'}
                      </div>
                      <div className="text-slate-500">
                        {s.clientName} ({s.clientRif})
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
                      <div className="text-right font-mono-num">
                        <div className="font-bold text-slate-900">{formatUsd(s.totalUsd)}</div>
                        <div className="text-[11px] text-slate-500">{formatBs(s.totalVes)}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setShowShiftSalesModal(false);
                          setPrintModalSale(s);
                        }}
                        className="px-2.5 py-1.5 border border-slate-300 rounded hover:bg-slate-50 font-semibold"
                      >
                        Reimprimir
                      </button>
                    </div>
                  </div>
                ))}
            </div>
          </div>
        </div>
      )}

      {/* Register Open / Close / X Report */}
      {showRegisterModal && activeRegister && (
        <RegisterControlModal
          register={activeRegister}
          activeSession={activeSession}
          cashMovements={cashMovements}
          exchangeRate={activeRate}
          onOpenRegister={(u, b) => onOpenRegister(activeRegister.id, u, b)}
          onCloseRegister={(u, b, n) => onCloseRegister(activeRegister.id, u, b, n)}
          onAddCashMovement={(payload) => onAddCashMovement(activeRegister.id, payload)}
          onPrintXReport={() => {
            setShowRegisterModal(false);
            setShowXReportModal(true);
          }}
          onClose={() => setShowRegisterModal(false)}
        />
      )}

      {/* Printable Receipt / X Report Modal */}
      {(printModalSale || showXReportModal) && (
        <ReceiptPrintModal
          sale={printModalSale}
          xReportData={
            showXReportModal && activeRegister
              ? {
                  registerCode: activeRegister.code,
                  cashierName: activeSession?.cashierName || user.name,
                  openedAt: activeSession?.openedAt || new Date().toISOString(),
                  salesCount: activeSession?.salesCount || 0,
                  fiscalUsd: activeSession?.totalFiscalUsd || 0,
                  noFiscalUsd: activeSession?.totalNoFiscalUsd || 0,
                  totalUsd: activeSession?.totalSalesUsd || 0,
                  exchangeRate: activeRate,
                  byMethod: activeSession?.byMethod || {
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
                  refundsUsd: cashMovements
                    .filter((movement) => movement.sessionId === activeSession?.id && movement.type === 'DEVOLUCION_CLIENTE' && movement.currency === 'USD')
                    .reduce((total, movement) => total + movement.amount, 0),
                  refundsBs: cashMovements
                    .filter((movement) => movement.sessionId === activeSession?.id && movement.type === 'DEVOLUCION_CLIENTE' && movement.currency === 'VES')
                    .reduce((total, movement) => total + movement.amount, 0),
                }
              : null
          }
          printer={activePrinter}
          settings={settings}
          onClose={() => {
            setPrintModalSale(null);
            setShowXReportModal(false);
          }}
        />
      )}
    </div>
  );
}
