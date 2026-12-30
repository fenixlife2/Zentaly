import { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  BarChart3,
  CloudOff,
  Coins,
  FileSpreadsheet,
  LogOut,
  MonitorCheck,
  Package,
  Printer,
  Receipt,
  RefreshCw,
  ShoppingCart,
  Sliders,
  Users,
  Wifi,
} from 'lucide-react';
import { AdminDashboard } from './components/AdminDashboard.tsx';
import { FiscalSeniatModule } from './components/FiscalSeniatModule.tsx';
import { InventoryModule } from './components/InventoryModule.tsx';
import { LoginScreen } from './components/LoginScreen.tsx';
import { PosTerminal } from './components/PosTerminal.tsx';
import { PurchasesClientsModule } from './components/PurchasesClientsModule.tsx';
import { PWAInstallButton } from './components/PWAInstallButton.tsx';
import { RegisterControlModal } from './components/RegisterControlModal.tsx';
import { SettingsModule } from './components/SettingsModule.tsx';
import {
  cacheBootstrap,
  clearCachedBootstrap,
  enqueueOfflineSale,
  getCachedBootstrap,
  getOfflineQueue,
  getSavedUser,
  posApi,
  saveOfflineQueue,
  saveUserSession,
} from './services/api.ts';
import type {
  AppBootstrapData,
  BusinessSettings,
  CashRegister,
  Client,
  ExchangeRatesState,
  PrinterConfig,
  Product,
  PurchaseRecord,
  RubroTemplate,
  SaleRecord,
  PaymentBreakdown,
  UserAccount,
} from './types.ts';

type AdminNavSection =
  | 'VENTAS_CAJAS'
  | 'INVENTARIO'
  | 'COMPRAS'
  | 'CLIENTES'
  | 'FISCAL'
  | 'FISCAL_ART177'
  | 'CONFIG_BCV'
  | 'CONFIG_PRINTERS'
  | 'CONFIG_RUBRO'
  | 'CONFIG_CAJAS'
  | 'POS';

type CashierNavSection = 'POS' | 'CLIENTES';

