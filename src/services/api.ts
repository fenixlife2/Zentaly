import type {
  AppBootstrapData,
  Client,
  ExchangeRatesState,
  PrinterConfig,
  Product,
  PurchaseRecord,
  PaymentBreakdown,
  RubroTemplate,
  SaleRecord,
  UserAccount,
  ZReport,
} from '../types.ts';

const OFFLINE_QUEUE_KEY = 'zentaly_pos_offline_sales_queue_v1';
const CACHED_BOOTSTRAP_KEY = 'zentaly_pos_cached_bootstrap_v1';
const AUTH_SESSION_KEY = 'zentaly_pos_active_user_v1';
const AUTH_TOKEN_KEY = 'zentaly_pos_bearer_token_v1';

export function getSavedUser(): Omit<UserAccount, 'pin'> | null {
  try {
    const raw = localStorage.getItem(AUTH_SESSION_KEY);
    const token = localStorage.getItem(AUTH_TOKEN_KEY);
    return raw && token ? (JSON.parse(raw) as Omit<UserAccount, 'pin'>) : null;
  } catch {
    return null;
  }
}

export function saveUserSession(user: Omit<UserAccount, 'pin'> | null): void {
  if (!user) {
    localStorage.removeItem(AUTH_SESSION_KEY);
    localStorage.removeItem(AUTH_TOKEN_KEY);
    return;
  }
  localStorage.setItem(AUTH_SESSION_KEY, JSON.stringify(user));
}

export function getOfflineQueue(): SaleRecord[] {
  try {
    const raw = localStorage.getItem(OFFLINE_QUEUE_KEY);
    return raw ? (JSON.parse(raw) as SaleRecord[]) : [];
  } catch {
    return [];
  }
}

export function saveOfflineQueue(queue: SaleRecord[]): void {
  localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(queue));
}

export function enqueueOfflineSale(sale: SaleRecord): SaleRecord[] {
  const queue = getOfflineQueue();
  const next = [sale, ...queue];
  saveOfflineQueue(next);
  return next;
}

export function cacheBootstrap(data: AppBootstrapData): void {
  try {
    localStorage.setItem(CACHED_BOOTSTRAP_KEY, JSON.stringify(data));
  } catch {
    // ignore storage full
  }
}

export function clearCachedBootstrap(): void {
  localStorage.removeItem(CACHED_BOOTSTRAP_KEY);
}

export function getCachedBootstrap(): AppBootstrapData | null {
  try {
    const raw = localStorage.getItem(CACHED_BOOTSTRAP_KEY);
    return raw ? (JSON.parse(raw) as AppBootstrapData) : null;
  } catch {
    return null;
  }
}

