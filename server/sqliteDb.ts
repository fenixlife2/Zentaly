import fs from 'fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'path';
import { fileURLToPath } from 'url';
import type { AppBootstrapData } from '../src/types.ts';
import { createInitialSeedData } from './seed.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.resolve(process.env.ZENTALY_DATA_DIR || path.resolve(PROJECT_ROOT, 'data'));
export const SQLITE_DB_PATH = path.resolve(DATA_DIR, 'zentaly-pos.sqlite');
const LEGACY_JSON_PATH = path.resolve(DATA_DIR, 'pos-database.json');

let sqliteInstance: DatabaseSync | null = null;

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function getDb(): DatabaseSync {
  if (sqliteInstance) return sqliteInstance;
  ensureDataDir();
  const db = new DatabaseSync(SQLITE_DB_PATH);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS app_meta (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS rubros (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS printers (
      id TEXT PRIMARY KEY,
      brand TEXT NOT NULL,
      is_fiscal INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS registers (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL,
      status TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      register_id TEXT NOT NULL,
      status TEXT NOT NULL,
      opened_at TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      role TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      sku TEXT,
      barcode TEXT,
      name TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS clients (
      id TEXT PRIMARY KEY,
      rif_or_cedula TEXT,
      name TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sales (
      id TEXT PRIMARY KEY,
      date TEXT,
      invoice_number TEXT,
      register_id TEXT,
      cashier_id TEXT,
      is_fiscal INTEGER NOT NULL DEFAULT 0,
      status TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS purchases (
      id TEXT PRIMARY KEY,
      date TEXT,
      invoice_number TEXT,
      is_fiscal INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS kardex (
      id TEXT PRIMARY KEY,
      date TEXT,
      product_id TEXT,
      inventory_bucket TEXT,
      type TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS z_reports (
      id TEXT PRIMARY KEY,
      z_number TEXT,
      register_id TEXT,
      issued_at TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cash_movements (
      id TEXT PRIMARY KEY,
      register_id TEXT,
      session_id TEXT,
      date TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_products_sku ON products(sku);
    CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode);
    CREATE INDEX IF NOT EXISTS idx_sales_date ON sales(date);
    CREATE INDEX IF NOT EXISTS idx_sales_register ON sales(register_id);
    CREATE INDEX IF NOT EXISTS idx_kardex_product ON kardex(product_id);
    CREATE INDEX IF NOT EXISTS idx_kardex_date ON kardex(date);
    CREATE INDEX IF NOT EXISTS idx_sessions_register ON sessions(register_id);
    CREATE INDEX IF NOT EXISTS idx_cash_movements_register ON cash_movements(register_id);
  `);
  sqliteInstance = db;
  return db;
}

function readAllJsonRows<T>(db: DatabaseSync, table: string): T[] {
  const rows = db.prepare(`SELECT data_json FROM ${table} ORDER BY sort_order ASC`).all() as Array<{ data_json: string }>;
  return rows.map((r) => JSON.parse(r.data_json) as T);
}

export function saveDatabaseToSqlite(data: AppBootstrapData): void {
  const db = getDb();
  const nowIso = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    const upsertMeta = db.prepare(
      'INSERT INTO app_meta (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at',
    );
    upsertMeta.run('settings', JSON.stringify(data.settings), nowIso);
    upsertMeta.run('rates', JSON.stringify(data.rates), nowIso);
    upsertMeta.run('schema_version', JSON.stringify({ app: 'ZENTALY POS', version: 1, engine: 'SQLite' }), nowIso);

    const replaceTable = (table: string, insertSql: string, rows: unknown[][]) => {
      db.exec(`DELETE FROM ${table}`);
      const stmt = db.prepare(insertSql);
      for (const params of rows) {
        stmt.run(...(params as Array<string | number | null>));
      }
    };

    replaceTable(
      'rubros',
      'INSERT INTO rubros (id, name, sort_order, data_json) VALUES (?, ?, ?, ?)',
      (data.rubros || []).map((r, i) => [r.id, r.name, i, JSON.stringify(r)]),
    );

    replaceTable(
      'printers',
      'INSERT INTO printers (id, brand, is_fiscal, sort_order, data_json) VALUES (?, ?, ?, ?, ?)',
      (data.printers || []).map((p, i) => [p.id, p.brand, p.isFiscal ? 1 : 0, i, JSON.stringify(p)]),
    );

    replaceTable(
      'registers',
      'INSERT INTO registers (id, code, status, sort_order, data_json) VALUES (?, ?, ?, ?, ?)',
      (data.registers || []).map((r, i) => [r.id, r.code, r.status, i, JSON.stringify(r)]),
    );

    replaceTable(
      'sessions',
      'INSERT INTO sessions (id, register_id, status, opened_at, sort_order, data_json) VALUES (?, ?, ?, ?, ?, ?)',
      (data.sessions || []).map((s, i) => [s.id, s.registerId, s.status, s.openedAt || null, i, JSON.stringify(s)]),
    );

    replaceTable(
      'users',
      'INSERT INTO users (id, username, role, active, sort_order, data_json) VALUES (?, ?, ?, ?, ?, ?)',
      (data.users || []).map((u, i) => [u.id, u.username, u.role, u.active ? 1 : 0, i, JSON.stringify(u)]),
    );

    replaceTable(
      'products',
      'INSERT INTO products (id, sku, barcode, name, active, sort_order, data_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
      (data.products || []).map((p, i) => [p.id, p.sku || null, p.barcode || null, p.name, p.active ? 1 : 0, i, JSON.stringify(p)]),
    );

    replaceTable(
      'clients',
      'INSERT INTO clients (id, rif_or_cedula, name, sort_order, data_json) VALUES (?, ?, ?, ?, ?)',
      (data.clients || []).map((c, i) => [c.id, c.rifOrCedula || null, c.name, i, JSON.stringify(c)]),
    );

    replaceTable(
      'sales',
      'INSERT INTO sales (id, date, invoice_number, register_id, cashier_id, is_fiscal, status, sort_order, data_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      (data.sales || []).map((s, i) => [
        s.id,
        s.date || null,
        s.invoiceNumber || null,
        s.registerId || null,
        s.cashierId || null,
        s.isFiscal ? 1 : 0,
        s.status || null,
        i,
        JSON.stringify(s),
      ]),
    );

    replaceTable(
      'purchases',
      'INSERT INTO purchases (id, date, invoice_number, is_fiscal, sort_order, data_json) VALUES (?, ?, ?, ?, ?, ?)',
      (data.purchases || []).map((p, i) => [p.id, p.date || null, p.invoiceNumber || null, p.isFiscal ? 1 : 0, i, JSON.stringify(p)]),
    );

    replaceTable(
      'kardex',
      'INSERT INTO kardex (id, date, product_id, inventory_bucket, type, sort_order, data_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
      (data.kardex || []).map((k, i) => [
        k.id,
        k.date || null,
        k.productId || null,
        k.inventoryBucket || null,
        k.type || null,
        i,
        JSON.stringify(k),
      ]),
    );

    replaceTable(
      'z_reports',
      'INSERT INTO z_reports (id, z_number, register_id, issued_at, sort_order, data_json) VALUES (?, ?, ?, ?, ?, ?)',
      (data.zReports || []).map((z, i) => [z.id, z.zNumber || null, z.registerId || null, z.issuedAt || null, i, JSON.stringify(z)]),
    );

    replaceTable(
      'cash_movements',
      'INSERT INTO cash_movements (id, register_id, session_id, date, sort_order, data_json) VALUES (?, ?, ?, ?, ?, ?)',
      (data.cashMovements || []).map((m, i) => [m.id, m.registerId || null, m.sessionId || null, m.date || null, i, JSON.stringify(m)]),
    );

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function saveRubroTemplatesToSqlite(rubros: AppBootstrapData['rubros']): void {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('DELETE FROM rubros');
    const stmt = db.prepare('INSERT INTO rubros (id, name, sort_order, data_json) VALUES (?, ?, ?, ?)');
    for (const [index, rubro] of (rubros || []).entries()) {
      stmt.run(rubro.id, rubro.name, index, JSON.stringify(rubro));
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function createInitialDesktopData(): AppBootstrapData {
  const initial = createInitialSeedData();
  initial.settings = {
    ...initial.settings,
    companyName: 'ZENTALY POS',
    companyRif: '',
    companyAddress: '',
    companyPhone: '',
    nextInvoiceSeq: 1,
    nextControlSeq: 1,
    nextNoFiscalSeq: 1,
    nextZSeq: 1,
    art177Checklist: {
      rifVisibleInStore: false,
      fiscalPrinterAuthorized: false,
      dailyZReportArchive: false,
      booksUpdatedMonthly: false,
      digitalBackup10Years: false,
      igtfPerceptionConfigured: false,
    },
  };
  initial.rates = {
    ...initial.rates,
    bcvUsd: 0,
    bcvEur: 0,
    referentialUsd: 0,
    updatedAt: '',
    updatedBy: '',
    history: [],
  };
  initial.printers = [];
  initial.registers = [];
  initial.sessions = [];
  initial.users = [];
  initial.products = [];
  initial.clients = [];
  initial.sales = [];
  initial.purchases = [];
  initial.kardex = [];
  initial.zReports = [];
  initial.cashMovements = [];
  return initial;
}

export function loadDatabaseFromSqlite(): AppBootstrapData {
  const db = getDb();
  const settingsRow = db.prepare('SELECT value_json FROM app_meta WHERE key = ?').get('settings') as { value_json: string } | undefined;
  const ratesRow = db.prepare('SELECT value_json FROM app_meta WHERE key = ?').get('rates') as { value_json: string } | undefined;

  if (!settingsRow || !ratesRow) {
    let initial: AppBootstrapData | null = null;
    if (fs.existsSync(LEGACY_JSON_PATH)) {
      try {
        const raw = fs.readFileSync(LEGACY_JSON_PATH, 'utf-8');
        const parsed = JSON.parse(raw) as AppBootstrapData;
        if (parsed && parsed.settings && parsed.rates && Array.isArray(parsed.users)) {
          if (!Array.isArray(parsed.cashMovements)) parsed.cashMovements = [];
          initial = parsed;
        }
      } catch {
        initial = null;
      }
    }
    if (!initial) {
      initial = process.env.ZENTALY_PRODUCTION_SETUP === 'true'
        ? createInitialDesktopData()
        : createInitialSeedData();
    }
    saveDatabaseToSqlite(initial);
    return initial;
  }

  return {
    settings: JSON.parse(settingsRow.value_json) as AppBootstrapData['settings'],
    rates: JSON.parse(ratesRow.value_json) as AppBootstrapData['rates'],
    rubros: readAllJsonRows<AppBootstrapData['rubros'][number]>(db, 'rubros'),
    printers: readAllJsonRows<AppBootstrapData['printers'][number]>(db, 'printers'),
    registers: readAllJsonRows<AppBootstrapData['registers'][number]>(db, 'registers'),
    sessions: readAllJsonRows<AppBootstrapData['sessions'][number]>(db, 'sessions'),
    users: readAllJsonRows<AppBootstrapData['users'][number]>(db, 'users'),
    products: readAllJsonRows<AppBootstrapData['products'][number]>(db, 'products'),
    clients: readAllJsonRows<AppBootstrapData['clients'][number]>(db, 'clients'),
    sales: readAllJsonRows<AppBootstrapData['sales'][number]>(db, 'sales'),
    purchases: readAllJsonRows<AppBootstrapData['purchases'][number]>(db, 'purchases'),
    kardex: readAllJsonRows<AppBootstrapData['kardex'][number]>(db, 'kardex'),
    zReports: readAllJsonRows<AppBootstrapData['zReports'][number]>(db, 'z_reports'),
    cashMovements: readAllJsonRows<AppBootstrapData['cashMovements'][number]>(db, 'cash_movements'),
  };
}

export interface SqliteDatabaseInfo {
  engine: string;
  fileName: string;
  filePath: string;
  sizeBytes: number;
  lastModified: string;
  journalMode: string;
  tableCounts: {
    products: number;
    clients: number;
    sales: number;
    purchases: number;
    kardex: number;
    zReports: number;
    users: number;
    printers: number;
    registers: number;
    sessions: number;
    cashMovements: number;
  };
}

export function getSqliteDatabaseInfo(): SqliteDatabaseInfo {
  const db = getDb();
  const stat = fs.existsSync(SQLITE_DB_PATH) ? fs.statSync(SQLITE_DB_PATH) : null;
  const walPath = `${SQLITE_DB_PATH}-wal`;
  const walSize = fs.existsSync(walPath) ? fs.statSync(walPath).size : 0;
  const countTable = (t: string): number => {
    const row = db.prepare(`SELECT COUNT(*) AS cnt FROM ${t}`).get() as { cnt: number };
    return Number(row?.cnt || 0);
  };
  const jm = db.prepare('PRAGMA journal_mode').get() as { journal_mode?: string } | undefined;

  return {
    engine: 'SQLite 3 Local (node:sqlite)',
    fileName: path.basename(SQLITE_DB_PATH),
    filePath: SQLITE_DB_PATH,
    sizeBytes: (stat?.size || 0) + walSize,
    lastModified: stat ? stat.mtime.toISOString() : new Date().toISOString(),
    journalMode: String(jm?.journal_mode || 'wal').toUpperCase(),
    tableCounts: {
      products: countTable('products'),
      clients: countTable('clients'),
      sales: countTable('sales'),
      purchases: countTable('purchases'),
      kardex: countTable('kardex'),
      zReports: countTable('z_reports'),
      users: countTable('users'),
      printers: countTable('printers'),
      registers: countTable('registers'),
      sessions: countTable('sessions'),
      cashMovements: countTable('cash_movements'),
    },
  };
}

export function createSqliteBackupBuffer(): Buffer {
  const db = getDb();
  ensureDataDir();
  const tmpBackup = path.resolve(DATA_DIR, `.backup-${Date.now()}.sqlite`);
  const escaped = tmpBackup.replace(/'/g, "''");
  try {
    db.exec(`VACUUM INTO '${escaped}'`);
    return fs.readFileSync(tmpBackup);
  } finally {
    if (fs.existsSync(tmpBackup)) {
      fs.unlinkSync(tmpBackup);
    }
  }
}

export function closeSqliteDatabase(): void {
  if (sqliteInstance) {
    try {
      sqliteInstance.close();
    } catch {
      // ignore close errors on exit
    }
    sqliteInstance = null;
  }
}