export default function App() {
  const [user, setUser] = useState<Omit<UserAccount, 'pin'> | null>(() => getSavedUser());
  const [data, setData] = useState<AppBootstrapData | null>(() => getCachedBootstrap());
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');

  // Navigation (admins land in Panel Administrativo; cashiers strictly stay in Cashier POS)
  const [adminSection, setAdminSection] = useState<AdminNavSection>('VENTAS_CAJAS');
  const [cashierSection, setCashierSection] = useState<CashierNavSection>('POS');

  // Offline status & queue
  const [browserOffline, setBrowserOffline] = useState(!navigator.onLine);
  const [simulatedOffline, setSimulatedOffline] = useState(false);
  const isOffline = browserOffline || simulatedOffline;
  const [offlineQueue, setOfflineQueue] = useState<SaleRecord[]>(() => getOfflineQueue());
  const [syncingQueue, setSyncingQueue] = useState(false);

  // Register control modal from dashboard
  const [controlRegId, setControlRegId] = useState<string | null>(null);

  useEffect(() => {
    const goOnline = () => setBrowserOffline(false);
    const goOffline = () => setBrowserOffline(true);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);

  const refreshBootstrap = useCallback(async (uid: string) => {
    setLoading(true);
    setLoadError('');
    try {
      const fresh = await posApi.bootstrap(uid);
      setData(fresh);
      cacheBootstrap(fresh);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'No se pudo cargar la información del servidor.';
      if (message.includes('Sesión no válida') || message.includes('Sesión vencida')) {
        saveUserSession(null);
        clearCachedBootstrap();
        setUser(null);
        setData(null);
      } else {
        const cached = getCachedBootstrap();
        if (cached) setData(cached);
        else setLoadError(message);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (user) {
      refreshBootstrap(user.id);
    }
  }, [user, refreshBootstrap]);

  const handleLogin = (loggedUser: Omit<UserAccount, 'pin'>) => {
    clearCachedBootstrap();
    saveUserSession(loggedUser);
    setUser(loggedUser);
    setAdminSection('VENTAS_CAJAS');
    setCashierSection('POS');
  };

  const handleLogout = () => {
    void posApi.logout().catch(() => undefined);
    saveUserSession(null);
    clearCachedBootstrap();
    setUser(null);
    setData(null);
  };

  const handleSyncOfflineQueue = useCallback(async () => {
    if (!user || offlineQueue.length === 0 || isOffline) return;
    setSyncingQueue(true);
    try {
      await posApi.syncOfflineSales(user.id, offlineQueue);
      saveOfflineQueue([]);
      setOfflineQueue([]);
      await refreshBootstrap(user.id);
    } finally {
      setSyncingQueue(false);
    }
  }, [user, offlineQueue, isOffline, refreshBootstrap]);

  // Auto-sync when connectivity returns
  useEffect(() => {
    if (!isOffline && offlineQueue.length > 0 && user) {
      handleSyncOfflineQueue();
    }
  }, [isOffline, offlineQueue.length, user, handleSyncOfflineQueue]);

  if (!user) {
    return <LoginScreen onLoginSuccess={handleLogin} />;
  }

  if (!data && loading) {
    return (
      <div className="min-h-screen bg-[#F1F5F9] flex items-center justify-center">
        <div className="text-sm font-semibold text-slate-600">Cargando base de datos local SQLite...</div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="min-h-screen bg-[#F1F5F9] flex flex-col items-center justify-center p-6 gap-3">
        <div className="text-sm font-semibold text-red-700">{loadError || 'Error de conexión'}</div>
        <button
          type="button"
          onClick={() => refreshBootstrap(user.id)}
          className="px-4 py-2 bg-[#EA580C] text-white text-xs font-semibold rounded-lg"
        >
          Reintentar
        </button>
      </div>
    );
  }

  const activeRubro = data.rubros.find((r) => r.id === data.settings.activeRubroId) || data.rubros[0];
  const userRegister = data.registers.find((r) => r.id === user.assignedRegisterId) || data.registers[0];
  const userPrinter = data.printers.find((p) => p.id === userRegister?.printerId) || data.printers[0];

  // Handlers
  const handleCompleteSale = async (saleInput: Omit<SaleRecord, 'id'>): Promise<SaleRecord> => {
    if (isOffline && saleInput.documentKind !== 'COTIZACION') {
      const offlineRecord: SaleRecord = {
        ...saleInput,
        id: `off-${Date.now()}`,
        offlineCreated: true,
      };
      const nextQueue = enqueueOfflineSale(offlineRecord);
      setOfflineQueue(nextQueue);
      setData((prev) => {
        if (!prev) return prev;
        const nextProducts = prev.products.map((p) => {
          const sold = offlineRecord.items.find((i) => i.productId === p.id);
          if (!sold) return p;
          return offlineRecord.isFiscal
            ? { ...p, stockFiscal: Math.max(0, p.stockFiscal - sold.baseQuantity) }
            : { ...p, stockNoFiscal: Math.max(0, p.stockNoFiscal - sold.baseQuantity) };
        });
        const nextData = { ...prev, products: nextProducts, sales: [offlineRecord, ...prev.sales] };
        cacheBootstrap(nextData);
        return nextData;
      });
      return offlineRecord;
    }

    const res = await posApi.createSale(user.id, saleInput);
    await refreshBootstrap(user.id);
    return res.sale;
  };

  const handleSaveClient = async (client: Partial<Client>): Promise<Client> => {
    const res = await posApi.saveClient(user.id, client);
    await refreshBootstrap(user.id);
    return res.client;
  };

  const handleAbonoClient = async (clientId: string, amountUsd: number) => {
    await posApi.abonoClient(user.id, clientId, amountUsd);
    await refreshBootstrap(user.id);
  };

  const handleOpenRegister = async (registerId: string, openingUsd: number, openingBs: number) => {
    await posApi.openRegister(user.id, registerId, openingUsd, openingBs);
    await refreshBootstrap(user.id);
  };

  const handleCloseRegister = async (registerId: string, countedUsd: number, countedBs: number, notes: string) => {
    await posApi.closeRegister(user.id, registerId, countedUsd, countedBs, notes);
    await refreshBootstrap(user.id);
  };

  const handleAddCashMovement = async (
    registerId: string,
    payload: {
      type: 'INGRESO_EFECTIVO' | 'RETIRO_BOVEDA' | 'GASTO_CAJA_CHICA';
      currency: 'USD' | 'VES';
      amount: number;
      reason: string;
    },
  ) => {
    await posApi.addCashMovement(user.id, registerId, payload);
    await refreshBootstrap(user.id);
  };

  const handleVoidSale = async (saleId: string) => {
    await posApi.voidSale(user.id, saleId);
    await refreshBootstrap(user.id);
  };

  const handleRefundSale = async (saleId: string, refundBreakdown: PaymentBreakdown) => {
    await posApi.refundSale(user.id, saleId, refundBreakdown);
    await refreshBootstrap(user.id);
  };

  const handleSaveProduct = async (prod: Partial<Product>): Promise<Product> => {
    const res = await posApi.saveProduct(user.id, prod);
    await refreshBootstrap(user.id);
    return res.product;
  };

  const handleDeleteProduct = async (productId: string) => {
    await posApi.deleteProduct(user.id, productId);
    await refreshBootstrap(user.id);
  };

  const handleMoveInventory = async (payload: {
    productId: string;
    movementType: 'AJUSTE_ENTRADA' | 'AJUSTE_SALIDA' | 'TRASLADO_A_FISCAL' | 'TRASLADO_A_NO_FISCAL' | 'AUTOCONSUMO' | 'RETIRO';
    inventoryBucket: 'fiscal' | 'no_fiscal';
    quantity: number;
    referenceDoc: string;
    notes?: string;
  }) => {
    await posApi.moveInventory(user.id, payload);
    await refreshBootstrap(user.id);
  };

  const handleCreatePurchase = async (purchase: Omit<PurchaseRecord, 'id' | 'createdBy'>) => {
    await posApi.createPurchase(user.id, purchase);
    await refreshBootstrap(user.id);
  };

  const handleIssueZReport = async (registerId: string) => {
    const res = await posApi.issueZReport(user.id, registerId);
    await refreshBootstrap(user.id);
    return res.zReport;
  };

  const handleUpdateRates = async (payload: {
    bcvUsd: number;
    bcvEur: number;
    referentialUsd: number;
    activeRateSource: ExchangeRatesState['activeRateSource'];
  }) => {
    await posApi.updateRates(user.id, payload);
    await refreshBootstrap(user.id);
  };

  const handleFetchLiveBcv = async () => {
    const res = await posApi.fetchLiveBcvRate(user.id);
    await refreshBootstrap(user.id);
    return {
      synced: res.synced,
      endpointUsed: res.endpointUsed,
      effectiveDate: res.effectiveDate,
      message: res.message,
    };
  };

  const handleUpdateRubroSettings = async (payload: {
    activeRubroId?: string;
    rubros?: RubroTemplate[];
    settings?: Partial<BusinessSettings>;
  }) => {
    await posApi.updateRubroSettings(user.id, payload);
    await refreshBootstrap(user.id);
  };

  const handleSavePrinter = async (printer: PrinterConfig) => {
    await posApi.savePrinter(user.id, printer);
    await refreshBootstrap(user.id);
  };

  const handleDeletePrinter = async (printerId: string) => {
    await posApi.deletePrinter(user.id, printerId);
    await refreshBootstrap(user.id);
  };

  const handleProbeNetworkPrinter = async (payload: {
    host: string;
    port: number;
    brand: PrinterConfig['brand'];
    protocol?: PrinterConfig['protocol'];
    timeoutMs?: number;
  }) => {
    return posApi.probeNetworkPrinter(user.id, payload);
  };

  const handlePrintRawNetwork = async (payload: {
    host: string;
    port: number;
    dataBase64: string;
    timeoutMs?: number;
  }) => {
    return posApi.printRawNetworkPrinter(user.id, payload);
  };

  const handleSaveRegister = async (reg: Partial<CashRegister>) => {
    await posApi.saveRegister(user.id, reg);
    await refreshBootstrap(user.id);
  };

  const handleSaveUser = async (u: Partial<UserAccount>) => {
    await posApi.saveUser(user.id, u);
    await refreshBootstrap(user.id);
  };

  const isAdmin = user.role === 'admin';
  const showAdminSidebar = isAdmin && adminSection !== 'POS';
  const controlReg = data.registers.find((r) => r.id === controlRegId);
  const controlSession = data.sessions.find((s) => s.id === controlReg?.currentSessionId);

  const adminSidebarGroups: {
    heading: string;
    items: { id: AdminNavSection; label: string; icon: typeof BarChart3 }[];
  }[] = [
    {
      heading: 'Operaciones y Control',
      items: [
        { id: 'VENTAS_CAJAS', label: 'Panel de Ventas y Cajas', icon: BarChart3 },
        { id: 'INVENTARIO', label: 'Inventario Dual y Kardex', icon: Package },
        { id: 'COMPRAS', label: 'Compras a Proveedores', icon: Receipt },
        { id: 'CLIENTES', label: 'Clientes Multi-Moneda', icon: Users },
      ],
    },
    {
      heading: 'Fiscal SENIAT',
      items: [
        { id: 'FISCAL', label: 'Libros, Z/X, IVA e ISLR', icon: FileSpreadsheet },
        { id: 'FISCAL_ART177', label: 'Planillas Art. 177 (ISLR)', icon: FileSpreadsheet },
      ],
    },
    {
      heading: 'Configuración de Sistema',
      items: [
        { id: 'CONFIG_BCV', label: 'Tasas BCV / Multi-Moneda', icon: Coins },
        { id: 'CONFIG_PRINTERS', label: 'Impresoras Fiscales / ESC', icon: Printer },
        { id: 'CONFIG_RUBRO', label: 'Rubros y Form. Dinámicos', icon: Sliders },
        { id: 'CONFIG_CAJAS', label: 'Cajas y Usuarios / Roles', icon: MonitorCheck },
      ],
    },
  ];

  const renderSettingsInitialTab = () => {
    if (adminSection === 'CONFIG_BCV') return 'BCV' as const;
    if (adminSection === 'CONFIG_PRINTERS') return 'PRINTERS' as const;
    if (adminSection === 'CONFIG_CAJAS') return 'CAJAS_USERS' as const;
    return 'RUBRO' as const;
  };

  const isPosView = (!isAdmin && cashierSection === 'POS') || (isAdmin && adminSection === 'POS');

  return (
    <div className={`${isPosView ? 'h-dvh overflow-hidden' : 'min-h-screen'} flex flex-col bg-[#F1F5F9]`}>
      {/* Dark Top Navigation Bar */}
      <header className={`bg-[#26323E] text-white px-3 sm:px-4 ${isPosView ? 'py-1.5' : 'py-2'} border-b border-slate-700 flex items-center justify-between gap-2 sm:gap-3 shrink-0`}>
        {/* Zone 1: Horizontal Brand Logo + Active Register & Printer */}
        <div className="flex items-center gap-2.5 min-w-0 shrink-0">
          <div className="h-8 sm:h-9 px-2 py-0.5 rounded-md bg-black border border-amber-500/35 flex items-center justify-center shrink-0">
            <img
              src="/brand/zentaly-pos-horizontal.png"
              alt="ZENTALY POS"
              className="h-full w-auto object-contain block"
            />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <span className="text-xs text-slate-300 whitespace-nowrap hidden sm:inline">
                {isAdmin && adminSection !== 'POS'
                  ? `Panel Administrativo · ${user.name}`
                  : `${userRegister?.code} · ${user.name}`}
              </span>
              <button
                type="button"
                onClick={() => setSimulatedOffline((v) => !v)}
                className={`px-2 py-0.5 rounded text-[10px] font-bold tracking-wide whitespace-nowrap transition-colors ${
                  isOffline ? 'bg-amber-600 text-white' : 'bg-[#16A34A] text-white'
                }`}
                title="Clic para alternar modo Offline / Online"
              >
                {isOffline
                  ? `MODO OFFLINE (${offlineQueue.length} en cola)`
                  : `ONLINE · ${userPrinter?.isFiscal ? 'IMPRESORA FISCAL' : 'IMPRESORA TICKET'} LISTA`}
              </button>
            </div>
          </div>
        </div>

        {/* Zone 2: Role-Scoped Top Actions */}
        <nav className="flex items-center gap-2 overflow-x-auto">
          {isAdmin ? (
            adminSection === 'POS' ? (
              <button
                type="button"
                onClick={() => setAdminSection('VENTAS_CAJAS')}
                className="px-3.5 py-1.5 bg-slate-700 hover:bg-slate-600 text-white text-xs font-semibold rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Volver al Panel Administrativo</span>
              </button>
            ) : (
              <div className="flex items-center gap-2">
                <span className="hidden md:inline text-xs text-slate-300 whitespace-nowrap">
                  Tasa BCV: <strong className="font-mono-num text-white">{data.rates.bcvUsd.toFixed(2)} Bs/$</strong>
                </span>
                <button
                  type="button"
                  onClick={() => setAdminSection('POS')}
                  className="px-3.5 py-1.5 bg-[#EA580C] hover:bg-[#C2410C] text-white text-xs font-bold rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <ShoppingCart className="w-3.5 h-3.5" />
                  <span>Abrir Caja Rápida POS</span>
                </button>
              </div>
            )
          ) : (
            /* Cashier strictly sees ONLY Cashier POS & Client lookup */
            <>
              {[
                { id: 'POS', label: 'Terminal de Caja' },
                { id: 'CLIENTES', label: 'Clientes' },
              ].map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setCashierSection(item.id as CashierNavSection)}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    cashierSection === item.id
                      ? 'bg-[#EA580C] text-white'
                      : 'text-slate-300 hover:text-white hover:bg-slate-700/70'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </>
          )}
        </nav>

        {/* Zone 3: Install + Offline Sync + Session Action */}
        <div className="flex items-center gap-2 shrink-0">
          <PWAInstallButton />
          {offlineQueue.length > 0 && !isOffline && (
            <button
              type="button"
              disabled={syncingQueue}
              onClick={handleSyncOfflineQueue}
              className="px-2.5 py-1.5 bg-amber-500 hover:bg-amber-600 text-slate-900 text-xs font-bold rounded-md flex items-center gap-1 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncingQueue ? 'animate-spin' : ''}`} />
              <span>Sincronizar ({offlineQueue.length})</span>
            </button>
          )}
          <span className="hidden xl:inline-flex items-center gap-1 text-[11px] text-slate-300 whitespace-nowrap">
            {isOffline ? <CloudOff className="w-3.5 h-3.5 text-amber-400" /> : <Wifi className="w-3.5 h-3.5 text-emerald-400" />}
            <span>{isAdmin ? 'Administrador' : 'Cajero'}</span>
          </span>
          <button
            type="button"
            onClick={handleLogout}
            className="px-2.5 py-1.5 bg-slate-700 hover:bg-slate-600 text-slate-100 text-xs font-medium rounded-md flex items-center gap-1.5 whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Salir</span>
          </button>
        </div>
      </header>

      {/* Body Wrapper (Admin Sidebar + Content OR Fullscreen POS / Cashier Layout) */}
      <div className={`flex-1 flex flex-col lg:flex-row min-h-0 ${isPosView ? 'overflow-hidden' : ''}`}>
        {showAdminSidebar && (
          <aside className="lg:w-56 xl:w-60 2xl:w-64 bg-[#1E293B] text-slate-200 border-b lg:border-b-0 lg:border-r border-slate-700 shrink-0 flex flex-col">
            <div className="px-3 pt-3 pb-3 border-b border-slate-700/80 hidden lg:block">
              <div className="mb-2.5 rounded-md overflow-hidden bg-black border border-amber-500/25 p-1.5">
                <img
                  src="/assets/aistudio/file_000000005d64822fa8b69e7a9ffe0031_8ae44ccd.png"
                  alt="ZENTALY POS — Punto de Venta Configurable"
                  className="w-full h-auto object-contain block"
                />
              </div>
              <div className="text-[11px] font-bold uppercase tracking-wider text-amber-400">
                Panel Administrativo
              </div>
              <div className="text-xs font-semibold text-white truncate mt-0.5">{data.settings.companyName}</div>
              <div className="font-mono-num text-[11px] text-slate-400">{data.settings.companyRif}</div>
            </div>

            <div className="p-2.5 lg:p-3 flex lg:flex-col gap-1 lg:gap-4 overflow-x-auto lg:overflow-y-auto flex-1">
              {adminSidebarGroups.map((group) => (
                <div key={group.heading} className="flex lg:flex-col gap-1 shrink-0">
                  <div className="hidden lg:block px-2.5 pb-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    {group.heading}
                  </div>
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    const active = adminSection === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setAdminSection(item.id)}
                        className={`flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap text-left ${
                          active
                            ? 'bg-[#EA580C] text-white'
                            : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                        }`}
                      >
                        <Icon className="w-4 h-4 shrink-0" />
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>

            <div className="p-3 border-t border-slate-700/80 hidden lg:block">
              <button
                type="button"
                onClick={() => setAdminSection('POS')}
                className="w-full py-2.5 px-3 bg-slate-800 hover:bg-slate-700 border border-slate-600 text-white text-xs font-bold rounded-lg flex items-center justify-center gap-2"
              >
                <ShoppingCart className="w-4 h-4 text-[#EA580C]" />
                <span>Ir a Caja Rápida POS</span>
              </button>
            </div>
          </aside>
        )}

        {/* Main Content Area (Strictly guarded by role) */}
        <main className={`flex-1 flex flex-col min-w-0 ${isPosView ? 'min-h-0 overflow-hidden' : ''}`}>
          {(!isAdmin && cashierSection === 'POS') || (isAdmin && adminSection === 'POS') ? (
            <PosTerminal
              user={user}
              settings={data.settings}
              rates={data.rates}
              products={data.products}
              clients={data.clients}
              registers={data.registers}
              sessions={data.sessions}
              printers={data.printers}
              cashMovements={data.cashMovements || []}
              sales={data.sales}
              isOffline={isOffline}
              onCompleteSale={handleCompleteSale}
              onSaveClient={handleSaveClient}
              onOpenRegister={handleOpenRegister}
              onCloseRegister={handleCloseRegister}
              onAddCashMovement={handleAddCashMovement}
            />
          ) : (!isAdmin && cashierSection === 'CLIENTES') || (isAdmin && adminSection === 'CLIENTES') ? (
            <PurchasesClientsModule
              mode="CLIENTS"
              settings={data.settings}
              clients={data.clients}
              purchases={data.purchases}
              products={data.products}
              rates={data.rates}
              onSaveClient={handleSaveClient}
              onAbonoClient={handleAbonoClient}
              onCreatePurchase={handleCreatePurchase}
            />
          ) : isAdmin && adminSection === 'VENTAS_CAJAS' ? (
            <AdminDashboard
              settings={data.settings}
              rates={data.rates}
              registers={data.registers}
              sessions={data.sessions}
              sales={data.sales}
              products={data.products}
              printers={data.printers}
              cashMovements={data.cashMovements || []}
              onVoidSale={handleVoidSale}
              onRefundSale={handleRefundSale}
              onOpenRegisterControl={(regId) => setControlRegId(regId)}
            />
          ) : isAdmin && adminSection === 'INVENTARIO' ? (
            <InventoryModule
              products={data.products}
              kardex={data.kardex}
              activeRubro={activeRubro}
              rates={data.rates}
              onSaveProduct={handleSaveProduct}
              onDeleteProduct={handleDeleteProduct}
              onMoveInventory={handleMoveInventory}
            />
          ) : isAdmin && adminSection === 'COMPRAS' ? (
            <PurchasesClientsModule
              mode="PURCHASES"
              settings={data.settings}
              clients={data.clients}
              purchases={data.purchases}
              products={data.products}
              rates={data.rates}
              onSaveClient={handleSaveClient}
              onAbonoClient={handleAbonoClient}
              onCreatePurchase={handleCreatePurchase}
            />
          ) : isAdmin && (adminSection === 'FISCAL' || adminSection === 'FISCAL_ART177') ? (
            <FiscalSeniatModule
              key={adminSection}
              initialTab={adminSection === 'FISCAL_ART177' ? 'ART_177' : 'VENTAS'}
              settings={data.settings}
              rates={data.rates}
              sales={data.sales}
              purchases={data.purchases}
              products={data.products}
              kardex={data.kardex}
              zReports={data.zReports}
              registers={data.registers}
              sessions={data.sessions}
              printers={data.printers}
              onIssueZReport={handleIssueZReport}
              onUpdateChecklist={(checklist) =>
                handleUpdateRubroSettings({ settings: { art177Checklist: checklist } })
              }
              onRecordArt177Movement={handleMoveInventory}
            />
          ) : isAdmin &&
            (adminSection === 'CONFIG_BCV' ||
              adminSection === 'CONFIG_PRINTERS' ||
              adminSection === 'CONFIG_RUBRO' ||
              adminSection === 'CONFIG_CAJAS') ? (
            <SettingsModule
              key={adminSection}
              userId={user.id}
              initialTab={renderSettingsInitialTab()}
              settings={data.settings}
              rubros={data.rubros}
              rates={data.rates}
              printers={data.printers}
              registers={data.registers}
              users={data.users}
              onUpdateRates={handleUpdateRates}
              onFetchLiveBcv={handleFetchLiveBcv}
              onUpdateRubroSettings={handleUpdateRubroSettings}
              onSavePrinter={handleSavePrinter}
              onDeletePrinter={handleDeletePrinter}
              onProbeNetworkPrinter={handleProbeNetworkPrinter}
              onPrintRawNetwork={handlePrintRawNetwork}
              onSaveRegister={handleSaveRegister}
              onSaveUser={handleSaveUser}
            />
          ) : null}
        </main>
      </div>

      {controlReg && (
        <RegisterControlModal
          register={controlReg}
          activeSession={controlSession}
          cashMovements={(data.cashMovements || []).filter((m) => m.registerId === controlReg.id)}
          exchangeRate={data.rates.bcvUsd}
          onOpenRegister={(u, b) => handleOpenRegister(controlReg.id, u, b)}
          onCloseRegister={(u, b, n) => handleCloseRegister(controlReg.id, u, b, n)}
          onAddCashMovement={(payload) => handleAddCashMovement(controlReg.id, payload)}
          onPrintXReport={() => setControlRegId(null)}
          onClose={() => setControlRegId(null)}
        />
      )}
    </div>
  );
}