async function apiFetch<T>(url: string, options: RequestInit = {}, userId?: string): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  };
  const token = localStorage.getItem(AUTH_TOKEN_KEY);
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(url, { ...options, headers });
  if (!res.ok) {
    let msg = `Error HTTP ${res.status}`;
    try {
      const errBody = (await res.json()) as { error?: string };
      if (errBody.error) msg = errBody.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  return (await res.json()) as T;
}

export const posApi = {
  getPublicUsers: () => apiFetch<{ users: Omit<UserAccount, 'pin'>[]; companyName: string; setupRequired: boolean; setupAllowed: boolean }>('/api/auth/users'),
  setupInitialAdmin: async (name: string, username: string, pin: string) => {
    const result = await apiFetch<{ user: Omit<UserAccount, 'pin'>; token: string }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ name, username, pin }),
    });
    localStorage.setItem(AUTH_TOKEN_KEY, result.token);
    return result;
  },
  login: async (username: string, pin: string) => {
    const result = await apiFetch<{ user: Omit<UserAccount, 'pin'>; token: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, pin }),
    });
    localStorage.setItem(AUTH_TOKEN_KEY, result.token);
    return result;
  },
  logout: () => apiFetch<void>('/api/auth/logout', { method: 'POST' }),
  bootstrap: (userId: string) => apiFetch<AppBootstrapData>('/api/bootstrap', {}, userId),
  createSale: (userId: string, sale: Omit<SaleRecord, 'id'>) =>
    apiFetch<{ sale: SaleRecord }>('/api/sales', { method: 'POST', body: JSON.stringify(sale) }, userId),
  syncOfflineSales: (userId: string, sales: SaleRecord[]) =>
    apiFetch<{ synced: SaleRecord[] }>('/api/sales/sync-offline', { method: 'POST', body: JSON.stringify({ sales }) }, userId),
  voidSale: (userId: string, saleId: string) =>
    apiFetch<{ sale: SaleRecord }>(`/api/sales/${saleId}/void`, { method: 'POST' }, userId),
  refundSale: (userId: string, saleId: string, refundBreakdown: PaymentBreakdown) =>
    apiFetch<{ sale: SaleRecord; movements: AppBootstrapData['cashMovements'] }>(
      `/api/sales/${saleId}/refund`,
      { method: 'POST', body: JSON.stringify({ refundBreakdown }) },
      userId,
    ),
  saveClient: (userId: string, client: Partial<Client>) =>
    apiFetch<{ client: Client }>('/api/clients', { method: 'POST', body: JSON.stringify(client) }, userId),
  abonoClient: (userId: string, clientId: string, amountUsd: number) =>
    apiFetch<{ client: Client }>(`/api/clients/${clientId}/abono`, { method: 'POST', body: JSON.stringify({ amountUsd }) }, userId),
  openRegister: (userId: string, registerId: string, openingUsd: number, openingBs: number) =>
    apiFetch<{ register: AppBootstrapData['registers'][number]; session: AppBootstrapData['sessions'][number] }>(
      `/api/registers/${registerId}/open`,
      { method: 'POST', body: JSON.stringify({ openingUsd, openingBs }) },
      userId,
    ),
  closeRegister: (userId: string, registerId: string, countedUsd: number, countedBs: number, notes?: string) =>
    apiFetch<{ register: AppBootstrapData['registers'][number]; session: AppBootstrapData['sessions'][number] }>(
      `/api/registers/${registerId}/close`,
      { method: 'POST', body: JSON.stringify({ countedUsd, countedBs, notes }) },
      userId,
    ),
  addCashMovement: (
    userId: string,
    registerId: string,
    payload: { type: 'INGRESO_EFECTIVO' | 'RETIRO_BOVEDA' | 'GASTO_CAJA_CHICA'; currency: 'USD' | 'VES'; amount: number; reason: string },
  ) => apiFetch<{ movement: AppBootstrapData['cashMovements'][number] }>(`/api/registers/${registerId}/movement`, { method: 'POST', body: JSON.stringify(payload) }, userId),
  issueZReport: (userId: string, registerId: string) =>
    apiFetch<{ zReport: ZReport }>('/api/reports/z', { method: 'POST', body: JSON.stringify({ registerId }) }, userId),
  saveProduct: (userId: string, product: Partial<Product>) =>
    apiFetch<{ product: Product }>('/api/products', { method: 'POST', body: JSON.stringify(product) }, userId),
  deleteProduct: (userId: string, productId: string) =>
    apiFetch<{ ok: boolean }>(`/api/products/${productId}`, { method: 'DELETE' }, userId),
  moveInventory: (
    userId: string,
    payload: {
      productId: string;
      movementType: 'AJUSTE_ENTRADA' | 'AJUSTE_SALIDA' | 'TRASLADO_A_FISCAL' | 'TRASLADO_A_NO_FISCAL' | 'AUTOCONSUMO' | 'RETIRO';
      inventoryBucket: 'fiscal' | 'no_fiscal';
      quantity: number;
      referenceDoc: string;
      notes?: string;
    },
  ) =>
    apiFetch<{ product: Product; kardex: AppBootstrapData['kardex'] }>(
      '/api/inventory/move',
      { method: 'POST', body: JSON.stringify(payload) },
      userId,
    ),
  createPurchase: (userId: string, purchase: Omit<PurchaseRecord, 'id' | 'createdBy'>) =>
    apiFetch<{ purchase: PurchaseRecord }>('/api/purchases', { method: 'POST', body: JSON.stringify(purchase) }, userId),
  updateRates: (
    userId: string,
    payload: {
      bcvUsd: number;
      bcvEur: number;
      referentialUsd: number;
      activeRateSource: ExchangeRatesState['activeRateSource'];
    },
  ) => apiFetch<{ rates: ExchangeRatesState }>('/api/rates', { method: 'POST', body: JSON.stringify(payload) }, userId),
  fetchLiveBcvRate: (userId: string) =>
    apiFetch<{
      rates: ExchangeRatesState;
      synced: boolean;
      endpointUsed?: string;
      effectiveDate?: string;
      message?: string;
    }>('/api/rates/fetch-bcv', { method: 'POST' }, userId),
  updateRubroSettings: (
    userId: string,
    payload: {
      activeRubroId?: string;
      rubros?: RubroTemplate[];
      settings?: Partial<AppBootstrapData['settings']>;
    },
  ) =>
    apiFetch<{ settings: AppBootstrapData['settings']; rubros: RubroTemplate[] }>(
      '/api/settings/rubro',
      { method: 'POST', body: JSON.stringify(payload) },
      userId,
    ),
  savePrinter: (userId: string, printer: PrinterConfig) =>
    apiFetch<{ printers: PrinterConfig[] }>('/api/printers', { method: 'POST', body: JSON.stringify(printer) }, userId),
  deletePrinter: (userId: string, printerId: string) =>
    apiFetch<{ printers: PrinterConfig[] }>(`/api/printers/${printerId}`, { method: 'DELETE' }, userId),
  probeNetworkPrinter: (
    userId: string,
    payload: {
      host: string;
      port: number;
      brand: PrinterConfig['brand'];
      protocol?: PrinterConfig['protocol'];
      timeoutMs?: number;
    },
  ) =>
    apiFetch<{
      ok: boolean;
      connected: boolean;
      hasResponse: boolean;
      responseHex?: string;
      responseAscii?: string;
      detectedSerial?: string;
      errorCode?: string;
      message: string;
      logs: string[];
    }>('/api/printers/probe', { method: 'POST', body: JSON.stringify(payload) }, userId),
  printRawNetworkPrinter: (
    userId: string,
    payload: { host: string; port: number; dataBase64: string; timeoutMs?: number },
  ) =>
    apiFetch<{ ok: boolean; message: string }>(
      '/api/printers/print-raw',
      { method: 'POST', body: JSON.stringify(payload) },
      userId,
    ),
  saveRegister: (userId: string, register: Partial<AppBootstrapData['registers'][number]>) =>
    apiFetch<{ registers: AppBootstrapData['registers'] }>('/api/registers', { method: 'POST', body: JSON.stringify(register) }, userId),
  saveUser: (userId: string, user: Partial<UserAccount>) =>
    apiFetch<{ users: UserAccount[] }>('/api/users', { method: 'POST', body: JSON.stringify(user) }, userId),
  getDatabaseInfo: (userId: string) =>
    apiFetch<{
      engine: string;
      fileName: string;
      filePath: string;
      sizeBytes: number;
      lastModified: string;
      journalMode: string;
      tableCounts: Record<string, number>;
    }>('/api/system/database-info', {}, userId),
  downloadSqliteBackup: async (userId: string) => {
    const token = localStorage.getItem(AUTH_TOKEN_KEY);
    const res = await fetch('/api/system/backup-sqlite', { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (!res.ok) throw new Error('No se pudo descargar el respaldo SQLite.');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `zentaly-pos-backup-${new Date().toISOString().slice(0, 10)}.sqlite`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
};
