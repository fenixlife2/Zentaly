import express from 'express';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import fs from 'fs';
import net from 'net';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { createInitialSeedData } from './server/seed.ts';
import {
  closeSqliteDatabase,
  createSqliteBackupBuffer,
  getSqliteDatabaseInfo,
  loadDatabaseFromSqlite,
  saveDatabaseToSqlite,
  SQLITE_DB_PATH,
} from './server/sqliteDb.ts';
import {
  bytesToHex,
  bytesToPrintableAscii,
  getCatalogEntry,
  getProbeFramesForProtocol,
  parseFiscalSerialFromBytes,
} from './src/utils/printerCatalog.ts';
import { roundOfficial } from './src/utils/formatters.ts';
import type {
  AppBootstrapData,
  KardexMovement,
  PrinterBrand,
  PrinterProtocol,
  Product,
  PurchaseRecord,
  SaleRecord,
  UserAccount,
  ZReport,
} from './src/types.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
void createInitialSeedData;

function saveDatabase(data: AppBootstrapData) {
  saveDatabaseToSqlite(data);
}

let db: AppBootstrapData = loadDatabaseFromSqlite();

const activeSessions = new Map<string, { userId: string; expiresAt: number }>();
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

function getBearerToken(req: express.Request): string | undefined {
  const header = req.header('authorization') || '';
  const match = /^Bearer ([A-Za-z0-9_-]{40,})$/.exec(header);
  return match?.[1];
}

function getRequestUser(req: express.Request): UserAccount | undefined {
  const token = getBearerToken(req);
  if (!token) return undefined;
  const session = activeSessions.get(token);
  if (!session) return undefined;
  if (session.expiresAt <= Date.now()) {
    activeSessions.delete(token);
    return undefined;
  }
  return db.users.find((u) => u.id === session.userId && u.active);
}

function requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
  const user = getRequestUser(req);
  if (!user) {
    res.status(401).json({ error: 'Sesión no válida o vencida. Inicie sesión nuevamente.' });
    return;
  }
  next();
}

function requireAdmin(req: express.Request, res: express.Response, next: express.NextFunction) {
  const user = getRequestUser(req);
  if (!user) {
    res.status(401).json({ error: 'Sesión no válida.' });
    return;
  }
  if (user.role !== 'admin') {
    res.status(403).json({ error: 'Acceso denegado: Se requiere rol de Administrador.' });
    return;
  }
  next();
}

function verifyAndUpgradePin(user: UserAccount, suppliedPin: string): boolean {
  const stored = String(user.pin || '');
  if (stored.startsWith('scrypt

function applySaleToDb(saleInput: Omit<SaleRecord, 'id'> & { id?: string }, actor: UserAccount): SaleRecord {
  const nowIso = new Date().toISOString();
  const isFiscal = saleInput.isFiscal && saleInput.documentKind === 'FACTURA_FISCAL';
  const isQuote = saleInput.documentKind === 'COTIZACION';

  if (!saleInput || !Array.isArray(saleInput.items) || saleInput.items.length === 0) {
    throw Object.assign(new Error('La venta debe contener al menos un producto.'), { statusCode: 400 });
  }
  if (!['FACTURA_FISCAL', 'NOTA_ENTREGA_NO_FISCAL', 'NOTA_CREDITO', 'COTIZACION'].includes(saleInput.documentKind)) {
    throw Object.assign(new Error('Tipo de documento inválido.'), { statusCode: 400 });
  }
  const register = db.registers.find((r) => r.id === saleInput.registerId);
  if (!register) throw Object.assign(new Error('Caja no encontrada.'), { statusCode: 400 });
  if (actor.role === 'cashier' && actor.assignedRegisterId && actor.assignedRegisterId !== register.id) {
    throw Object.assign(new Error('No puede registrar ventas en otra caja.'), { statusCode: 403 });
  }
  const requiredByProduct = new Map<string, number>();
  for (const item of saleInput.items) {
    if (!item.productId || !Number.isFinite(item.baseQuantity) || item.baseQuantity <= 0) {
      throw Object.assign(new Error('Producto o cantidad inválida en la venta.'), { statusCode: 400 });
    }
    const product = db.products.find((p) => p.id === item.productId && p.active);
    if (!product) throw Object.assign(new Error('Uno de los productos no existe o está inactivo.'), { statusCode: 400 });
    requiredByProduct.set(item.productId, (requiredByProduct.get(item.productId) || 0) + item.baseQuantity);
  }
  if (!isQuote && saleInput.status === 'COMPLETADA') {
    for (const [productId, required] of requiredByProduct) {
      const product = db.products.find((p) => p.id === productId)!;
      const available = isFiscal ? product.stockFiscal : product.stockNoFiscal;
      if (!Number.isFinite(available) || available < required) {
        throw Object.assign(new Error(`Inventario insuficiente para ${product.name}. Disponible: ${available}.`), { statusCode: 409 });
      }
    }
  }
  const payment = saleInput.paymentBreakdown;
  if (!payment || Object.values(payment).some((amount) => !Number.isFinite(amount) || amount < 0)) {
    throw Object.assign(new Error('Desglose de pago inválido.'), { statusCode: 400 });
  }
  if (!Number.isFinite(saleInput.totalUsd) || saleInput.totalUsd < 0) {
    throw Object.assign(new Error('Total de venta inválido.'), { statusCode: 400 });
  }

  let invoiceNumber = saleInput.invoiceNumber;
  let controlNumber = saleInput.controlNumber;

  if (!isQuote) {
    if (isFiscal) {
      const seq = db.settings.nextInvoiceSeq++;
      const ctrl = db.settings.nextControlSeq++;
      invoiceNumber = `F-${String(seq).padStart(8, '0')}`;
      controlNumber = `00-${String(ctrl).padStart(8, '0')}`;
    } else if (saleInput.documentKind === 'NOTA_ENTREGA_NO_FISCAL') {
      const seq = db.settings.nextNoFiscalSeq++;
      invoiceNumber = `NE-${String(seq).padStart(8, '0')}`;
      controlNumber = 'NO-FISCAL';
    }
  }

  const savedSale: SaleRecord = {
    ...saleInput,
    cashierId: actor.id,
    cashierName: actor.name,
    id: saleInput.id || `sale-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    invoiceNumber,
    controlNumber,
    syncedAt: saleInput.offlineCreated ? nowIso : undefined,
  };

  if (!isQuote && savedSale.status === 'COMPLETADA') {
    // Deduct stock & record Kardex
    for (const item of savedSale.items) {
      const prod = db.products.find((p) => p.id === item.productId);
      if (!prod) continue;
      const bucket = isFiscal ? 'fiscal' : 'no_fiscal';
      const prevBal = isFiscal ? prod.stockFiscal : prod.stockNoFiscal;
      const newBal = Number((prevBal - item.baseQuantity).toFixed(4));
      if (isFiscal) {
        prod.stockFiscal = newBal;
      } else {
        prod.stockNoFiscal = newBal;
      }
      prod.updatedAt = nowIso;

      const movement: KardexMovement = {
        id: `kdx-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        date: savedSale.date || nowIso,
        productId: prod.id,
        productSku: prod.sku,
        productName: prod.name,
        inventoryBucket: bucket,
        type: isFiscal ? 'VENTA_FISCAL' : 'VENTA_NO_FISCAL',
        referenceDoc: savedSale.invoiceNumber,
        qtyIn: 0,
        qtyOut: item.baseQuantity,
        previousBalance: prevBal,
        newBalance: newBal,
        unitCostUsd: prod.costUsd,
        userId: actor.id,
        userName: actor.name,
        registerId: savedSale.registerId,
        notes: savedSale.offlineCreated ? 'Sincronizado desde facturación offline' : undefined,
      };
      db.kardex.unshift(movement);
    }

    // Update Client credit balance if payment includes CREDITO
    if (savedSale.paymentBreakdown.creditoUsd > 0) {
      const cli = db.clients.find((c) => c.id === savedSale.clientId);
      if (cli) {
        cli.balanceUsd = roundOfficial(cli.balanceUsd + savedSale.paymentBreakdown.creditoUsd, 2);
        cli.balanceVes = roundOfficial(cli.balanceUsd * savedSale.exchangeRateUsed, 2);
      }
    }

    // Update open register session totals
    const register = db.registers.find((r) => r.id === savedSale.registerId);
    if (register?.currentSessionId) {
      const session = db.sessions.find((s) => s.id === register.currentSessionId && s.status === 'ABIERTA');
      if (session) {
        session.salesCount += 1;
        session.totalSalesUsd = roundOfficial(session.totalSalesUsd + savedSale.totalUsd, 2);
        if (isFiscal) {
          session.totalFiscalUsd = roundOfficial(session.totalFiscalUsd + savedSale.totalUsd, 2);
        } else {
          session.totalNoFiscalUsd = roundOfficial(session.totalNoFiscalUsd + savedSale.totalUsd, 2);
        }
        session.byMethod.efectivoUsd = roundOfficial(session.byMethod.efectivoUsd + savedSale.paymentBreakdown.efectivoUsd, 2);
        session.byMethod.efectivoBs = roundOfficial(session.byMethod.efectivoBs + savedSale.paymentBreakdown.efectivoBs, 2);
        session.byMethod.puntoDebitoBs = roundOfficial(session.byMethod.puntoDebitoBs + savedSale.paymentBreakdown.puntoDebitoBs, 2);
        session.byMethod.pagoMovilBs = roundOfficial(session.byMethod.pagoMovilBs + savedSale.paymentBreakdown.pagoMovilBs, 2);
        session.byMethod.zelleUsd = roundOfficial(session.byMethod.zelleUsd + savedSale.paymentBreakdown.zelleUsd, 2);
        session.byMethod.creditoUsd = roundOfficial(session.byMethod.creditoUsd + savedSale.paymentBreakdown.creditoUsd, 2);
        session.expectedUsd = roundOfficial(session.expectedUsd + savedSale.paymentBreakdown.efectivoUsd, 2);
        session.expectedBs = roundOfficial(session.expectedBs + savedSale.paymentBreakdown.efectivoBs, 2);
      }
    }
  }

  db.sales.unshift(savedSale);
  return savedSale;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '4mb' }));

  // Public user list (without PIN) for login selector
  app.get('/api/auth/users', (_req, res) => {
    const publicUsers = db.users
      .filter((u) => u.active)
      .map(({ pin: _pin, ...rest }) => rest);
    res.json({ users: publicUsers, companyName: db.settings.companyName });
  });

  app.post('/api/auth/login', (req, res) => {
    const { username, pin } = req.body as { username?: string; pin?: string };
    const cleanUsername = String(username || '').trim().toLowerCase();
    const cleanPin = String(pin || '').trim();
    if (!cleanUsername || !cleanPin || cleanPin.length > 128) {
      res.status(400).json({ error: 'Ingrese usuario y PIN válidos.' });
      return;
    }
    const found = db.users.find((u) => u.active && u.username.toLowerCase() === cleanUsername);
    if (!found || !verifyAndUpgradePin(found, cleanPin)) {
      res.status(401).json({ error: 'Usuario o PIN incorrecto.' });
      return;
    }
    const token = randomBytes(32).toString('base64url');
    activeSessions.set(token, { userId: found.id, expiresAt: Date.now() + SESSION_TTL_MS });
    const { pin: _pin, ...safeUser } = found;
    res.json({ user: safeUser, token, expiresIn: SESSION_TTL_MS });
  });

  app.post('/api/auth/logout', (req, res) => {
    const token = getBearerToken(req);
    if (token) activeSessions.delete(token);
    res.status(204).end();
  });

  // Bootstrap scoped by user role (cashier does not receive admin-only accounting books or other users' PINs)
  app.get('/api/bootstrap', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const safeUsers = db.users.map(({ pin: _pin, ...rest }) => ({ ...rest, pin: '' }));
    if (user.role === 'cashier') {
      const ownRegisterId = user.assignedRegisterId;
      res.json({
        settings: db.settings,
        rubros: db.rubros,
        rates: db.rates,
        printers: db.printers,
        registers: db.registers,
        sessions: db.sessions.filter((s) => !ownRegisterId || s.registerId === ownRegisterId),
        users: safeUsers.filter((u) => u.id === user.id),
        products: db.products.filter((p) => p.active),
        clients: db.clients,
        sales: db.sales.filter((s) => s.cashierId === user.id || s.registerId === ownRegisterId).slice(0, 60),
        purchases: [],
        kardex: [],
        zReports: [],
        cashMovements: (db.cashMovements || []).filter((m) => !ownRegisterId || m.registerId === ownRegisterId),
      });
      return;
    }
    res.json({
      ...db,
      cashMovements: db.cashMovements || [],
      users: safeUsers,
    });
  });

  // Record a sale (POS checkout / Quote)
  app.post('/api/sales', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    try {
      const payload = req.body as Omit<SaleRecord, 'id'>;
      const saved = applySaleToDb(payload, user);
      saveDatabase(db);
      res.json({ sale: saved });
    } catch (err) {
      const error = err as Error & { statusCode?: number };
      res.status(error.statusCode || 400).json({ error: error.message || 'No se pudo registrar la venta.' });
    }
  });

  // Sync offline sales batch
  app.post('/api/sales/sync-offline', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const { sales } = req.body as { sales: Omit<SaleRecord, 'id'>[] };
    if (!Array.isArray(sales)) {
      res.status(400).json({ error: 'Formato inválido de cola offline.' });
      return;
    }
    const synced: SaleRecord[] = [];
    for (const s of sales) {
      synced.push(applySaleToDb({ ...s, offlineCreated: true }, user));
    }
    saveDatabase(db);
    res.json({ synced });
  });

  // Void sale / Nota de Crédito
  app.post('/api/sales/:id/void', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const sale = db.sales.find((s) => s.id === req.params.id);
    if (!sale) {
      res.status(404).json({ error: 'Documento no encontrado.' });
      return;
    }
    if (sale.status === 'ANULADA') {
      res.status(400).json({ error: 'El documento ya se encuentra anulado.' });
      return;
    }
    if (user.role === 'cashier' && (sale.cashierId !== user.id || (user.assignedRegisterId && sale.registerId !== user.assignedRegisterId))) {
      res.status(403).json({ error: 'Solo puede anular sus propios documentos de la caja asignada.' });
      return;
    }
    sale.status = 'ANULADA';
    const nowIso = new Date().toISOString();
    for (const item of sale.items) {
      const prod = db.products.find((p) => p.id === item.productId);
      if (!prod) continue;
      const prevBal = sale.isFiscal ? prod.stockFiscal : prod.stockNoFiscal;
      const newBal = Number((prevBal + item.baseQuantity).toFixed(4));
      if (sale.isFiscal) prod.stockFiscal = newBal;
      else prod.stockNoFiscal = newBal;
      db.kardex.unshift({
        id: `kdx-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        date: nowIso,
        productId: prod.id,
        productSku: prod.sku,
        productName: prod.name,
        inventoryBucket: sale.isFiscal ? 'fiscal' : 'no_fiscal',
        type: 'DEVOLUCION',
        referenceDoc: `NC-${sale.invoiceNumber}`,
        qtyIn: item.baseQuantity,
        qtyOut: 0,
        previousBalance: prevBal,
        newBalance: newBal,
        unitCostUsd: prod.costUsd,
        userId: user.id,
        userName: user.name,
        registerId: sale.registerId,
        notes: 'Anulación / Nota de Crédito',
      });
    }
    saveDatabase(db);
    res.json({ sale });
  });

  // Clients (Cashier & Admin can register/update clients for billing)
  app.post('/api/clients', requireAuth, (req, res) => {
    const clientData = req.body as Omit<ClientPayload, 'id'> & { id?: string };
    const nowIso = new Date().toISOString();
    if (clientData.id) {
      const idx = db.clients.findIndex((c) => c.id === clientData.id);
      if (idx >= 0) {
        db.clients[idx] = { ...db.clients[idx], ...clientData } as typeof db.clients[number];
        saveDatabase(db);
        res.json({ client: db.clients[idx] });
        return;
      }
    }
    const newClient = {
      id: `cli-${Date.now()}`,
      rifOrCedula: clientData.rifOrCedula || 'V-00.000.000',
      name: clientData.name || 'Cliente Nuevo',
      tier: clientData.tier || 'Detal',
      discountPercent: Number(clientData.discountPercent || 0),
      phone: clientData.phone || '',
      address: clientData.address || '',
      email: clientData.email || '',
      creditLimitUsd: Number(clientData.creditLimitUsd || 0),
      balanceUsd: Number(clientData.balanceUsd || 0),
      balanceVes: Number(clientData.balanceVes || 0),
      createdAt: nowIso,
    };
    db.clients.push(newClient);
    saveDatabase(db);
    res.json({ client: newClient });
  });

  app.post('/api/clients/:id/abono', requireAuth, (req, res) => {
    const cli = db.clients.find((c) => c.id === req.params.id);
    if (!cli) {
      res.status(404).json({ error: 'Cliente no encontrado.' });
      return;
    }
    const { amountUsd } = req.body as { amountUsd: number };
    const amount = Number(amountUsd);
    if (!Number.isFinite(amount) || amount <= 0 || amount > cli.balanceUsd) {
      res.status(400).json({ error: 'El abono debe ser positivo y no puede superar el saldo pendiente.' });
      return;
    }
    cli.balanceUsd = roundOfficial(cli.balanceUsd - amount, 2);
    cli.balanceVes = roundOfficial(cli.balanceUsd * db.rates.bcvUsd, 2);
    saveDatabase(db);
    res.json({ client: cli });
  });

  // Cash Register Open & Close (Authorized Cashier for own register or Admin for any)
  app.post('/api/registers/:id/open', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const reg = db.registers.find((r) => r.id === req.params.id);
    if (!reg) {
      res.status(404).json({ error: 'Caja no encontrada.' });
      return;
    }
    if (user.role === 'cashier' && user.assignedRegisterId && user.assignedRegisterId !== reg.id) {
      res.status(403).json({ error: 'No tiene permisos para abrir otra caja.' });
      return;
    }
    const { openingUsd, openingBs } = req.body as { openingUsd: number; openingBs: number };
    const nowIso = new Date().toISOString();
    const sessionId = `sess-${Date.now()}`;
    reg.status = 'ABIERTA';
    reg.currentCashierId = user.id;
    reg.currentCashierName = user.name;
    reg.openedAt = nowIso;
    reg.openingUsd = Number(openingUsd || 0);
    reg.openingBs = Number(openingBs || 0);
    reg.currentSessionId = sessionId;

    const session = {
      id: sessionId,
      registerId: reg.id,
      registerCode: reg.code,
      cashierId: user.id,
      cashierName: user.name,
      openedAt: nowIso,
      openingUsd: reg.openingUsd,
      openingBs: reg.openingBs,
      expectedUsd: reg.openingUsd,
      expectedBs: reg.openingBs,
      salesCount: 0,
      totalSalesUsd: 0,
      totalFiscalUsd: 0,
      totalNoFiscalUsd: 0,
      byMethod: {
        efectivoUsd: 0,
        efectivoBs: 0,
        puntoDebitoBs: 0,
        pagoMovilBs: 0,
        zelleUsd: 0,
        creditoUsd: 0,
      },
      status: 'ABIERTA' as const,
    };
    db.sessions.unshift(session);
    saveDatabase(db);
    res.json({ register: reg, session });
  });

  app.post('/api/registers/:id/close', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const reg = db.registers.find((r) => r.id === req.params.id);
    if (!reg) {
      res.status(404).json({ error: 'Caja no encontrada.' });
      return;
    }
    if (user.role === 'cashier' && user.assignedRegisterId && user.assignedRegisterId !== reg.id) {
      res.status(403).json({ error: 'No tiene permisos para cerrar otra caja.' });
      return;
    }
    const { countedUsd, countedBs, notes } = req.body as { countedUsd: number; countedBs: number; notes?: string };
    const session = db.sessions.find((s) => s.id === reg.currentSessionId);
    const nowIso = new Date().toISOString();
    if (session) {
      session.closedAt = nowIso;
      session.countedUsd = Number(countedUsd || 0);
      session.countedBs = Number(countedBs || 0);
      session.differenceUsd = roundOfficial(session.countedUsd - session.expectedUsd, 2);
      session.differenceBs = roundOfficial(session.countedBs - session.expectedBs, 2);
      session.status = 'CERRADA';
      session.notes = notes;
    }
    reg.status = 'CERRADA';
    reg.currentSessionId = undefined;
    reg.currentCashierId = undefined;
    reg.currentCashierName = undefined;
    saveDatabase(db);
    res.json({ register: reg, session });
  });

  // Cash Drawer Movement (Ingreso / Retiro Boveda / Gasto Caja Chica)
  app.post('/api/registers/:id/movement', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const reg = db.registers.find((r) => r.id === req.params.id);
    if (!reg) {
      res.status(404).json({ error: 'Caja no encontrada.' });
      return;
    }
    if (user.role === 'cashier' && user.assignedRegisterId && user.assignedRegisterId !== reg.id) {
      res.status(403).json({ error: 'No tiene permisos para operar otra caja.' });
      return;
    }
    const { type, currency, amount, reason } = req.body as {
      type: 'INGRESO_EFECTIVO' | 'RETIRO_BOVEDA' | 'GASTO_CAJA_CHICA';
      currency: 'USD' | 'VES';
      amount: number;
      reason: string;
    };
    const amt = Math.max(0, Number(amount || 0));
    const movement = {
      id: `cm-${Date.now()}`,
      registerId: reg.id,
      registerCode: reg.code,
      sessionId: reg.currentSessionId,
      date: new Date().toISOString(),
      type,
      currency,
      amount: amt,
      reason: reason || 'Movimiento de caja',
      userId: user.id,
      userName: user.name,
    };
    if (!db.cashMovements) db.cashMovements = [];
    db.cashMovements.unshift(movement);

    if (reg.currentSessionId) {
      const session = db.sessions.find((s) => s.id === reg.currentSessionId && s.status === 'ABIERTA');
      if (session) {
        const delta = type === 'INGRESO_EFECTIVO' ? amt : -amt;
        if (currency === 'USD') {
          session.expectedUsd = roundOfficial(session.expectedUsd + delta, 2);
        } else {
          session.expectedBs = roundOfficial(session.expectedBs + delta, 2);
        }
      }
    }
    saveDatabase(db);
    res.json({ movement });
  });

  // Issue Fiscal Z Report (Admin only)
  app.post('/api/reports/z', requireAdmin, (req, res) => {
    const user = getRequestUser(req)!;
    const { registerId } = req.body as { registerId: string };
    const reg = db.registers.find((r) => r.id === registerId);
    if (!reg) {
      res.status(404).json({ error: 'Caja no encontrada.' });
      return;
    }
    const printer = db.printers.find((p) => p.id === reg.printerId);
    const todayPrefix = new Date().toISOString().slice(0, 10);
    const fiscalSales = db.sales.filter(
      (s) =>
        s.registerId === reg.id &&
        s.isFiscal &&
        s.documentKind === 'FACTURA_FISCAL' &&
        !s.zReportNumber &&
        s.date.slice(0, 10) <= todayPrefix,
    );

    const zNum = `Z-${String(db.settings.nextZSeq++).padStart(4, '0')}`;
    const rate = db.rates.bcvUsd;
    const exemptUsd = fiscalSales.reduce((acc, s) => acc + (s.status === 'COMPLETADA' ? s.exemptBaseUsd : 0), 0);
    const base16Usd = fiscalSales.reduce((acc, s) => acc + (s.status === 'COMPLETADA' ? s.taxableBase16Usd : 0), 0);
    const iva16Usd = fiscalSales.reduce((acc, s) => acc + (s.status === 'COMPLETADA' ? s.iva16Usd : 0), 0);
    const igtf3Usd = fiscalSales.reduce((acc, s) => acc + (s.status === 'COMPLETADA' ? s.igtf3Usd : 0), 0);
    const totalUsd = fiscalSales.reduce((acc, s) => acc + (s.status === 'COMPLETADA' ? s.totalUsd : 0), 0);
    const creditNotesCount = fiscalSales.filter((s) => s.status === 'ANULADA').length;

    for (const s of fiscalSales) {
      s.zReportNumber = zNum;
    }

    const sortedInvoices = [...fiscalSales].sort((a, b) => a.invoiceNumber.localeCompare(b.invoiceNumber));
    const zReport: ZReport = {
      id: `z-${Date.now()}`,
      zNumber: zNum,
      registerId: reg.id,
      registerCode: reg.code,
      printerModel: printer?.brandLabel || 'Impresora Fiscal',
      printerSerial: printer?.serialNumber || 'N/A',
      issuedAt: new Date().toISOString(),
      issuedBy: user.name,
      firstInvoice: sortedInvoices[0]?.invoiceNumber || 'SIN MOVIMIENTO',
      lastInvoice: sortedInvoices[sortedInvoices.length - 1]?.invoiceNumber || 'SIN MOVIMIENTO',
      invoicesCount: fiscalSales.length,
      creditNotesCount,
      exemptSalesBs: roundOfficial(exemptUsd * rate, 2),
      taxableBase16Bs: roundOfficial(base16Usd * rate, 2),
      iva16Bs: roundOfficial(iva16Usd * rate, 2),
      igtf3Bs: roundOfficial(igtf3Usd * rate, 2),
      totalSalesBs: roundOfficial(totalUsd * rate, 2),
      totalSalesUsd: roundOfficial(totalUsd, 2),
      exchangeRateUsed: rate,
    };

    db.zReports.unshift(zReport);
    saveDatabase(db);
    res.json({ zReport });
  });

  // Products CRUD (Admin only)
  app.post('/api/products', requireAdmin, (req, res) => {
    const p = req.body as Product;
    const nowIso = new Date().toISOString();
    const existingIdx = db.products.findIndex((item) => item.id === p.id);
    if (existingIdx >= 0) {
      db.products[existingIdx] = { ...p, updatedAt: nowIso };
      saveDatabase(db);
      res.json({ product: db.products[existingIdx] });
      return;
    }
    const created: Product = {
      ...p,
      id: p.id || `prod-${Date.now()}`,
      active: true,
      updatedAt: nowIso,
    };
    db.products.unshift(created);
    saveDatabase(db);
    res.json({ product: created });
  });

  app.delete('/api/products/:id', requireAdmin, (req, res) => {
    const prod = db.products.find((p) => p.id === req.params.id);
    if (!prod) {
      res.status(404).json({ error: 'Producto no encontrado.' });
      return;
    }
    prod.active = false;
    saveDatabase(db);
    res.json({ ok: true });
  });

  // Inventory Movements & Dual Stock Transfers (Admin only)
  app.post('/api/inventory/move', requireAdmin, (req, res) => {
    const user = getRequestUser(req)!;
    const {
      productId,
      movementType,
      inventoryBucket,
      quantity,
      referenceDoc,
      notes,
    } = req.body as {
      productId: string;
      movementType: 'AJUSTE_ENTRADA' | 'AJUSTE_SALIDA' | 'TRASLADO_A_FISCAL' | 'TRASLADO_A_NO_FISCAL' | 'AUTOCONSUMO' | 'RETIRO';
      inventoryBucket: 'fiscal' | 'no_fiscal';
      quantity: number;
      referenceDoc: string;
      notes?: string;
    };

    const prod = db.products.find((p) => p.id === productId);
    if (!prod) {
      res.status(404).json({ error: 'Producto no encontrado.' });
      return;
    }

    const qty = Math.max(0, Number(quantity || 0));
    const nowIso = new Date().toISOString();

    if (movementType === 'TRASLADO_A_FISCAL') {
      const prevNoFiscal = prod.stockNoFiscal;
      const prevFiscal = prod.stockFiscal;
      const actualMove = Math.min(qty, prevNoFiscal);
      prod.stockNoFiscal = Number((prevNoFiscal - actualMove).toFixed(4));
      prod.stockFiscal = Number((prevFiscal + actualMove).toFixed(4));
      db.kardex.unshift(
        {
          id: `kdx-${Date.now()}-a`,
          date: nowIso,
          productId: prod.id,
          productSku: prod.sku,
          productName: prod.name,
          inventoryBucket: 'no_fiscal',
          type: 'TRASLADO_A_FISCAL',
          referenceDoc: referenceDoc || 'TRASLADO-INT',
          qtyIn: 0,
          qtyOut: actualMove,
          previousBalance: prevNoFiscal,
          newBalance: prod.stockNoFiscal,
          unitCostUsd: prod.costUsd,
          userId: user.id,
          userName: user.name,
          notes: notes || 'Traslado de No Fiscal a Fiscal',
        },
        {
          id: `kdx-${Date.now()}-b`,
          date: nowIso,
          productId: prod.id,
          productSku: prod.sku,
          productName: prod.name,
          inventoryBucket: 'fiscal',
          type: 'TRASLADO_A_FISCAL',
          referenceDoc: referenceDoc || 'TRASLADO-INT',
          qtyIn: actualMove,
          qtyOut: 0,
          previousBalance: prevFiscal,
          newBalance: prod.stockFiscal,
          unitCostUsd: prod.costUsd,
          userId: user.id,
          userName: user.name,
          notes: notes || 'Ingreso por traslado desde No Fiscal',
        },
      );
    } else if (movementType === 'TRASLADO_A_NO_FISCAL') {
      const prevFiscal = prod.stockFiscal;
      const prevNoFiscal = prod.stockNoFiscal;
      const actualMove = Math.min(qty, prevFiscal);
      prod.stockFiscal = Number((prevFiscal - actualMove).toFixed(4));
      prod.stockNoFiscal = Number((prevNoFiscal + actualMove).toFixed(4));
      db.kardex.unshift(
        {
          id: `kdx-${Date.now()}-a`,
          date: nowIso,
          productId: prod.id,
          productSku: prod.sku,
          productName: prod.name,
          inventoryBucket: 'fiscal',
          type: 'TRASLADO_A_NO_FISCAL',
          referenceDoc: referenceDoc || 'TRASLADO-INT',
          qtyIn: 0,
          qtyOut: actualMove,
          previousBalance: prevFiscal,
          newBalance: prod.stockFiscal,
          unitCostUsd: prod.costUsd,
          userId: user.id,
          userName: user.name,
          notes: notes || 'Traslado de Fiscal a No Fiscal',
        },
        {
          id: `kdx-${Date.now()}-b`,
          date: nowIso,
          productId: prod.id,
          productSku: prod.sku,
          productName: prod.name,
          inventoryBucket: 'no_fiscal',
          type: 'TRASLADO_A_NO_FISCAL',
          referenceDoc: referenceDoc || 'TRASLADO-INT',
          qtyIn: actualMove,
          qtyOut: 0,
          previousBalance: prevNoFiscal,
          newBalance: prod.stockNoFiscal,
          unitCostUsd: prod.costUsd,
          userId: user.id,
          userName: user.name,
          notes: notes || 'Ingreso por traslado desde Fiscal',
        },
      );
    } else {
      const prev = inventoryBucket === 'fiscal' ? prod.stockFiscal : prod.stockNoFiscal;
      const next =
        movementType === 'AJUSTE_ENTRADA'
          ? Number((prev + qty).toFixed(4))
          : Math.max(0, Number((prev - qty).toFixed(4)));
      if (inventoryBucket === 'fiscal') prod.stockFiscal = next;
      else prod.stockNoFiscal = next;
      db.kardex.unshift({
        id: `kdx-${Date.now()}`,
        date: nowIso,
        productId: prod.id,
        productSku: prod.sku,
        productName: prod.name,
        inventoryBucket,
        type: movementType,
        referenceDoc: referenceDoc || 'AJUSTE-INV',
        qtyIn: movementType === 'AJUSTE_ENTRADA' ? qty : 0,
        qtyOut: movementType === 'AJUSTE_ENTRADA' ? 0 : qty,
        previousBalance: prev,
        newBalance: next,
        unitCostUsd: prod.costUsd,
        userId: user.id,
        userName: user.name,
        notes,
      });
    }

    prod.updatedAt = nowIso;
    saveDatabase(db);
    res.json({ product: prod, kardex: db.kardex.slice(0, 120) });
  });

  // Purchases (Libro de Compras + Stock & Kardex entry) - Admin only
  app.post('/api/purchases', requireAdmin, (req, res) => {
    const user = getRequestUser(req)!;
    const input = req.body as Omit<PurchaseRecord, 'id' | 'createdBy'>;
    const nowIso = new Date().toISOString();
    const purchase: PurchaseRecord = {
      ...input,
      id: `pur-${Date.now()}`,
      createdBy: user.name,
    };

    for (const item of purchase.items) {
      const prod = db.products.find((p) => p.id === item.productId);
      if (!prod) continue;
      const prevBal = purchase.isFiscal ? prod.stockFiscal : prod.stockNoFiscal;
      const newBal = Number((prevBal + item.quantity).toFixed(4));
      if (purchase.isFiscal) prod.stockFiscal = newBal;
      else prod.stockNoFiscal = newBal;
      prod.costUsd = item.unitCostUsd;
      prod.updatedAt = nowIso;

      db.kardex.unshift({
        id: `kdx-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        date: purchase.date || nowIso,
        productId: prod.id,
        productSku: prod.sku,
        productName: prod.name,
        inventoryBucket: purchase.isFiscal ? 'fiscal' : 'no_fiscal',
        type: purchase.isFiscal ? 'COMPRA_FISCAL' : 'COMPRA_NO_FISCAL',
        referenceDoc: `FAC-COMP ${purchase.invoiceNumber}`,
        qtyIn: item.quantity,
        qtyOut: 0,
        previousBalance: prevBal,
        newBalance: newBal,
        unitCostUsd: item.unitCostUsd,
        userId: user.id,
        userName: user.name,
        notes: purchase.supplierName,
      });
    }

    db.purchases.unshift(purchase);
    saveDatabase(db);
    res.json({ purchase });
  });

  // BCV & Exchange Rates (Admin only)
  app.post('/api/rates', requireAdmin, (req, res) => {
    const user = getRequestUser(req)!;
    const { bcvUsd, bcvEur, referentialUsd, activeRateSource } = req.body as {
      bcvUsd: number;
      bcvEur: number;
      referentialUsd: number;
      activeRateSource: 'BCV_USD' | 'BCV_EUR' | 'REFERENCIAL';
    };
    const nowIso = new Date().toISOString();
    const roundedUsd = roundOfficial(Number(bcvUsd), 2);
    const roundedEur = roundOfficial(Number(bcvEur), 2);
    const roundedRef = roundOfficial(Number(referentialUsd), 2);
    db.rates.bcvUsd = roundedUsd;
    db.rates.bcvEur = roundedEur;
    db.rates.referentialUsd = roundedRef;
    db.rates.rawBcvUsd = undefined;
    db.rates.rawBcvEur = undefined;
    db.rates.apiSourceUrl = undefined;
    db.rates.activeRateSource = activeRateSource || db.rates.activeRateSource;
    db.rates.updatedAt = nowIso;
    db.rates.updatedBy = user.name;
    db.rates.history.unshift({
      date: nowIso,
      bcvUsd: db.rates.bcvUsd,
      bcvEur: db.rates.bcvEur,
      referentialUsd: db.rates.referentialUsd,
      source: 'Actualización Manual Admin (Redondeo oficial)',
    });
    saveDatabase(db);
    res.json({ rates: db.rates });
  });

  app.post('/api/rates/fetch-bcv', requireAdmin, async (req, res) => {
    const user = getRequestUser(req)!;
    const candidateEndpoints = [
      'https://bcv.today/api/rate.json',
      'https://bcv.today/api/v1/rate.json',
    ];

    let payload: {
      USD?: number;
      EUR?: number;
      effective_date?: string;
      date?: string;
      updated_at?: string;
    } | null = null;
    let endpointUsed = '';

    for (const url of candidateEndpoints) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      try {
        const response = await fetch(url, {
          signal: controller.signal,
          headers: { Accept: 'application/json' },
        });
        clearTimeout(timer);
        if (!response.ok) continue;
        const contentType = response.headers.get('content-type') || '';
        if (!contentType.toLowerCase().includes('json')) continue;
        const json = (await response.json()) as {
          USD?: number;
          EUR?: number;
          effective_date?: string;
          date?: string;
          updated_at?: string;
        };
        if (typeof json.USD === 'number' && Number.isFinite(json.USD) && json.USD > 0) {
          payload = json;
          endpointUsed = url;
          break;
        }
      } catch {
        clearTimeout(timer);
      }
    }

    const nowIso = new Date().toISOString();
    if (payload && typeof payload.USD === 'number') {
      const rawUsd = roundOfficial(payload.USD, 4);
      const roundedUsd = roundOfficial(payload.USD, 2);
      const hasRealEur =
        typeof payload.EUR === 'number' && Number.isFinite(payload.EUR) && payload.EUR > 0;
      const rawEur = hasRealEur ? roundOfficial(payload.EUR!, 4) : db.rates.rawBcvEur;
      const roundedEur = hasRealEur ? roundOfficial(payload.EUR!, 2) : db.rates.bcvEur;
      const effectiveDate = payload.effective_date || payload.date || nowIso.slice(0, 10);

      db.rates.bcvUsd = roundedUsd;
      db.rates.bcvEur = roundedEur;
      db.rates.rawBcvUsd = rawUsd;
      db.rates.rawBcvEur = rawEur;
      db.rates.effectiveDate = effectiveDate;
      db.rates.apiSourceUrl = endpointUsed;
      db.rates.updatedAt = payload.updated_at || nowIso;
      db.rates.updatedBy = `${user.name} (bcv.today)`;
      db.rates.history.unshift({
        date: nowIso,
        bcvUsd: db.rates.bcvUsd,
        bcvEur: db.rates.bcvEur,
        referentialUsd: db.rates.referentialUsd,
        source: `bcv.today (${endpointUsed === 'https://bcv.today/api/v1/rate.json' ? 'API v1' : 'API'}) · Valor ${effectiveDate}`,
      });
      saveDatabase(db);
      res.json({
        rates: db.rates,
        synced: true,
        endpointUsed,
        effectiveDate,
        message: `Tasa sincronizada con ${endpointUsed} (fecha valor ${effectiveDate}) y redondeo matemático oficial.`,
      });
      return;
    }

    res.json({
      rates: db.rates,
      synced: false,
      message:
        'No fue posible conectar con https://bcv.today/api/rate.json ni con el endpoint oficial v1; se mantiene la tasa local vigente.',
    });
  });

  // Dynamic Rubro & Settings (Admin only)
  app.post('/api/settings/rubro', requireAdmin, (req, res) => {
    const { activeRubroId, rubros, settings } = req.body as {
      activeRubroId?: string;
      rubros?: AppBootstrapData['rubros'];
      settings?: Partial<AppBootstrapData['settings']>;
    };
    if (activeRubroId) db.settings.activeRubroId = activeRubroId;
    if (rubros) db.rubros = rubros;
    if (settings) db.settings = { ...db.settings, ...settings };
    saveDatabase(db);
    res.json({ settings: db.settings, rubros: db.rubros });
  });

  // Printers & Registers (Admin only)
  app.post('/api/printers', requireAdmin, (req, res) => {
    const printer = req.body as AppBootstrapData['printers'][number];
    const idx = db.printers.findIndex((p) => p.id === printer.id);
    if (idx >= 0) db.printers[idx] = printer;
    else db.printers.push({ ...printer, id: printer.id || `prt-${Date.now()}` });
    saveDatabase(db);
    res.json({ printers: db.printers });
  });

  app.delete('/api/printers/:id', requireAdmin, (req, res) => {
    const { id } = req.params;
    const before = db.printers.length;
    db.printers = db.printers.filter((p) => p.id !== id);
    if (db.printers.length === before) {
      res.status(404).json({ error: 'Impresora no encontrada.' });
      return;
    }
    saveDatabase(db);
    res.json({ printers: db.printers });
  });

  app.post('/api/printers/probe', requireAdmin, async (req, res) => {
    const body = req.body as {
      host?: string;
      port?: number;
      brand?: PrinterBrand;
      protocol?: PrinterProtocol;
      timeoutMs?: number;
    };

    const rawHost = String(body.host || '').trim();
    // Strict validation: only valid IPv4/IPv6/hostname, no schemes/spaces/slashes
    const isValidHost =
      /^[a-zA-Z0-9.-]{1,253}$/.test(rawHost) || /^[a-fA-F0-9:]{2,45}$/.test(rawHost);
    if (!rawHost || !isValidHost || rawHost.startsWith('-')) {
      res.status(400).json({
        ok: false,
        connected: false,
        errorCode: 'INVALID_HOST',
        message: 'Dirección IP o nombre de host inválido. Use una IP local (ej. 192.168.1.50).',
        logs: ['Host rechazado por validación de formato.'],
      });
      return;
    }

    const catalogEntry = body.brand ? getCatalogEntry(body.brand) : undefined;
    const protocol: PrinterProtocol = body.protocol || catalogEntry?.protocol || 'ESCPOS';
    const portNum = Number(body.port || catalogEntry?.defaultTcpPort || 9100);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      res.status(400).json({
        ok: false,
        connected: false,
        errorCode: 'INVALID_PORT',
        message: 'Puerto TCP inválido. Debe estar entre 1 y 65535 (ej. 9100 o 1600).',
        logs: ['Puerto TCP fuera de rango permitido.'],
      });
      return;
    }

    const timeoutMs = Math.min(Math.max(Number(body.timeoutMs) || 2500, 800), 4500);
    const logs: string[] = [];
    const stamp = () => new Date().toLocaleTimeString('es-VE', { hour12: false });
    const pushLog = (m: string) => logs.push(`[${stamp()}] ${m}`);

    pushLog(`Iniciando socket TCP real hacia ${rawHost}:${portNum} (protocolo ${protocol}, timeout ${timeoutMs}ms)...`);

    const frames = getProbeFramesForProtocol(protocol);

    const probeResult = await new Promise<{
      ok: boolean;
      connected: boolean;
      hasResponse: boolean;
      responseHex?: string;
      responseAscii?: string;
      detectedSerial?: string;
      errorCode?: string;
      message: string;
    }>((resolve) => {
      const socket = new net.Socket();
      const receivedChunks: Buffer[] = [];
      let settled = false;
      let collectTimer: ReturnType<typeof setTimeout> | undefined;

      const finish = (payload: {
        ok: boolean;
        connected: boolean;
        hasResponse: boolean;
        responseHex?: string;
        responseAscii?: string;
        detectedSerial?: string;
        errorCode?: string;
        message: string;
      }) => {
        if (settled) return;
        settled = true;
        if (collectTimer) clearTimeout(collectTimer);
        socket.removeAllListeners();
        try {
          socket.destroy();
        } catch {
          // ignore
        }
        resolve(payload);
      };

      socket.setTimeout(timeoutMs);

      socket.on('connect', () => {
        pushLog(`Conexión TCP establecida con ${rawHost}:${portNum}.`);
        for (const f of frames) {
          pushLog(`Enviando ${f.label}: ${bytesToHex(f.bytes)}`);
          socket.write(Buffer.from(f.bytes));
        }
        // Wait up to 1600ms for real response bytes from the printer
        collectTimer = setTimeout(() => {
          const merged = Buffer.concat(receivedChunks);
          if (merged.length > 0) {
            const arr = new Uint8Array(merged);
            const hex = bytesToHex(arr);
            const ascii = bytesToPrintableAscii(arr);
            const detectedSerial = parseFiscalSerialFromBytes(arr, protocol);
            pushLog(`Respuesta real recibida (${arr.length} bytes): ${hex}`);
            if (detectedSerial) {
              pushLog(`Serial fiscal detectado automáticamente: ${detectedSerial}`);
            }
            finish({
              ok: true,
              connected: true,
              hasResponse: true,
              responseHex: hex,
              responseAscii: ascii,
              detectedSerial,
              message: detectedSerial
                ? `Conexión TCP exitosa e impresora respondió (${arr.length} bytes). Serial detectado: ${detectedSerial}.`
                : protocol === 'ESCPOS'
                ? `Conexión TCP exitosa con impresora térmica ESC/POS (${arr.length} bytes recibidos).`
                : `Conexión TCP exitosa (${arr.length} bytes), pero no se encontró serial fiscal legible. Ingréselo manualmente.`,
            });
          } else {
            pushLog('Puerto TCP abierto, pero la impresora no envió bytes de respuesta dentro de 1.6s.');
            finish({
              ok: true,
              connected: true,
              hasResponse: false,
              message:
                protocol === 'ESCPOS'
                  ? `Puerto TCP ${rawHost}:${portNum} abierto y accesible (muchas térmicas LAN aceptan impresión sin responder a DLE EOT por socket).`
                  : `Puerto TCP ${rawHost}:${portNum} abierto, pero no respondió trama fiscal. Verifique si requiere spooler/driver local o cargue el serial manualmente.`,
            });
          }
        }, 1600);
      });

      socket.on('data', (chunk: Buffer) => {
        receivedChunks.push(chunk);
      });

      socket.on('timeout', () => {
        pushLog(`Tiempo de espera agotado al conectar con ${rawHost}:${portNum}.`);
        finish({
          ok: false,
          connected: false,
          hasResponse: false,
          errorCode: 'ETIMEDOUT',
          message: `No hubo respuesta en ${rawHost}:${portNum} (tiempo agotado). Verifique que la impresora esté encendida, en la misma red que el servidor y sin firewall bloqueando el puerto.`,
        });
      });

      socket.on('error', (err: NodeJS.ErrnoException) => {
        const code = err.code || 'SOCKET_ERROR';
        pushLog(`Error de socket TCP (${code}): ${err.message}`);
        let friendly = `No se pudo conectar a ${rawHost}:${portNum} (${err.message}).`;
        if (code === 'ECONNREFUSED') {
          friendly = `Conexión rechazada por ${rawHost}:${portNum}. El puerto no está escuchando o la impresora no tiene servicio TCP activo.`;
        } else if (code === 'ENOTFOUND') {
          friendly = `No se encontró el host "${rawHost}". Verifique la dirección IP ingresada.`;
        } else if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
          friendly = `La dirección ${rawHost} no es alcanzable desde este servidor. Recuerde que un servidor en la nube no ve IPs privadas LAN (192.168.x.x) sin VPN/túnel; para equipos locales USB/COM use WebSerial en Chrome/Edge.`;
        }
        finish({
          ok: false,
          connected: false,
          hasResponse: false,
          errorCode: code,
          message: friendly,
        });
      });

      socket.connect(portNum, rawHost);
    });

    res.json({ ...probeResult, logs });
  });

  app.post('/api/printers/print-raw', requireAuth, async (req, res) => {
    const body = req.body as {
      host?: string;
      port?: number;
      dataBase64?: string;
      timeoutMs?: number;
    };

    const rawHost = String(body.host || '').trim();
    const isValidHost =
      /^[a-zA-Z0-9.-]{1,253}$/.test(rawHost) || /^[a-fA-F0-9:]{2,45}$/.test(rawHost);
    if (!rawHost || !isValidHost || rawHost.startsWith('-')) {
      res.status(400).json({ ok: false, message: 'Dirección IP inválida para impresión directa LAN.' });
      return;
    }

    const portNum = Number(body.port || 9100);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      res.status(400).json({ ok: false, message: 'Puerto TCP inválido (use 9100 para ESC/POS).' });
      return;
    }

    const b64 = String(body.dataBase64 || '');
    if (!b64 || b64.length > 90000) {
      res.status(400).json({ ok: false, message: 'Datos de ticket vacíos o demasiado grandes (máx. 64 KB).' });
      return;
    }

    let rawBuffer: Buffer;
    try {
      rawBuffer = Buffer.from(b64, 'base64');
    } catch {
      res.status(400).json({ ok: false, message: 'Formato base64 inválido para envío ESC/POS.' });
      return;
    }
    if (rawBuffer.length === 0 || rawBuffer.length > 65536) {
      res.status(400).json({ ok: false, message: 'Trama binaria inválida.' });
      return;
    }

    const timeoutMs = Math.min(Math.max(Number(body.timeoutMs) || 3000, 1000), 5000);

    const outcome = await new Promise<{ ok: boolean; message: string }>((resolve) => {
      const socket = new net.Socket();
      let settled = false;
      const done = (result: { ok: boolean; message: string }) => {
        if (settled) return;
        settled = true;
        socket.removeAllListeners();
        try {
          socket.destroy();
        } catch {
          // ignore
        }
        resolve(result);
      };

      socket.setTimeout(timeoutMs);
      socket.on('connect', () => {
        socket.write(rawBuffer, (err) => {
          if (err) {
            done({ ok: false, message: `Error al escribir ticket en ${rawHost}:${portNum} (${err.message}).` });
            return;
          }
          socket.end();
          setTimeout(() => {
            done({
              ok: true,
              message: `Ticket ESC/POS (${rawBuffer.length} bytes) enviado correctamente a ${rawHost}:${portNum}.`,
            });
          }, 150);
        });
      });
      socket.on('timeout', () => {
        done({
          ok: false,
          message: `Tiempo agotado al enviar impresión a ${rawHost}:${portNum}. Verifique que la impresora esté encendida y accesible en la red.`,
        });
      });
      socket.on('error', (err: NodeJS.ErrnoException) => {
        done({
          ok: false,
          message: `No se pudo imprimir por red en ${rawHost}:${portNum} (${err.code || err.message}).`,
        });
      });
      socket.connect(portNum, rawHost);
    });

    res.json(outcome);
  });

  app.post('/api/registers', requireAdmin, (req, res) => {
    const reg = req.body as AppBootstrapData['registers'][number];
    const idx = db.registers.findIndex((r) => r.id === reg.id);
    if (idx >= 0) db.registers[idx] = { ...db.registers[idx], ...reg };
    else db.registers.push({ ...reg, id: reg.id || `caja-${Date.now()}`, status: 'CERRADA', openingUsd: 0, openingBs: 0 });
    saveDatabase(db);
    res.json({ registers: db.registers });
  });

  // Users CRUD (Admin only)
  app.post('/api/users', requireAdmin, (req, res) => {
    const u = req.body as UserAccount;
    if (!u || typeof u.username !== 'string' || !u.username.trim() || typeof u.name !== 'string' || !u.name.trim()) {
      res.status(400).json({ error: 'Nombre y usuario son obligatorios.' });
      return;
    }
    const idx = db.users.findIndex((x) => x.id === u.id);
    const existing = idx >= 0 ? db.users[idx] : undefined;
    const suppliedPin = typeof u.pin === 'string' ? u.pin.trim() : '';
    let securePin = existing?.pin || '';
    if (suppliedPin && !suppliedPin.startsWith('scrypt

  // Local SQLite Database status & hot backup (Admin only)
  app.get('/api/system/database-info', requireAdmin, (_req, res) => {
    try {
      res.json(getSqliteDatabaseInfo());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error leyendo base de datos SQLite.' });
    }
  });

  app.get('/api/system/backup-sqlite', requireAdmin, (_req, res) => {
    try {
      const buffer = createSqliteBackupBuffer();
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      res.setHeader('Content-Type', 'application/x-sqlite3');
      res.setHeader('Content-Disposition', `attachment; filename="zentaly-pos-backup-${stamp}.sqlite"`);
      res.send(buffer);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'No se pudo generar el respaldo SQLite.' });
    }
  });

  // Vite middleware or production static files
  if (process.env.NODE_ENV !== 'production') {
    if (process.env.DISABLE_HMR === undefined || process.env.DISABLE_HMR === '') {
      process.env.DISABLE_HMR = 'true';
    }
    if (process.env.DISABLE_HMR === 'true') {
      app.get('/@vite/client', (_req, res) => {
        res.type('application/javascript').send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  }
  style.textContent = content;
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function injectQuery(url, queryToInject) {
  if (!url || !queryToInject) return url;
  const [pathPart, hashPart] = url.split('#');
  const sep = pathPart.includes('?') ? '&' : '?';
  return pathPart + sep + queryToInject + (hashPart ? '#' + hashPart : '');
}
export function createHotContext() {
  const noop = () => {};
  return {
    data: {},
    accept: noop,
    acceptExports: noop,
    dispose: noop,
    prune: noop,
    invalidate: noop,
    decline: noop,
    on: noop,
    off: noop,
    send: noop,
  };
}
export class ErrorOverlay extends HTMLElement {}
`);
      });
    }
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  const PORT = 3000;
  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`ZENTALY POS server running on http://0.0.0.0:${PORT} (SQLite: ${SQLITE_DB_PATH})`);
  });

  const shutdown = () => {
    server.close(() => {
      closeSqliteDatabase();
      process.exit(0);
    });
    setTimeout(() => {
      closeSqliteDatabase();
      process.exit(0);
    }, 1500).unref();
  };

  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

interface ClientPayload {
  id?: string;
  rifOrCedula: string;
  name: string;
  tier: 'Detal' | 'Contratista' | 'Mayorista' | 'VIP';
  discountPercent: number;
  phone: string;
  address: string;
  email?: string;
  creditLimitUsd: number;
  balanceUsd: number;
  balanceVes: number;
}

startServer();
)) {
    const [, salt, expectedHex] = stored.split('

function applySaleToDb(saleInput: Omit<SaleRecord, 'id'> & { id?: string }, actor: UserAccount): SaleRecord {
  const nowIso = new Date().toISOString();
  const isFiscal = saleInput.isFiscal && saleInput.documentKind === 'FACTURA_FISCAL';
  const isQuote = saleInput.documentKind === 'COTIZACION';

  let invoiceNumber = saleInput.invoiceNumber;
  let controlNumber = saleInput.controlNumber;

  if (!isQuote) {
    if (isFiscal) {
      const seq = db.settings.nextInvoiceSeq++;
      const ctrl = db.settings.nextControlSeq++;
      invoiceNumber = `F-${String(seq).padStart(8, '0')}`;
      controlNumber = `00-${String(ctrl).padStart(8, '0')}`;
    } else if (saleInput.documentKind === 'NOTA_ENTREGA_NO_FISCAL') {
      const seq = db.settings.nextNoFiscalSeq++;
      invoiceNumber = `NE-${String(seq).padStart(8, '0')}`;
      controlNumber = 'NO-FISCAL';
    }
  }

  const savedSale: SaleRecord = {
    ...saleInput,
    id: saleInput.id || `sale-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    invoiceNumber,
    controlNumber,
    syncedAt: saleInput.offlineCreated ? nowIso : undefined,
  };

  if (!isQuote && savedSale.status === 'COMPLETADA') {
    // Deduct stock & record Kardex
    for (const item of savedSale.items) {
      const prod = db.products.find((p) => p.id === item.productId);
      if (!prod) continue;
      const bucket = isFiscal ? 'fiscal' : 'no_fiscal';
      const prevBal = isFiscal ? prod.stockFiscal : prod.stockNoFiscal;
      const newBal = Math.max(0, Number((prevBal - item.baseQuantity).toFixed(4)));
      if (isFiscal) {
        prod.stockFiscal = newBal;
      } else {
        prod.stockNoFiscal = newBal;
      }
      prod.updatedAt = nowIso;

      const movement: KardexMovement = {
        id: `kdx-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        date: savedSale.date || nowIso,
        productId: prod.id,
        productSku: prod.sku,
        productName: prod.name,
        inventoryBucket: bucket,
        type: isFiscal ? 'VENTA_FISCAL' : 'VENTA_NO_FISCAL',
        referenceDoc: savedSale.invoiceNumber,
        qtyIn: 0,
        qtyOut: item.baseQuantity,
        previousBalance: prevBal,
        newBalance: newBal,
        unitCostUsd: prod.costUsd,
        userId: actor.id,
        userName: actor.name,
        registerId: savedSale.registerId,
        notes: savedSale.offlineCreated ? 'Sincronizado desde facturación offline' : undefined,
      };
      db.kardex.unshift(movement);
    }

    // Update Client credit balance if payment includes CREDITO
    if (savedSale.paymentBreakdown.creditoUsd > 0) {
      const cli = db.clients.find((c) => c.id === savedSale.clientId);
      if (cli) {
        cli.balanceUsd = roundOfficial(cli.balanceUsd + savedSale.paymentBreakdown.creditoUsd, 2);
        cli.balanceVes = roundOfficial(cli.balanceUsd * savedSale.exchangeRateUsed, 2);
      }
    }

    // Update open register session totals
    const register = db.registers.find((r) => r.id === savedSale.registerId);
    if (register?.currentSessionId) {
      const session = db.sessions.find((s) => s.id === register.currentSessionId && s.status === 'ABIERTA');
      if (session) {
        session.salesCount += 1;
        session.totalSalesUsd = roundOfficial(session.totalSalesUsd + savedSale.totalUsd, 2);
        if (isFiscal) {
          session.totalFiscalUsd = roundOfficial(session.totalFiscalUsd + savedSale.totalUsd, 2);
        } else {
          session.totalNoFiscalUsd = roundOfficial(session.totalNoFiscalUsd + savedSale.totalUsd, 2);
        }
        session.byMethod.efectivoUsd = roundOfficial(session.byMethod.efectivoUsd + savedSale.paymentBreakdown.efectivoUsd, 2);
        session.byMethod.efectivoBs = roundOfficial(session.byMethod.efectivoBs + savedSale.paymentBreakdown.efectivoBs, 2);
        session.byMethod.puntoDebitoBs = roundOfficial(session.byMethod.puntoDebitoBs + savedSale.paymentBreakdown.puntoDebitoBs, 2);
        session.byMethod.pagoMovilBs = roundOfficial(session.byMethod.pagoMovilBs + savedSale.paymentBreakdown.pagoMovilBs, 2);
        session.byMethod.zelleUsd = roundOfficial(session.byMethod.zelleUsd + savedSale.paymentBreakdown.zelleUsd, 2);
        session.byMethod.creditoUsd = roundOfficial(session.byMethod.creditoUsd + savedSale.paymentBreakdown.creditoUsd, 2);
        session.expectedUsd = roundOfficial(session.expectedUsd + savedSale.paymentBreakdown.efectivoUsd, 2);
        session.expectedBs = roundOfficial(session.expectedBs + savedSale.paymentBreakdown.efectivoBs, 2);
      }
    }
  }

  db.sales.unshift(savedSale);
  return savedSale;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '4mb' }));

  // Public user list (without PIN) for login selector
  app.get('/api/auth/users', (_req, res) => {
    const publicUsers = db.users
      .filter((u) => u.active)
      .map(({ pin: _pin, ...rest }) => rest);
    res.json({ users: publicUsers, companyName: db.settings.companyName });
  });

  app.post('/api/auth/login', (req, res) => {
    const { username, pin } = req.body as { username?: string; pin?: string };
    const found = db.users.find(
      (u) => u.active && u.username.toLowerCase() === (username || '').trim().toLowerCase() && u.pin === (pin || '').trim(),
    );
    if (!found) {
      res.status(401).json({ error: 'Usuario o PIN incorrecto.' });
      return;
    }
    const { pin: _pin, ...safeUser } = found;
    res.json({ user: safeUser });
  });

  // Bootstrap scoped by user role (cashier does not receive admin-only accounting books or other users' PINs)
  app.get('/api/bootstrap', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const safeUsers = db.users.map(({ pin: _pin, ...rest }) => ({ ...rest, pin: user.role === 'admin' ? _pin : '****' }));
    if (user.role === 'cashier') {
      const ownRegisterId = user.assignedRegisterId;
      res.json({
        settings: db.settings,
        rubros: db.rubros,
        rates: db.rates,
        printers: db.printers,
        registers: db.registers,
        sessions: db.sessions.filter((s) => !ownRegisterId || s.registerId === ownRegisterId),
        users: safeUsers.filter((u) => u.id === user.id),
        products: db.products.filter((p) => p.active),
        clients: db.clients,
        sales: db.sales.filter((s) => s.cashierId === user.id || s.registerId === ownRegisterId).slice(0, 60),
        purchases: [],
        kardex: [],
        zReports: [],
        cashMovements: (db.cashMovements || []).filter((m) => !ownRegisterId || m.registerId === ownRegisterId),
      });
      return;
    }
    res.json({
      ...db,
      cashMovements: db.cashMovements || [],
      users: safeUsers,
    });
  });

  // Record a sale (POS checkout / Quote)
  app.post('/api/sales', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const payload = req.body as Omit<SaleRecord, 'id'>;
    const saved = applySaleToDb(payload, user);
    saveDatabase(db);
    res.json({ sale: saved });
  });

  // Sync offline sales batch
  app.post('/api/sales/sync-offline', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const { sales } = req.body as { sales: Omit<SaleRecord, 'id'>[] };
    if (!Array.isArray(sales)) {
      res.status(400).json({ error: 'Formato inválido de cola offline.' });
      return;
    }
    const synced: SaleRecord[] = [];
    for (const s of sales) {
      synced.push(applySaleToDb({ ...s, offlineCreated: true }, user));
    }
    saveDatabase(db);
    res.json({ synced });
  });

  // Void sale / Nota de Crédito
  app.post('/api/sales/:id/void', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const sale = db.sales.find((s) => s.id === req.params.id);
    if (!sale) {
      res.status(404).json({ error: 'Documento no encontrado.' });
      return;
    }
    if (sale.status === 'ANULADA') {
      res.status(400).json({ error: 'El documento ya se encuentra anulado.' });
      return;
    }
    sale.status = 'ANULADA';
    const nowIso = new Date().toISOString();
    for (const item of sale.items) {
      const prod = db.products.find((p) => p.id === item.productId);
      if (!prod) continue;
      const prevBal = sale.isFiscal ? prod.stockFiscal : prod.stockNoFiscal;
      const newBal = Number((prevBal + item.baseQuantity).toFixed(4));
      if (sale.isFiscal) prod.stockFiscal = newBal;
      else prod.stockNoFiscal = newBal;
      db.kardex.unshift({
        id: `kdx-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        date: nowIso,
        productId: prod.id,
        productSku: prod.sku,
        productName: prod.name,
        inventoryBucket: sale.isFiscal ? 'fiscal' : 'no_fiscal',
        type: 'DEVOLUCION',
        referenceDoc: `NC-${sale.invoiceNumber}`,
        qtyIn: item.baseQuantity,
        qtyOut: 0,
        previousBalance: prevBal,
        newBalance: newBal,
        unitCostUsd: prod.costUsd,
        userId: user.id,
        userName: user.name,
        registerId: sale.registerId,
        notes: 'Anulación / Nota de Crédito',
      });
    }
    saveDatabase(db);
    res.json({ sale });
  });

  // Clients (Cashier & Admin can register/update clients for billing)
  app.post('/api/clients', requireAuth, (req, res) => {
    const clientData = req.body as Omit<ClientPayload, 'id'> & { id?: string };
    const nowIso = new Date().toISOString();
    if (clientData.id) {
      const idx = db.clients.findIndex((c) => c.id === clientData.id);
      if (idx >= 0) {
        db.clients[idx] = { ...db.clients[idx], ...clientData } as typeof db.clients[number];
        saveDatabase(db);
        res.json({ client: db.clients[idx] });
        return;
      }
    }
    const newClient = {
      id: `cli-${Date.now()}`,
      rifOrCedula: clientData.rifOrCedula || 'V-00.000.000',
      name: clientData.name || 'Cliente Nuevo',
      tier: clientData.tier || 'Detal',
      discountPercent: Number(clientData.discountPercent || 0),
      phone: clientData.phone || '',
      address: clientData.address || '',
      email: clientData.email || '',
      creditLimitUsd: Number(clientData.creditLimitUsd || 0),
      balanceUsd: Number(clientData.balanceUsd || 0),
      balanceVes: Number(clientData.balanceVes || 0),
      createdAt: nowIso,
    };
    db.clients.push(newClient);
    saveDatabase(db);
    res.json({ client: newClient });
  });

  app.post('/api/clients/:id/abono', requireAuth, (req, res) => {
    const cli = db.clients.find((c) => c.id === req.params.id);
    if (!cli) {
      res.status(404).json({ error: 'Cliente no encontrado.' });
      return;
    }
    const { amountUsd } = req.body as { amountUsd: number };
    cli.balanceUsd = roundOfficial(cli.balanceUsd - Number(amountUsd || 0), 2);
    cli.balanceVes = roundOfficial(cli.balanceUsd * db.rates.bcvUsd, 2);
    saveDatabase(db);
    res.json({ client: cli });
  });

  // Cash Register Open & Close (Authorized Cashier for own register or Admin for any)
  app.post('/api/registers/:id/open', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const reg = db.registers.find((r) => r.id === req.params.id);
    if (!reg) {
      res.status(404).json({ error: 'Caja no encontrada.' });
      return;
    }
    if (user.role === 'cashier' && user.assignedRegisterId && user.assignedRegisterId !== reg.id) {
      res.status(403).json({ error: 'No tiene permisos para abrir otra caja.' });
      return;
    }
    const { openingUsd, openingBs } = req.body as { openingUsd: number; openingBs: number };
    const nowIso = new Date().toISOString();
    const sessionId = `sess-${Date.now()}`;
    reg.status = 'ABIERTA';
    reg.currentCashierId = user.id;
    reg.currentCashierName = user.name;
    reg.openedAt = nowIso;
    reg.openingUsd = Number(openingUsd || 0);
    reg.openingBs = Number(openingBs || 0);
    reg.currentSessionId = sessionId;

    const session = {
      id: sessionId,
      registerId: reg.id,
      registerCode: reg.code,
      cashierId: user.id,
      cashierName: user.name,
      openedAt: nowIso,
      openingUsd: reg.openingUsd,
      openingBs: reg.openingBs,
      expectedUsd: reg.openingUsd,
      expectedBs: reg.openingBs,
      salesCount: 0,
      totalSalesUsd: 0,
      totalFiscalUsd: 0,
      totalNoFiscalUsd: 0,
      byMethod: {
        efectivoUsd: 0,
        efectivoBs: 0,
        puntoDebitoBs: 0,
        pagoMovilBs: 0,
        zelleUsd: 0,
        creditoUsd: 0,
      },
      status: 'ABIERTA' as const,
    };
    db.sessions.unshift(session);
    saveDatabase(db);
    res.json({ register: reg, session });
  });

  app.post('/api/registers/:id/close', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const reg = db.registers.find((r) => r.id === req.params.id);
    if (!reg) {
      res.status(404).json({ error: 'Caja no encontrada.' });
      return;
    }
    if (user.role === 'cashier' && user.assignedRegisterId && user.assignedRegisterId !== reg.id) {
      res.status(403).json({ error: 'No tiene permisos para cerrar otra caja.' });
      return;
    }
    const { countedUsd, countedBs, notes } = req.body as { countedUsd: number; countedBs: number; notes?: string };
    const session = db.sessions.find((s) => s.id === reg.currentSessionId);
    const nowIso = new Date().toISOString();
    if (session) {
      session.closedAt = nowIso;
      session.countedUsd = Number(countedUsd || 0);
      session.countedBs = Number(countedBs || 0);
      session.differenceUsd = roundOfficial(session.countedUsd - session.expectedUsd, 2);
      session.differenceBs = roundOfficial(session.countedBs - session.expectedBs, 2);
      session.status = 'CERRADA';
      session.notes = notes;
    }
    reg.status = 'CERRADA';
    reg.currentSessionId = undefined;
    reg.currentCashierId = undefined;
    reg.currentCashierName = undefined;
    saveDatabase(db);
    res.json({ register: reg, session });
  });

  // Cash Drawer Movement (Ingreso / Retiro Boveda / Gasto Caja Chica)
  app.post('/api/registers/:id/movement', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const reg = db.registers.find((r) => r.id === req.params.id);
    if (!reg) {
      res.status(404).json({ error: 'Caja no encontrada.' });
      return;
    }
    if (user.role === 'cashier' && user.assignedRegisterId && user.assignedRegisterId !== reg.id) {
      res.status(403).json({ error: 'No tiene permisos para operar otra caja.' });
      return;
    }
    const { type, currency, amount, reason } = req.body as {
      type: 'INGRESO_EFECTIVO' | 'RETIRO_BOVEDA' | 'GASTO_CAJA_CHICA';
      currency: 'USD' | 'VES';
      amount: number;
      reason: string;
    };
    const amt = Math.max(0, Number(amount || 0));
    const movement = {
      id: `cm-${Date.now()}`,
      registerId: reg.id,
      registerCode: reg.code,
      sessionId: reg.currentSessionId,
      date: new Date().toISOString(),
      type,
      currency,
      amount: amt,
      reason: reason || 'Movimiento de caja',
      userId: user.id,
      userName: user.name,
    };
    if (!db.cashMovements) db.cashMovements = [];
    db.cashMovements.unshift(movement);

    if (reg.currentSessionId) {
      const session = db.sessions.find((s) => s.id === reg.currentSessionId && s.status === 'ABIERTA');
      if (session) {
        const delta = type === 'INGRESO_EFECTIVO' ? amt : -amt;
        if (currency === 'USD') {
          session.expectedUsd = roundOfficial(session.expectedUsd + delta, 2);
        } else {
          session.expectedBs = roundOfficial(session.expectedBs + delta, 2);
        }
      }
    }
    saveDatabase(db);
    res.json({ movement });
  });

  // Issue Fiscal Z Report (Admin only)
  app.post('/api/reports/z', requireAdmin, (req, res) => {
    const user = getRequestUser(req)!;
    const { registerId } = req.body as { registerId: string };
    const reg = db.registers.find((r) => r.id === registerId);
    if (!reg) {
      res.status(404).json({ error: 'Caja no encontrada.' });
      return;
    }
    const printer = db.printers.find((p) => p.id === reg.printerId);
    const todayPrefix = new Date().toISOString().slice(0, 10);
    const fiscalSales = db.sales.filter(
      (s) =>
        s.registerId === reg.id &&
        s.isFiscal &&
        s.documentKind === 'FACTURA_FISCAL' &&
        !s.zReportNumber &&
        s.date.slice(0, 10) <= todayPrefix,
    );

    const zNum = `Z-${String(db.settings.nextZSeq++).padStart(4, '0')}`;
    const rate = db.rates.bcvUsd;
    const exemptUsd = fiscalSales.reduce((acc, s) => acc + (s.status === 'COMPLETADA' ? s.exemptBaseUsd : 0), 0);
    const base16Usd = fiscalSales.reduce((acc, s) => acc + (s.status === 'COMPLETADA' ? s.taxableBase16Usd : 0), 0);
    const iva16Usd = fiscalSales.reduce((acc, s) => acc + (s.status === 'COMPLETADA' ? s.iva16Usd : 0), 0);
    const igtf3Usd = fiscalSales.reduce((acc, s) => acc + (s.status === 'COMPLETADA' ? s.igtf3Usd : 0), 0);
    const totalUsd = fiscalSales.reduce((acc, s) => acc + (s.status === 'COMPLETADA' ? s.totalUsd : 0), 0);
    const creditNotesCount = fiscalSales.filter((s) => s.status === 'ANULADA').length;

    for (const s of fiscalSales) {
      s.zReportNumber = zNum;
    }

    const sortedInvoices = [...fiscalSales].sort((a, b) => a.invoiceNumber.localeCompare(b.invoiceNumber));
    const zReport: ZReport = {
      id: `z-${Date.now()}`,
      zNumber: zNum,
      registerId: reg.id,
      registerCode: reg.code,
      printerModel: printer?.brandLabel || 'Impresora Fiscal',
      printerSerial: printer?.serialNumber || 'N/A',
      issuedAt: new Date().toISOString(),
      issuedBy: user.name,
      firstInvoice: sortedInvoices[0]?.invoiceNumber || 'SIN MOVIMIENTO',
      lastInvoice: sortedInvoices[sortedInvoices.length - 1]?.invoiceNumber || 'SIN MOVIMIENTO',
      invoicesCount: fiscalSales.length,
      creditNotesCount,
      exemptSalesBs: roundOfficial(exemptUsd * rate, 2),
      taxableBase16Bs: roundOfficial(base16Usd * rate, 2),
      iva16Bs: roundOfficial(iva16Usd * rate, 2),
      igtf3Bs: roundOfficial(igtf3Usd * rate, 2),
      totalSalesBs: roundOfficial(totalUsd * rate, 2),
      totalSalesUsd: roundOfficial(totalUsd, 2),
      exchangeRateUsed: rate,
    };

    db.zReports.unshift(zReport);
    saveDatabase(db);
    res.json({ zReport });
  });

  // Products CRUD (Admin only)
  app.post('/api/products', requireAdmin, (req, res) => {
    const p = req.body as Product;
    const nowIso = new Date().toISOString();
    const existingIdx = db.products.findIndex((item) => item.id === p.id);
    if (existingIdx >= 0) {
      db.products[existingIdx] = { ...p, updatedAt: nowIso };
      saveDatabase(db);
      res.json({ product: db.products[existingIdx] });
      return;
    }
    const created: Product = {
      ...p,
      id: p.id || `prod-${Date.now()}`,
      active: true,
      updatedAt: nowIso,
    };
    db.products.unshift(created);
    saveDatabase(db);
    res.json({ product: created });
  });

  app.delete('/api/products/:id', requireAdmin, (req, res) => {
    const prod = db.products.find((p) => p.id === req.params.id);
    if (!prod) {
      res.status(404).json({ error: 'Producto no encontrado.' });
      return;
    }
    prod.active = false;
    saveDatabase(db);
    res.json({ ok: true });
  });

  // Inventory Movements & Dual Stock Transfers (Admin only)
  app.post('/api/inventory/move', requireAdmin, (req, res) => {
    const user = getRequestUser(req)!;
    const {
      productId,
      movementType,
      inventoryBucket,
      quantity,
      referenceDoc,
      notes,
    } = req.body as {
      productId: string;
      movementType: 'AJUSTE_ENTRADA' | 'AJUSTE_SALIDA' | 'TRASLADO_A_FISCAL' | 'TRASLADO_A_NO_FISCAL' | 'AUTOCONSUMO' | 'RETIRO';
      inventoryBucket: 'fiscal' | 'no_fiscal';
      quantity: number;
      referenceDoc: string;
      notes?: string;
    };

    const prod = db.products.find((p) => p.id === productId);
    if (!prod) {
      res.status(404).json({ error: 'Producto no encontrado.' });
      return;
    }

    const qty = Math.max(0, Number(quantity || 0));
    const nowIso = new Date().toISOString();

    if (movementType === 'TRASLADO_A_FISCAL') {
      const prevNoFiscal = prod.stockNoFiscal;
      const prevFiscal = prod.stockFiscal;
      const actualMove = Math.min(qty, prevNoFiscal);
      prod.stockNoFiscal = Number((prevNoFiscal - actualMove).toFixed(4));
      prod.stockFiscal = Number((prevFiscal + actualMove).toFixed(4));
      db.kardex.unshift(
        {
          id: `kdx-${Date.now()}-a`,
          date: nowIso,
          productId: prod.id,
          productSku: prod.sku,
          productName: prod.name,
          inventoryBucket: 'no_fiscal',
          type: 'TRASLADO_A_FISCAL',
          referenceDoc: referenceDoc || 'TRASLADO-INT',
          qtyIn: 0,
          qtyOut: actualMove,
          previousBalance: prevNoFiscal,
          newBalance: prod.stockNoFiscal,
          unitCostUsd: prod.costUsd,
          userId: user.id,
          userName: user.name,
          notes: notes || 'Traslado de No Fiscal a Fiscal',
        },
        {
          id: `kdx-${Date.now()}-b`,
          date: nowIso,
          productId: prod.id,
          productSku: prod.sku,
          productName: prod.name,
          inventoryBucket: 'fiscal',
          type: 'TRASLADO_A_FISCAL',
          referenceDoc: referenceDoc || 'TRASLADO-INT',
          qtyIn: actualMove,
          qtyOut: 0,
          previousBalance: prevFiscal,
          newBalance: prod.stockFiscal,
          unitCostUsd: prod.costUsd,
          userId: user.id,
          userName: user.name,
          notes: notes || 'Ingreso por traslado desde No Fiscal',
        },
      );
    } else if (movementType === 'TRASLADO_A_NO_FISCAL') {
      const prevFiscal = prod.stockFiscal;
      const prevNoFiscal = prod.stockNoFiscal;
      const actualMove = Math.min(qty, prevFiscal);
      prod.stockFiscal = Number((prevFiscal - actualMove).toFixed(4));
      prod.stockNoFiscal = Number((prevNoFiscal + actualMove).toFixed(4));
      db.kardex.unshift(
        {
          id: `kdx-${Date.now()}-a`,
          date: nowIso,
          productId: prod.id,
          productSku: prod.sku,
          productName: prod.name,
          inventoryBucket: 'fiscal',
          type: 'TRASLADO_A_NO_FISCAL',
          referenceDoc: referenceDoc || 'TRASLADO-INT',
          qtyIn: 0,
          qtyOut: actualMove,
          previousBalance: prevFiscal,
          newBalance: prod.stockFiscal,
          unitCostUsd: prod.costUsd,
          userId: user.id,
          userName: user.name,
          notes: notes || 'Traslado de Fiscal a No Fiscal',
        },
        {
          id: `kdx-${Date.now()}-b`,
          date: nowIso,
          productId: prod.id,
          productSku: prod.sku,
          productName: prod.name,
          inventoryBucket: 'no_fiscal',
          type: 'TRASLADO_A_NO_FISCAL',
          referenceDoc: referenceDoc || 'TRASLADO-INT',
          qtyIn: actualMove,
          qtyOut: 0,
          previousBalance: prevNoFiscal,
          newBalance: prod.stockNoFiscal,
          unitCostUsd: prod.costUsd,
          userId: user.id,
          userName: user.name,
          notes: notes || 'Ingreso por traslado desde Fiscal',
        },
      );
    } else {
      const prev = inventoryBucket === 'fiscal' ? prod.stockFiscal : prod.stockNoFiscal;
      const next =
        movementType === 'AJUSTE_ENTRADA'
          ? Number((prev + qty).toFixed(4))
          : Math.max(0, Number((prev - qty).toFixed(4)));
      if (inventoryBucket === 'fiscal') prod.stockFiscal = next;
      else prod.stockNoFiscal = next;
      db.kardex.unshift({
        id: `kdx-${Date.now()}`,
        date: nowIso,
        productId: prod.id,
        productSku: prod.sku,
        productName: prod.name,
        inventoryBucket,
        type: movementType,
        referenceDoc: referenceDoc || 'AJUSTE-INV',
        qtyIn: movementType === 'AJUSTE_ENTRADA' ? qty : 0,
        qtyOut: movementType === 'AJUSTE_ENTRADA' ? 0 : qty,
        previousBalance: prev,
        newBalance: next,
        unitCostUsd: prod.costUsd,
        userId: user.id,
        userName: user.name,
        notes,
      });
    }

    prod.updatedAt = nowIso;
    saveDatabase(db);
    res.json({ product: prod, kardex: db.kardex.slice(0, 120) });
  });

  // Purchases (Libro de Compras + Stock & Kardex entry) - Admin only
  app.post('/api/purchases', requireAdmin, (req, res) => {
    const user = getRequestUser(req)!;
    const input = req.body as Omit<PurchaseRecord, 'id' | 'createdBy'>;
    const nowIso = new Date().toISOString();
    const purchase: PurchaseRecord = {
      ...input,
      id: `pur-${Date.now()}`,
      createdBy: user.name,
    };

    for (const item of purchase.items) {
      const prod = db.products.find((p) => p.id === item.productId);
      if (!prod) continue;
      const prevBal = purchase.isFiscal ? prod.stockFiscal : prod.stockNoFiscal;
      const newBal = Number((prevBal + item.quantity).toFixed(4));
      if (purchase.isFiscal) prod.stockFiscal = newBal;
      else prod.stockNoFiscal = newBal;
      prod.costUsd = item.unitCostUsd;
      prod.updatedAt = nowIso;

      db.kardex.unshift({
        id: `kdx-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        date: purchase.date || nowIso,
        productId: prod.id,
        productSku: prod.sku,
        productName: prod.name,
        inventoryBucket: purchase.isFiscal ? 'fiscal' : 'no_fiscal',
        type: purchase.isFiscal ? 'COMPRA_FISCAL' : 'COMPRA_NO_FISCAL',
        referenceDoc: `FAC-COMP ${purchase.invoiceNumber}`,
        qtyIn: item.quantity,
        qtyOut: 0,
        previousBalance: prevBal,
        newBalance: newBal,
        unitCostUsd: item.unitCostUsd,
        userId: user.id,
        userName: user.name,
        notes: purchase.supplierName,
      });
    }

    db.purchases.unshift(purchase);
    saveDatabase(db);
    res.json({ purchase });
  });

  // BCV & Exchange Rates (Admin only)
  app.post('/api/rates', requireAdmin, (req, res) => {
    const user = getRequestUser(req)!;
    const { bcvUsd, bcvEur, referentialUsd, activeRateSource } = req.body as {
      bcvUsd: number;
      bcvEur: number;
      referentialUsd: number;
      activeRateSource: 'BCV_USD' | 'BCV_EUR' | 'REFERENCIAL';
    };
    const nowIso = new Date().toISOString();
    const roundedUsd = roundOfficial(Number(bcvUsd), 2);
    const roundedEur = roundOfficial(Number(bcvEur), 2);
    const roundedRef = roundOfficial(Number(referentialUsd), 2);
    db.rates.bcvUsd = roundedUsd;
    db.rates.bcvEur = roundedEur;
    db.rates.referentialUsd = roundedRef;
    db.rates.rawBcvUsd = undefined;
    db.rates.rawBcvEur = undefined;
    db.rates.apiSourceUrl = undefined;
    db.rates.activeRateSource = activeRateSource || db.rates.activeRateSource;
    db.rates.updatedAt = nowIso;
    db.rates.updatedBy = user.name;
    db.rates.history.unshift({
      date: nowIso,
      bcvUsd: db.rates.bcvUsd,
      bcvEur: db.rates.bcvEur,
      referentialUsd: db.rates.referentialUsd,
      source: 'Actualización Manual Admin (Redondeo oficial)',
    });
    saveDatabase(db);
    res.json({ rates: db.rates });
  });

  app.post('/api/rates/fetch-bcv', requireAdmin, async (req, res) => {
    const user = getRequestUser(req)!;
    const candidateEndpoints = [
      'https://bcv.today/api/rate.json',
      'https://bcv.today/api/v1/rate.json',
    ];

    let payload: {
      USD?: number;
      EUR?: number;
      effective_date?: string;
      date?: string;
      updated_at?: string;
    } | null = null;
    let endpointUsed = '';

    for (const url of candidateEndpoints) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      try {
        const response = await fetch(url, {
          signal: controller.signal,
          headers: { Accept: 'application/json' },
        });
        clearTimeout(timer);
        if (!response.ok) continue;
        const contentType = response.headers.get('content-type') || '';
        if (!contentType.toLowerCase().includes('json')) continue;
        const json = (await response.json()) as {
          USD?: number;
          EUR?: number;
          effective_date?: string;
          date?: string;
          updated_at?: string;
        };
        if (typeof json.USD === 'number' && Number.isFinite(json.USD) && json.USD > 0) {
          payload = json;
          endpointUsed = url;
          break;
        }
      } catch {
        clearTimeout(timer);
      }
    }

    const nowIso = new Date().toISOString();
    if (payload && typeof payload.USD === 'number') {
      const rawUsd = roundOfficial(payload.USD, 4);
      const roundedUsd = roundOfficial(payload.USD, 2);
      const hasRealEur =
        typeof payload.EUR === 'number' && Number.isFinite(payload.EUR) && payload.EUR > 0;
      const rawEur = hasRealEur ? roundOfficial(payload.EUR!, 4) : db.rates.rawBcvEur;
      const roundedEur = hasRealEur ? roundOfficial(payload.EUR!, 2) : db.rates.bcvEur;
      const effectiveDate = payload.effective_date || payload.date || nowIso.slice(0, 10);

      db.rates.bcvUsd = roundedUsd;
      db.rates.bcvEur = roundedEur;
      db.rates.rawBcvUsd = rawUsd;
      db.rates.rawBcvEur = rawEur;
      db.rates.effectiveDate = effectiveDate;
      db.rates.apiSourceUrl = endpointUsed;
      db.rates.updatedAt = payload.updated_at || nowIso;
      db.rates.updatedBy = `${user.name} (bcv.today)`;
      db.rates.history.unshift({
        date: nowIso,
        bcvUsd: db.rates.bcvUsd,
        bcvEur: db.rates.bcvEur,
        referentialUsd: db.rates.referentialUsd,
        source: `bcv.today (${endpointUsed === 'https://bcv.today/api/v1/rate.json' ? 'API v1' : 'API'}) · Valor ${effectiveDate}`,
      });
      saveDatabase(db);
      res.json({
        rates: db.rates,
        synced: true,
        endpointUsed,
        effectiveDate,
        message: `Tasa sincronizada con ${endpointUsed} (fecha valor ${effectiveDate}) y redondeo matemático oficial.`,
      });
      return;
    }

    res.json({
      rates: db.rates,
      synced: false,
      message:
        'No fue posible conectar con https://bcv.today/api/rate.json ni con el endpoint oficial v1; se mantiene la tasa local vigente.',
    });
  });

  // Dynamic Rubro & Settings (Admin only)
  app.post('/api/settings/rubro', requireAdmin, (req, res) => {
    const { activeRubroId, rubros, settings } = req.body as {
      activeRubroId?: string;
      rubros?: AppBootstrapData['rubros'];
      settings?: Partial<AppBootstrapData['settings']>;
    };
    if (activeRubroId) db.settings.activeRubroId = activeRubroId;
    if (rubros) db.rubros = rubros;
    if (settings) db.settings = { ...db.settings, ...settings };
    saveDatabase(db);
    res.json({ settings: db.settings, rubros: db.rubros });
  });

  // Printers & Registers (Admin only)
  app.post('/api/printers', requireAdmin, (req, res) => {
    const printer = req.body as AppBootstrapData['printers'][number];
    const idx = db.printers.findIndex((p) => p.id === printer.id);
    if (idx >= 0) db.printers[idx] = printer;
    else db.printers.push({ ...printer, id: printer.id || `prt-${Date.now()}` });
    saveDatabase(db);
    res.json({ printers: db.printers });
  });

  app.delete('/api/printers/:id', requireAdmin, (req, res) => {
    const { id } = req.params;
    const before = db.printers.length;
    db.printers = db.printers.filter((p) => p.id !== id);
    if (db.printers.length === before) {
      res.status(404).json({ error: 'Impresora no encontrada.' });
      return;
    }
    saveDatabase(db);
    res.json({ printers: db.printers });
  });

  app.post('/api/printers/probe', requireAdmin, async (req, res) => {
    const body = req.body as {
      host?: string;
      port?: number;
      brand?: PrinterBrand;
      protocol?: PrinterProtocol;
      timeoutMs?: number;
    };

    const rawHost = String(body.host || '').trim();
    // Strict validation: only valid IPv4/IPv6/hostname, no schemes/spaces/slashes
    const isValidHost =
      /^[a-zA-Z0-9.-]{1,253}$/.test(rawHost) || /^[a-fA-F0-9:]{2,45}$/.test(rawHost);
    if (!rawHost || !isValidHost || rawHost.startsWith('-')) {
      res.status(400).json({
        ok: false,
        connected: false,
        errorCode: 'INVALID_HOST',
        message: 'Dirección IP o nombre de host inválido. Use una IP local (ej. 192.168.1.50).',
        logs: ['Host rechazado por validación de formato.'],
      });
      return;
    }

    const catalogEntry = body.brand ? getCatalogEntry(body.brand) : undefined;
    const protocol: PrinterProtocol = body.protocol || catalogEntry?.protocol || 'ESCPOS';
    const portNum = Number(body.port || catalogEntry?.defaultTcpPort || 9100);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      res.status(400).json({
        ok: false,
        connected: false,
        errorCode: 'INVALID_PORT',
        message: 'Puerto TCP inválido. Debe estar entre 1 y 65535 (ej. 9100 o 1600).',
        logs: ['Puerto TCP fuera de rango permitido.'],
      });
      return;
    }

    const timeoutMs = Math.min(Math.max(Number(body.timeoutMs) || 2500, 800), 4500);
    const logs: string[] = [];
    const stamp = () => new Date().toLocaleTimeString('es-VE', { hour12: false });
    const pushLog = (m: string) => logs.push(`[${stamp()}] ${m}`);

    pushLog(`Iniciando socket TCP real hacia ${rawHost}:${portNum} (protocolo ${protocol}, timeout ${timeoutMs}ms)...`);

    const frames = getProbeFramesForProtocol(protocol);

    const probeResult = await new Promise<{
      ok: boolean;
      connected: boolean;
      hasResponse: boolean;
      responseHex?: string;
      responseAscii?: string;
      detectedSerial?: string;
      errorCode?: string;
      message: string;
    }>((resolve) => {
      const socket = new net.Socket();
      const receivedChunks: Buffer[] = [];
      let settled = false;
      let collectTimer: ReturnType<typeof setTimeout> | undefined;

      const finish = (payload: {
        ok: boolean;
        connected: boolean;
        hasResponse: boolean;
        responseHex?: string;
        responseAscii?: string;
        detectedSerial?: string;
        errorCode?: string;
        message: string;
      }) => {
        if (settled) return;
        settled = true;
        if (collectTimer) clearTimeout(collectTimer);
        socket.removeAllListeners();
        try {
          socket.destroy();
        } catch {
          // ignore
        }
        resolve(payload);
      };

      socket.setTimeout(timeoutMs);

      socket.on('connect', () => {
        pushLog(`Conexión TCP establecida con ${rawHost}:${portNum}.`);
        for (const f of frames) {
          pushLog(`Enviando ${f.label}: ${bytesToHex(f.bytes)}`);
          socket.write(Buffer.from(f.bytes));
        }
        // Wait up to 1600ms for real response bytes from the printer
        collectTimer = setTimeout(() => {
          const merged = Buffer.concat(receivedChunks);
          if (merged.length > 0) {
            const arr = new Uint8Array(merged);
            const hex = bytesToHex(arr);
            const ascii = bytesToPrintableAscii(arr);
            const detectedSerial = parseFiscalSerialFromBytes(arr, protocol);
            pushLog(`Respuesta real recibida (${arr.length} bytes): ${hex}`);
            if (detectedSerial) {
              pushLog(`Serial fiscal detectado automáticamente: ${detectedSerial}`);
            }
            finish({
              ok: true,
              connected: true,
              hasResponse: true,
              responseHex: hex,
              responseAscii: ascii,
              detectedSerial,
              message: detectedSerial
                ? `Conexión TCP exitosa e impresora respondió (${arr.length} bytes). Serial detectado: ${detectedSerial}.`
                : protocol === 'ESCPOS'
                ? `Conexión TCP exitosa con impresora térmica ESC/POS (${arr.length} bytes recibidos).`
                : `Conexión TCP exitosa (${arr.length} bytes), pero no se encontró serial fiscal legible. Ingréselo manualmente.`,
            });
          } else {
            pushLog('Puerto TCP abierto, pero la impresora no envió bytes de respuesta dentro de 1.6s.');
            finish({
              ok: true,
              connected: true,
              hasResponse: false,
              message:
                protocol === 'ESCPOS'
                  ? `Puerto TCP ${rawHost}:${portNum} abierto y accesible (muchas térmicas LAN aceptan impresión sin responder a DLE EOT por socket).`
                  : `Puerto TCP ${rawHost}:${portNum} abierto, pero no respondió trama fiscal. Verifique si requiere spooler/driver local o cargue el serial manualmente.`,
            });
          }
        }, 1600);
      });

      socket.on('data', (chunk: Buffer) => {
        receivedChunks.push(chunk);
      });

      socket.on('timeout', () => {
        pushLog(`Tiempo de espera agotado al conectar con ${rawHost}:${portNum}.`);
        finish({
          ok: false,
          connected: false,
          hasResponse: false,
          errorCode: 'ETIMEDOUT',
          message: `No hubo respuesta en ${rawHost}:${portNum} (tiempo agotado). Verifique que la impresora esté encendida, en la misma red que el servidor y sin firewall bloqueando el puerto.`,
        });
      });

      socket.on('error', (err: NodeJS.ErrnoException) => {
        const code = err.code || 'SOCKET_ERROR';
        pushLog(`Error de socket TCP (${code}): ${err.message}`);
        let friendly = `No se pudo conectar a ${rawHost}:${portNum} (${err.message}).`;
        if (code === 'ECONNREFUSED') {
          friendly = `Conexión rechazada por ${rawHost}:${portNum}. El puerto no está escuchando o la impresora no tiene servicio TCP activo.`;
        } else if (code === 'ENOTFOUND') {
          friendly = `No se encontró el host "${rawHost}". Verifique la dirección IP ingresada.`;
        } else if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
          friendly = `La dirección ${rawHost} no es alcanzable desde este servidor. Recuerde que un servidor en la nube no ve IPs privadas LAN (192.168.x.x) sin VPN/túnel; para equipos locales USB/COM use WebSerial en Chrome/Edge.`;
        }
        finish({
          ok: false,
          connected: false,
          hasResponse: false,
          errorCode: code,
          message: friendly,
        });
      });

      socket.connect(portNum, rawHost);
    });

    res.json({ ...probeResult, logs });
  });

  app.post('/api/printers/print-raw', requireAuth, async (req, res) => {
    const body = req.body as {
      host?: string;
      port?: number;
      dataBase64?: string;
      timeoutMs?: number;
    };

    const rawHost = String(body.host || '').trim();
    const isValidHost =
      /^[a-zA-Z0-9.-]{1,253}$/.test(rawHost) || /^[a-fA-F0-9:]{2,45}$/.test(rawHost);
    if (!rawHost || !isValidHost || rawHost.startsWith('-')) {
      res.status(400).json({ ok: false, message: 'Dirección IP inválida para impresión directa LAN.' });
      return;
    }

    const portNum = Number(body.port || 9100);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      res.status(400).json({ ok: false, message: 'Puerto TCP inválido (use 9100 para ESC/POS).' });
      return;
    }

    const b64 = String(body.dataBase64 || '');
    if (!b64 || b64.length > 90000) {
      res.status(400).json({ ok: false, message: 'Datos de ticket vacíos o demasiado grandes (máx. 64 KB).' });
      return;
    }

    let rawBuffer: Buffer;
    try {
      rawBuffer = Buffer.from(b64, 'base64');
    } catch {
      res.status(400).json({ ok: false, message: 'Formato base64 inválido para envío ESC/POS.' });
      return;
    }
    if (rawBuffer.length === 0 || rawBuffer.length > 65536) {
      res.status(400).json({ ok: false, message: 'Trama binaria inválida.' });
      return;
    }

    const timeoutMs = Math.min(Math.max(Number(body.timeoutMs) || 3000, 1000), 5000);

    const outcome = await new Promise<{ ok: boolean; message: string }>((resolve) => {
      const socket = new net.Socket();
      let settled = false;
      const done = (result: { ok: boolean; message: string }) => {
        if (settled) return;
        settled = true;
        socket.removeAllListeners();
        try {
          socket.destroy();
        } catch {
          // ignore
        }
        resolve(result);
      };

      socket.setTimeout(timeoutMs);
      socket.on('connect', () => {
        socket.write(rawBuffer, (err) => {
          if (err) {
            done({ ok: false, message: `Error al escribir ticket en ${rawHost}:${portNum} (${err.message}).` });
            return;
          }
          socket.end();
          setTimeout(() => {
            done({
              ok: true,
              message: `Ticket ESC/POS (${rawBuffer.length} bytes) enviado correctamente a ${rawHost}:${portNum}.`,
            });
          }, 150);
        });
      });
      socket.on('timeout', () => {
        done({
          ok: false,
          message: `Tiempo agotado al enviar impresión a ${rawHost}:${portNum}. Verifique que la impresora esté encendida y accesible en la red.`,
        });
      });
      socket.on('error', (err: NodeJS.ErrnoException) => {
        done({
          ok: false,
          message: `No se pudo imprimir por red en ${rawHost}:${portNum} (${err.code || err.message}).`,
        });
      });
      socket.connect(portNum, rawHost);
    });

    res.json(outcome);
  });

  app.post('/api/registers', requireAdmin, (req, res) => {
    const reg = req.body as AppBootstrapData['registers'][number];
    const idx = db.registers.findIndex((r) => r.id === reg.id);
    if (idx >= 0) db.registers[idx] = { ...db.registers[idx], ...reg };
    else db.registers.push({ ...reg, id: reg.id || `caja-${Date.now()}`, status: 'CERRADA', openingUsd: 0, openingBs: 0 });
    saveDatabase(db);
    res.json({ registers: db.registers });
  });

  // Users CRUD (Admin only)
  app.post('/api/users', requireAdmin, (req, res) => {
    const u = req.body as UserAccount;
    const idx = db.users.findIndex((x) => x.id === u.id);
    if (idx >= 0) {
      db.users[idx] = { ...db.users[idx], ...u };
    } else {
      db.users.push({
        ...u,
        id: u.id || `usr-${Date.now()}`,
        createdAt: new Date().toISOString(),
        active: true,
      });
    }
    saveDatabase(db);
    res.json({ users: db.users });
  });

  // Local SQLite Database status & hot backup (Admin only)
  app.get('/api/system/database-info', requireAdmin, (_req, res) => {
    try {
      res.json(getSqliteDatabaseInfo());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error leyendo base de datos SQLite.' });
    }
  });

  app.get('/api/system/backup-sqlite', requireAdmin, (_req, res) => {
    try {
      const buffer = createSqliteBackupBuffer();
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      res.setHeader('Content-Type', 'application/x-sqlite3');
      res.setHeader('Content-Disposition', `attachment; filename="zentaly-pos-backup-${stamp}.sqlite"`);
      res.send(buffer);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'No se pudo generar el respaldo SQLite.' });
    }
  });

  // Vite middleware or production static files
  if (process.env.NODE_ENV !== 'production') {
    if (process.env.DISABLE_HMR === undefined || process.env.DISABLE_HMR === '') {
      process.env.DISABLE_HMR = 'true';
    }
    if (process.env.DISABLE_HMR === 'true') {
      app.get('/@vite/client', (_req, res) => {
        res.type('application/javascript').send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  }
  style.textContent = content;
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function injectQuery(url, queryToInject) {
  if (!url || !queryToInject) return url;
  const [pathPart, hashPart] = url.split('#');
  const sep = pathPart.includes('?') ? '&' : '?';
  return pathPart + sep + queryToInject + (hashPart ? '#' + hashPart : '');
}
export function createHotContext() {
  const noop = () => {};
  return {
    data: {},
    accept: noop,
    acceptExports: noop,
    dispose: noop,
    prune: noop,
    invalidate: noop,
    decline: noop,
    on: noop,
    off: noop,
    send: noop,
  };
}
export class ErrorOverlay extends HTMLElement {}
`);
      });
    }
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  const PORT = 3000;
  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`ZENTALY POS server running on http://0.0.0.0:${PORT} (SQLite: ${SQLITE_DB_PATH})`);
  });

  const shutdown = () => {
    server.close(() => {
      closeSqliteDatabase();
      process.exit(0);
    });
    setTimeout(() => {
      closeSqliteDatabase();
      process.exit(0);
    }, 1500).unref();
  };

  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

interface ClientPayload {
  id?: string;
  rifOrCedula: string;
  name: string;
  tier: 'Detal' | 'Contratista' | 'Mayorista' | 'VIP';
  discountPercent: number;
  phone: string;
  address: string;
  email?: string;
  creditLimitUsd: number;
  balanceUsd: number;
  balanceVes: number;
}

startServer();
);
    if (!salt || !expectedHex || !/^[a-f0-9]{128}$/i.test(expectedHex)) return false;
    const actual = scryptSync(suppliedPin, salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    return expected.length === actual.length && timingSafeEqual(actual, expected);
  }
  if (stored !== suppliedPin) return false;
  const salt = randomBytes(16).toString('hex');
  user.pin = `scrypt${salt}${scryptSync(suppliedPin, salt, 64).toString('hex')}`;
  saveDatabase(db);
  return true;
}

function applySaleToDb(saleInput: Omit<SaleRecord, 'id'> & { id?: string }, actor: UserAccount): SaleRecord {
  const nowIso = new Date().toISOString();
  const isFiscal = saleInput.isFiscal && saleInput.documentKind === 'FACTURA_FISCAL';
  const isQuote = saleInput.documentKind === 'COTIZACION';

  let invoiceNumber = saleInput.invoiceNumber;
  let controlNumber = saleInput.controlNumber;

  if (!isQuote) {
    if (isFiscal) {
      const seq = db.settings.nextInvoiceSeq++;
      const ctrl = db.settings.nextControlSeq++;
      invoiceNumber = `F-${String(seq).padStart(8, '0')}`;
      controlNumber = `00-${String(ctrl).padStart(8, '0')}`;
    } else if (saleInput.documentKind === 'NOTA_ENTREGA_NO_FISCAL') {
      const seq = db.settings.nextNoFiscalSeq++;
      invoiceNumber = `NE-${String(seq).padStart(8, '0')}`;
      controlNumber = 'NO-FISCAL';
    }
  }

  const savedSale: SaleRecord = {
    ...saleInput,
    id: saleInput.id || `sale-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    invoiceNumber,
    controlNumber,
    syncedAt: saleInput.offlineCreated ? nowIso : undefined,
  };

  if (!isQuote && savedSale.status === 'COMPLETADA') {
    // Deduct stock & record Kardex
    for (const item of savedSale.items) {
      const prod = db.products.find((p) => p.id === item.productId);
      if (!prod) continue;
      const bucket = isFiscal ? 'fiscal' : 'no_fiscal';
      const prevBal = isFiscal ? prod.stockFiscal : prod.stockNoFiscal;
      const newBal = Math.max(0, Number((prevBal - item.baseQuantity).toFixed(4)));
      if (isFiscal) {
        prod.stockFiscal = newBal;
      } else {
        prod.stockNoFiscal = newBal;
      }
      prod.updatedAt = nowIso;

      const movement: KardexMovement = {
        id: `kdx-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        date: savedSale.date || nowIso,
        productId: prod.id,
        productSku: prod.sku,
        productName: prod.name,
        inventoryBucket: bucket,
        type: isFiscal ? 'VENTA_FISCAL' : 'VENTA_NO_FISCAL',
        referenceDoc: savedSale.invoiceNumber,
        qtyIn: 0,
        qtyOut: item.baseQuantity,
        previousBalance: prevBal,
        newBalance: newBal,
        unitCostUsd: prod.costUsd,
        userId: actor.id,
        userName: actor.name,
        registerId: savedSale.registerId,
        notes: savedSale.offlineCreated ? 'Sincronizado desde facturación offline' : undefined,
      };
      db.kardex.unshift(movement);
    }

    // Update Client credit balance if payment includes CREDITO
    if (savedSale.paymentBreakdown.creditoUsd > 0) {
      const cli = db.clients.find((c) => c.id === savedSale.clientId);
      if (cli) {
        cli.balanceUsd = roundOfficial(cli.balanceUsd + savedSale.paymentBreakdown.creditoUsd, 2);
        cli.balanceVes = roundOfficial(cli.balanceUsd * savedSale.exchangeRateUsed, 2);
      }
    }

    // Update open register session totals
    const register = db.registers.find((r) => r.id === savedSale.registerId);
    if (register?.currentSessionId) {
      const session = db.sessions.find((s) => s.id === register.currentSessionId && s.status === 'ABIERTA');
      if (session) {
        session.salesCount += 1;
        session.totalSalesUsd = roundOfficial(session.totalSalesUsd + savedSale.totalUsd, 2);
        if (isFiscal) {
          session.totalFiscalUsd = roundOfficial(session.totalFiscalUsd + savedSale.totalUsd, 2);
        } else {
          session.totalNoFiscalUsd = roundOfficial(session.totalNoFiscalUsd + savedSale.totalUsd, 2);
        }
        session.byMethod.efectivoUsd = roundOfficial(session.byMethod.efectivoUsd + savedSale.paymentBreakdown.efectivoUsd, 2);
        session.byMethod.efectivoBs = roundOfficial(session.byMethod.efectivoBs + savedSale.paymentBreakdown.efectivoBs, 2);
        session.byMethod.puntoDebitoBs = roundOfficial(session.byMethod.puntoDebitoBs + savedSale.paymentBreakdown.puntoDebitoBs, 2);
        session.byMethod.pagoMovilBs = roundOfficial(session.byMethod.pagoMovilBs + savedSale.paymentBreakdown.pagoMovilBs, 2);
        session.byMethod.zelleUsd = roundOfficial(session.byMethod.zelleUsd + savedSale.paymentBreakdown.zelleUsd, 2);
        session.byMethod.creditoUsd = roundOfficial(session.byMethod.creditoUsd + savedSale.paymentBreakdown.creditoUsd, 2);
        session.expectedUsd = roundOfficial(session.expectedUsd + savedSale.paymentBreakdown.efectivoUsd, 2);
        session.expectedBs = roundOfficial(session.expectedBs + savedSale.paymentBreakdown.efectivoBs, 2);
      }
    }
  }

  db.sales.unshift(savedSale);
  return savedSale;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '4mb' }));

  // Public user list (without PIN) for login selector
  app.get('/api/auth/users', (_req, res) => {
    const publicUsers = db.users
      .filter((u) => u.active)
      .map(({ pin: _pin, ...rest }) => rest);
    res.json({ users: publicUsers, companyName: db.settings.companyName });
  });

  app.post('/api/auth/login', (req, res) => {
    const { username, pin } = req.body as { username?: string; pin?: string };
    const found = db.users.find(
      (u) => u.active && u.username.toLowerCase() === (username || '').trim().toLowerCase() && u.pin === (pin || '').trim(),
    );
    if (!found) {
      res.status(401).json({ error: 'Usuario o PIN incorrecto.' });
      return;
    }
    const { pin: _pin, ...safeUser } = found;
    res.json({ user: safeUser });
  });

  // Bootstrap scoped by user role (cashier does not receive admin-only accounting books or other users' PINs)
  app.get('/api/bootstrap', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const safeUsers = db.users.map(({ pin: _pin, ...rest }) => ({ ...rest, pin: user.role === 'admin' ? _pin : '****' }));
    if (user.role === 'cashier') {
      const ownRegisterId = user.assignedRegisterId;
      res.json({
        settings: db.settings,
        rubros: db.rubros,
        rates: db.rates,
        printers: db.printers,
        registers: db.registers,
        sessions: db.sessions.filter((s) => !ownRegisterId || s.registerId === ownRegisterId),
        users: safeUsers.filter((u) => u.id === user.id),
        products: db.products.filter((p) => p.active),
        clients: db.clients,
        sales: db.sales.filter((s) => s.cashierId === user.id || s.registerId === ownRegisterId).slice(0, 60),
        purchases: [],
        kardex: [],
        zReports: [],
        cashMovements: (db.cashMovements || []).filter((m) => !ownRegisterId || m.registerId === ownRegisterId),
      });
      return;
    }
    res.json({
      ...db,
      cashMovements: db.cashMovements || [],
      users: safeUsers,
    });
  });

  // Record a sale (POS checkout / Quote)
  app.post('/api/sales', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const payload = req.body as Omit<SaleRecord, 'id'>;
    const saved = applySaleToDb(payload, user);
    saveDatabase(db);
    res.json({ sale: saved });
  });

  // Sync offline sales batch
  app.post('/api/sales/sync-offline', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const { sales } = req.body as { sales: Omit<SaleRecord, 'id'>[] };
    if (!Array.isArray(sales)) {
      res.status(400).json({ error: 'Formato inválido de cola offline.' });
      return;
    }
    const synced: SaleRecord[] = [];
    for (const s of sales) {
      synced.push(applySaleToDb({ ...s, offlineCreated: true }, user));
    }
    saveDatabase(db);
    res.json({ synced });
  });

  // Void sale / Nota de Crédito
  app.post('/api/sales/:id/void', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const sale = db.sales.find((s) => s.id === req.params.id);
    if (!sale) {
      res.status(404).json({ error: 'Documento no encontrado.' });
      return;
    }
    if (sale.status === 'ANULADA') {
      res.status(400).json({ error: 'El documento ya se encuentra anulado.' });
      return;
    }
    sale.status = 'ANULADA';
    const nowIso = new Date().toISOString();
    for (const item of sale.items) {
      const prod = db.products.find((p) => p.id === item.productId);
      if (!prod) continue;
      const prevBal = sale.isFiscal ? prod.stockFiscal : prod.stockNoFiscal;
      const newBal = Number((prevBal + item.baseQuantity).toFixed(4));
      if (sale.isFiscal) prod.stockFiscal = newBal;
      else prod.stockNoFiscal = newBal;
      db.kardex.unshift({
        id: `kdx-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        date: nowIso,
        productId: prod.id,
        productSku: prod.sku,
        productName: prod.name,
        inventoryBucket: sale.isFiscal ? 'fiscal' : 'no_fiscal',
        type: 'DEVOLUCION',
        referenceDoc: `NC-${sale.invoiceNumber}`,
        qtyIn: item.baseQuantity,
        qtyOut: 0,
        previousBalance: prevBal,
        newBalance: newBal,
        unitCostUsd: prod.costUsd,
        userId: user.id,
        userName: user.name,
        registerId: sale.registerId,
        notes: 'Anulación / Nota de Crédito',
      });
    }
    saveDatabase(db);
    res.json({ sale });
  });

  // Clients (Cashier & Admin can register/update clients for billing)
  app.post('/api/clients', requireAuth, (req, res) => {
    const clientData = req.body as Omit<ClientPayload, 'id'> & { id?: string };
    const nowIso = new Date().toISOString();
    if (clientData.id) {
      const idx = db.clients.findIndex((c) => c.id === clientData.id);
      if (idx >= 0) {
        db.clients[idx] = { ...db.clients[idx], ...clientData } as typeof db.clients[number];
        saveDatabase(db);
        res.json({ client: db.clients[idx] });
        return;
      }
    }
    const newClient = {
      id: `cli-${Date.now()}`,
      rifOrCedula: clientData.rifOrCedula || 'V-00.000.000',
      name: clientData.name || 'Cliente Nuevo',
      tier: clientData.tier || 'Detal',
      discountPercent: Number(clientData.discountPercent || 0),
      phone: clientData.phone || '',
      address: clientData.address || '',
      email: clientData.email || '',
      creditLimitUsd: Number(clientData.creditLimitUsd || 0),
      balanceUsd: Number(clientData.balanceUsd || 0),
      balanceVes: Number(clientData.balanceVes || 0),
      createdAt: nowIso,
    };
    db.clients.push(newClient);
    saveDatabase(db);
    res.json({ client: newClient });
  });

  app.post('/api/clients/:id/abono', requireAuth, (req, res) => {
    const cli = db.clients.find((c) => c.id === req.params.id);
    if (!cli) {
      res.status(404).json({ error: 'Cliente no encontrado.' });
      return;
    }
    const { amountUsd } = req.body as { amountUsd: number };
    cli.balanceUsd = roundOfficial(cli.balanceUsd - Number(amountUsd || 0), 2);
    cli.balanceVes = roundOfficial(cli.balanceUsd * db.rates.bcvUsd, 2);
    saveDatabase(db);
    res.json({ client: cli });
  });

  // Cash Register Open & Close (Authorized Cashier for own register or Admin for any)
  app.post('/api/registers/:id/open', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const reg = db.registers.find((r) => r.id === req.params.id);
    if (!reg) {
      res.status(404).json({ error: 'Caja no encontrada.' });
      return;
    }
    if (user.role === 'cashier' && user.assignedRegisterId && user.assignedRegisterId !== reg.id) {
      res.status(403).json({ error: 'No tiene permisos para abrir otra caja.' });
      return;
    }
    const { openingUsd, openingBs } = req.body as { openingUsd: number; openingBs: number };
    const nowIso = new Date().toISOString();
    const sessionId = `sess-${Date.now()}`;
    reg.status = 'ABIERTA';
    reg.currentCashierId = user.id;
    reg.currentCashierName = user.name;
    reg.openedAt = nowIso;
    reg.openingUsd = Number(openingUsd || 0);
    reg.openingBs = Number(openingBs || 0);
    reg.currentSessionId = sessionId;

    const session = {
      id: sessionId,
      registerId: reg.id,
      registerCode: reg.code,
      cashierId: user.id,
      cashierName: user.name,
      openedAt: nowIso,
      openingUsd: reg.openingUsd,
      openingBs: reg.openingBs,
      expectedUsd: reg.openingUsd,
      expectedBs: reg.openingBs,
      salesCount: 0,
      totalSalesUsd: 0,
      totalFiscalUsd: 0,
      totalNoFiscalUsd: 0,
      byMethod: {
        efectivoUsd: 0,
        efectivoBs: 0,
        puntoDebitoBs: 0,
        pagoMovilBs: 0,
        zelleUsd: 0,
        creditoUsd: 0,
      },
      status: 'ABIERTA' as const,
    };
    db.sessions.unshift(session);
    saveDatabase(db);
    res.json({ register: reg, session });
  });

  app.post('/api/registers/:id/close', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const reg = db.registers.find((r) => r.id === req.params.id);
    if (!reg) {
      res.status(404).json({ error: 'Caja no encontrada.' });
      return;
    }
    if (user.role === 'cashier' && user.assignedRegisterId && user.assignedRegisterId !== reg.id) {
      res.status(403).json({ error: 'No tiene permisos para cerrar otra caja.' });
      return;
    }
    const { countedUsd, countedBs, notes } = req.body as { countedUsd: number; countedBs: number; notes?: string };
    const session = db.sessions.find((s) => s.id === reg.currentSessionId);
    const nowIso = new Date().toISOString();
    if (session) {
      session.closedAt = nowIso;
      session.countedUsd = Number(countedUsd || 0);
      session.countedBs = Number(countedBs || 0);
      session.differenceUsd = roundOfficial(session.countedUsd - session.expectedUsd, 2);
      session.differenceBs = roundOfficial(session.countedBs - session.expectedBs, 2);
      session.status = 'CERRADA';
      session.notes = notes;
    }
    reg.status = 'CERRADA';
    reg.currentSessionId = undefined;
    reg.currentCashierId = undefined;
    reg.currentCashierName = undefined;
    saveDatabase(db);
    res.json({ register: reg, session });
  });

  // Cash Drawer Movement (Ingreso / Retiro Boveda / Gasto Caja Chica)
  app.post('/api/registers/:id/movement', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const reg = db.registers.find((r) => r.id === req.params.id);
    if (!reg) {
      res.status(404).json({ error: 'Caja no encontrada.' });
      return;
    }
    if (user.role === 'cashier' && user.assignedRegisterId && user.assignedRegisterId !== reg.id) {
      res.status(403).json({ error: 'No tiene permisos para operar otra caja.' });
      return;
    }
    const { type, currency, amount, reason } = req.body as {
      type: 'INGRESO_EFECTIVO' | 'RETIRO_BOVEDA' | 'GASTO_CAJA_CHICA';
      currency: 'USD' | 'VES';
      amount: number;
      reason: string;
    };
    const amt = Math.max(0, Number(amount || 0));
    const movement = {
      id: `cm-${Date.now()}`,
      registerId: reg.id,
      registerCode: reg.code,
      sessionId: reg.currentSessionId,
      date: new Date().toISOString(),
      type,
      currency,
      amount: amt,
      reason: reason || 'Movimiento de caja',
      userId: user.id,
      userName: user.name,
    };
    if (!db.cashMovements) db.cashMovements = [];
    db.cashMovements.unshift(movement);

    if (reg.currentSessionId) {
      const session = db.sessions.find((s) => s.id === reg.currentSessionId && s.status === 'ABIERTA');
      if (session) {
        const delta = type === 'INGRESO_EFECTIVO' ? amt : -amt;
        if (currency === 'USD') {
          session.expectedUsd = roundOfficial(session.expectedUsd + delta, 2);
        } else {
          session.expectedBs = roundOfficial(session.expectedBs + delta, 2);
        }
      }
    }
    saveDatabase(db);
    res.json({ movement });
  });

  // Issue Fiscal Z Report (Admin only)
  app.post('/api/reports/z', requireAdmin, (req, res) => {
    const user = getRequestUser(req)!;
    const { registerId } = req.body as { registerId: string };
    const reg = db.registers.find((r) => r.id === registerId);
    if (!reg) {
      res.status(404).json({ error: 'Caja no encontrada.' });
      return;
    }
    const printer = db.printers.find((p) => p.id === reg.printerId);
    const todayPrefix = new Date().toISOString().slice(0, 10);
    const fiscalSales = db.sales.filter(
      (s) =>
        s.registerId === reg.id &&
        s.isFiscal &&
        s.documentKind === 'FACTURA_FISCAL' &&
        !s.zReportNumber &&
        s.date.slice(0, 10) <= todayPrefix,
    );

    const zNum = `Z-${String(db.settings.nextZSeq++).padStart(4, '0')}`;
    const rate = db.rates.bcvUsd;
    const exemptUsd = fiscalSales.reduce((acc, s) => acc + (s.status === 'COMPLETADA' ? s.exemptBaseUsd : 0), 0);
    const base16Usd = fiscalSales.reduce((acc, s) => acc + (s.status === 'COMPLETADA' ? s.taxableBase16Usd : 0), 0);
    const iva16Usd = fiscalSales.reduce((acc, s) => acc + (s.status === 'COMPLETADA' ? s.iva16Usd : 0), 0);
    const igtf3Usd = fiscalSales.reduce((acc, s) => acc + (s.status === 'COMPLETADA' ? s.igtf3Usd : 0), 0);
    const totalUsd = fiscalSales.reduce((acc, s) => acc + (s.status === 'COMPLETADA' ? s.totalUsd : 0), 0);
    const creditNotesCount = fiscalSales.filter((s) => s.status === 'ANULADA').length;

    for (const s of fiscalSales) {
      s.zReportNumber = zNum;
    }

    const sortedInvoices = [...fiscalSales].sort((a, b) => a.invoiceNumber.localeCompare(b.invoiceNumber));
    const zReport: ZReport = {
      id: `z-${Date.now()}`,
      zNumber: zNum,
      registerId: reg.id,
      registerCode: reg.code,
      printerModel: printer?.brandLabel || 'Impresora Fiscal',
      printerSerial: printer?.serialNumber || 'N/A',
      issuedAt: new Date().toISOString(),
      issuedBy: user.name,
      firstInvoice: sortedInvoices[0]?.invoiceNumber || 'SIN MOVIMIENTO',
      lastInvoice: sortedInvoices[sortedInvoices.length - 1]?.invoiceNumber || 'SIN MOVIMIENTO',
      invoicesCount: fiscalSales.length,
      creditNotesCount,
      exemptSalesBs: roundOfficial(exemptUsd * rate, 2),
      taxableBase16Bs: roundOfficial(base16Usd * rate, 2),
      iva16Bs: roundOfficial(iva16Usd * rate, 2),
      igtf3Bs: roundOfficial(igtf3Usd * rate, 2),
      totalSalesBs: roundOfficial(totalUsd * rate, 2),
      totalSalesUsd: roundOfficial(totalUsd, 2),
      exchangeRateUsed: rate,
    };

    db.zReports.unshift(zReport);
    saveDatabase(db);
    res.json({ zReport });
  });

  // Products CRUD (Admin only)
  app.post('/api/products', requireAdmin, (req, res) => {
    const p = req.body as Product;
    const nowIso = new Date().toISOString();
    const existingIdx = db.products.findIndex((item) => item.id === p.id);
    if (existingIdx >= 0) {
      db.products[existingIdx] = { ...p, updatedAt: nowIso };
      saveDatabase(db);
      res.json({ product: db.products[existingIdx] });
      return;
    }
    const created: Product = {
      ...p,
      id: p.id || `prod-${Date.now()}`,
      active: true,
      updatedAt: nowIso,
    };
    db.products.unshift(created);
    saveDatabase(db);
    res.json({ product: created });
  });

  app.delete('/api/products/:id', requireAdmin, (req, res) => {
    const prod = db.products.find((p) => p.id === req.params.id);
    if (!prod) {
      res.status(404).json({ error: 'Producto no encontrado.' });
      return;
    }
    prod.active = false;
    saveDatabase(db);
    res.json({ ok: true });
  });

  // Inventory Movements & Dual Stock Transfers (Admin only)
  app.post('/api/inventory/move', requireAdmin, (req, res) => {
    const user = getRequestUser(req)!;
    const {
      productId,
      movementType,
      inventoryBucket,
      quantity,
      referenceDoc,
      notes,
    } = req.body as {
      productId: string;
      movementType: 'AJUSTE_ENTRADA' | 'AJUSTE_SALIDA' | 'TRASLADO_A_FISCAL' | 'TRASLADO_A_NO_FISCAL' | 'AUTOCONSUMO' | 'RETIRO';
      inventoryBucket: 'fiscal' | 'no_fiscal';
      quantity: number;
      referenceDoc: string;
      notes?: string;
    };

    const prod = db.products.find((p) => p.id === productId);
    if (!prod) {
      res.status(404).json({ error: 'Producto no encontrado.' });
      return;
    }

    const qty = Math.max(0, Number(quantity || 0));
    const nowIso = new Date().toISOString();

    if (movementType === 'TRASLADO_A_FISCAL') {
      const prevNoFiscal = prod.stockNoFiscal;
      const prevFiscal = prod.stockFiscal;
      const actualMove = Math.min(qty, prevNoFiscal);
      prod.stockNoFiscal = Number((prevNoFiscal - actualMove).toFixed(4));
      prod.stockFiscal = Number((prevFiscal + actualMove).toFixed(4));
      db.kardex.unshift(
        {
          id: `kdx-${Date.now()}-a`,
          date: nowIso,
          productId: prod.id,
          productSku: prod.sku,
          productName: prod.name,
          inventoryBucket: 'no_fiscal',
          type: 'TRASLADO_A_FISCAL',
          referenceDoc: referenceDoc || 'TRASLADO-INT',
          qtyIn: 0,
          qtyOut: actualMove,
          previousBalance: prevNoFiscal,
          newBalance: prod.stockNoFiscal,
          unitCostUsd: prod.costUsd,
          userId: user.id,
          userName: user.name,
          notes: notes || 'Traslado de No Fiscal a Fiscal',
        },
        {
          id: `kdx-${Date.now()}-b`,
          date: nowIso,
          productId: prod.id,
          productSku: prod.sku,
          productName: prod.name,
          inventoryBucket: 'fiscal',
          type: 'TRASLADO_A_FISCAL',
          referenceDoc: referenceDoc || 'TRASLADO-INT',
          qtyIn: actualMove,
          qtyOut: 0,
          previousBalance: prevFiscal,
          newBalance: prod.stockFiscal,
          unitCostUsd: prod.costUsd,
          userId: user.id,
          userName: user.name,
          notes: notes || 'Ingreso por traslado desde No Fiscal',
        },
      );
    } else if (movementType === 'TRASLADO_A_NO_FISCAL') {
      const prevFiscal = prod.stockFiscal;
      const prevNoFiscal = prod.stockNoFiscal;
      const actualMove = Math.min(qty, prevFiscal);
      prod.stockFiscal = Number((prevFiscal - actualMove).toFixed(4));
      prod.stockNoFiscal = Number((prevNoFiscal + actualMove).toFixed(4));
      db.kardex.unshift(
        {
          id: `kdx-${Date.now()}-a`,
          date: nowIso,
          productId: prod.id,
          productSku: prod.sku,
          productName: prod.name,
          inventoryBucket: 'fiscal',
          type: 'TRASLADO_A_NO_FISCAL',
          referenceDoc: referenceDoc || 'TRASLADO-INT',
          qtyIn: 0,
          qtyOut: actualMove,
          previousBalance: prevFiscal,
          newBalance: prod.stockFiscal,
          unitCostUsd: prod.costUsd,
          userId: user.id,
          userName: user.name,
          notes: notes || 'Traslado de Fiscal a No Fiscal',
        },
        {
          id: `kdx-${Date.now()}-b`,
          date: nowIso,
          productId: prod.id,
          productSku: prod.sku,
          productName: prod.name,
          inventoryBucket: 'no_fiscal',
          type: 'TRASLADO_A_NO_FISCAL',
          referenceDoc: referenceDoc || 'TRASLADO-INT',
          qtyIn: actualMove,
          qtyOut: 0,
          previousBalance: prevNoFiscal,
          newBalance: prod.stockNoFiscal,
          unitCostUsd: prod.costUsd,
          userId: user.id,
          userName: user.name,
          notes: notes || 'Ingreso por traslado desde Fiscal',
        },
      );
    } else {
      const prev = inventoryBucket === 'fiscal' ? prod.stockFiscal : prod.stockNoFiscal;
      const next =
        movementType === 'AJUSTE_ENTRADA'
          ? Number((prev + qty).toFixed(4))
          : Math.max(0, Number((prev - qty).toFixed(4)));
      if (inventoryBucket === 'fiscal') prod.stockFiscal = next;
      else prod.stockNoFiscal = next;
      db.kardex.unshift({
        id: `kdx-${Date.now()}`,
        date: nowIso,
        productId: prod.id,
        productSku: prod.sku,
        productName: prod.name,
        inventoryBucket,
        type: movementType,
        referenceDoc: referenceDoc || 'AJUSTE-INV',
        qtyIn: movementType === 'AJUSTE_ENTRADA' ? qty : 0,
        qtyOut: movementType === 'AJUSTE_ENTRADA' ? 0 : qty,
        previousBalance: prev,
        newBalance: next,
        unitCostUsd: prod.costUsd,
        userId: user.id,
        userName: user.name,
        notes,
      });
    }

    prod.updatedAt = nowIso;
    saveDatabase(db);
    res.json({ product: prod, kardex: db.kardex.slice(0, 120) });
  });

  // Purchases (Libro de Compras + Stock & Kardex entry) - Admin only
  app.post('/api/purchases', requireAdmin, (req, res) => {
    const user = getRequestUser(req)!;
    const input = req.body as Omit<PurchaseRecord, 'id' | 'createdBy'>;
    const nowIso = new Date().toISOString();
    const purchase: PurchaseRecord = {
      ...input,
      id: `pur-${Date.now()}`,
      createdBy: user.name,
    };

    for (const item of purchase.items) {
      const prod = db.products.find((p) => p.id === item.productId);
      if (!prod) continue;
      const prevBal = purchase.isFiscal ? prod.stockFiscal : prod.stockNoFiscal;
      const newBal = Number((prevBal + item.quantity).toFixed(4));
      if (purchase.isFiscal) prod.stockFiscal = newBal;
      else prod.stockNoFiscal = newBal;
      prod.costUsd = item.unitCostUsd;
      prod.updatedAt = nowIso;

      db.kardex.unshift({
        id: `kdx-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        date: purchase.date || nowIso,
        productId: prod.id,
        productSku: prod.sku,
        productName: prod.name,
        inventoryBucket: purchase.isFiscal ? 'fiscal' : 'no_fiscal',
        type: purchase.isFiscal ? 'COMPRA_FISCAL' : 'COMPRA_NO_FISCAL',
        referenceDoc: `FAC-COMP ${purchase.invoiceNumber}`,
        qtyIn: item.quantity,
        qtyOut: 0,
        previousBalance: prevBal,
        newBalance: newBal,
        unitCostUsd: item.unitCostUsd,
        userId: user.id,
        userName: user.name,
        notes: purchase.supplierName,
      });
    }

    db.purchases.unshift(purchase);
    saveDatabase(db);
    res.json({ purchase });
  });

  // BCV & Exchange Rates (Admin only)
  app.post('/api/rates', requireAdmin, (req, res) => {
    const user = getRequestUser(req)!;
    const { bcvUsd, bcvEur, referentialUsd, activeRateSource } = req.body as {
      bcvUsd: number;
      bcvEur: number;
      referentialUsd: number;
      activeRateSource: 'BCV_USD' | 'BCV_EUR' | 'REFERENCIAL';
    };
    const nowIso = new Date().toISOString();
    const roundedUsd = roundOfficial(Number(bcvUsd), 2);
    const roundedEur = roundOfficial(Number(bcvEur), 2);
    const roundedRef = roundOfficial(Number(referentialUsd), 2);
    db.rates.bcvUsd = roundedUsd;
    db.rates.bcvEur = roundedEur;
    db.rates.referentialUsd = roundedRef;
    db.rates.rawBcvUsd = undefined;
    db.rates.rawBcvEur = undefined;
    db.rates.apiSourceUrl = undefined;
    db.rates.activeRateSource = activeRateSource || db.rates.activeRateSource;
    db.rates.updatedAt = nowIso;
    db.rates.updatedBy = user.name;
    db.rates.history.unshift({
      date: nowIso,
      bcvUsd: db.rates.bcvUsd,
      bcvEur: db.rates.bcvEur,
      referentialUsd: db.rates.referentialUsd,
      source: 'Actualización Manual Admin (Redondeo oficial)',
    });
    saveDatabase(db);
    res.json({ rates: db.rates });
  });

  app.post('/api/rates/fetch-bcv', requireAdmin, async (req, res) => {
    const user = getRequestUser(req)!;
    const candidateEndpoints = [
      'https://bcv.today/api/rate.json',
      'https://bcv.today/api/v1/rate.json',
    ];

    let payload: {
      USD?: number;
      EUR?: number;
      effective_date?: string;
      date?: string;
      updated_at?: string;
    } | null = null;
    let endpointUsed = '';

    for (const url of candidateEndpoints) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      try {
        const response = await fetch(url, {
          signal: controller.signal,
          headers: { Accept: 'application/json' },
        });
        clearTimeout(timer);
        if (!response.ok) continue;
        const contentType = response.headers.get('content-type') || '';
        if (!contentType.toLowerCase().includes('json')) continue;
        const json = (await response.json()) as {
          USD?: number;
          EUR?: number;
          effective_date?: string;
          date?: string;
          updated_at?: string;
        };
        if (typeof json.USD === 'number' && Number.isFinite(json.USD) && json.USD > 0) {
          payload = json;
          endpointUsed = url;
          break;
        }
      } catch {
        clearTimeout(timer);
      }
    }

    const nowIso = new Date().toISOString();
    if (payload && typeof payload.USD === 'number') {
      const rawUsd = roundOfficial(payload.USD, 4);
      const roundedUsd = roundOfficial(payload.USD, 2);
      const hasRealEur =
        typeof payload.EUR === 'number' && Number.isFinite(payload.EUR) && payload.EUR > 0;
      const rawEur = hasRealEur ? roundOfficial(payload.EUR!, 4) : db.rates.rawBcvEur;
      const roundedEur = hasRealEur ? roundOfficial(payload.EUR!, 2) : db.rates.bcvEur;
      const effectiveDate = payload.effective_date || payload.date || nowIso.slice(0, 10);

      db.rates.bcvUsd = roundedUsd;
      db.rates.bcvEur = roundedEur;
      db.rates.rawBcvUsd = rawUsd;
      db.rates.rawBcvEur = rawEur;
      db.rates.effectiveDate = effectiveDate;
      db.rates.apiSourceUrl = endpointUsed;
      db.rates.updatedAt = payload.updated_at || nowIso;
      db.rates.updatedBy = `${user.name} (bcv.today)`;
      db.rates.history.unshift({
        date: nowIso,
        bcvUsd: db.rates.bcvUsd,
        bcvEur: db.rates.bcvEur,
        referentialUsd: db.rates.referentialUsd,
        source: `bcv.today (${endpointUsed === 'https://bcv.today/api/v1/rate.json' ? 'API v1' : 'API'}) · Valor ${effectiveDate}`,
      });
      saveDatabase(db);
      res.json({
        rates: db.rates,
        synced: true,
        endpointUsed,
        effectiveDate,
        message: `Tasa sincronizada con ${endpointUsed} (fecha valor ${effectiveDate}) y redondeo matemático oficial.`,
      });
      return;
    }

    res.json({
      rates: db.rates,
      synced: false,
      message:
        'No fue posible conectar con https://bcv.today/api/rate.json ni con el endpoint oficial v1; se mantiene la tasa local vigente.',
    });
  });

  // Dynamic Rubro & Settings (Admin only)
  app.post('/api/settings/rubro', requireAdmin, (req, res) => {
    const { activeRubroId, rubros, settings } = req.body as {
      activeRubroId?: string;
      rubros?: AppBootstrapData['rubros'];
      settings?: Partial<AppBootstrapData['settings']>;
    };
    if (activeRubroId) db.settings.activeRubroId = activeRubroId;
    if (rubros) db.rubros = rubros;
    if (settings) db.settings = { ...db.settings, ...settings };
    saveDatabase(db);
    res.json({ settings: db.settings, rubros: db.rubros });
  });

  // Printers & Registers (Admin only)
  app.post('/api/printers', requireAdmin, (req, res) => {
    const printer = req.body as AppBootstrapData['printers'][number];
    const idx = db.printers.findIndex((p) => p.id === printer.id);
    if (idx >= 0) db.printers[idx] = printer;
    else db.printers.push({ ...printer, id: printer.id || `prt-${Date.now()}` });
    saveDatabase(db);
    res.json({ printers: db.printers });
  });

  app.delete('/api/printers/:id', requireAdmin, (req, res) => {
    const { id } = req.params;
    const before = db.printers.length;
    db.printers = db.printers.filter((p) => p.id !== id);
    if (db.printers.length === before) {
      res.status(404).json({ error: 'Impresora no encontrada.' });
      return;
    }
    saveDatabase(db);
    res.json({ printers: db.printers });
  });

  app.post('/api/printers/probe', requireAdmin, async (req, res) => {
    const body = req.body as {
      host?: string;
      port?: number;
      brand?: PrinterBrand;
      protocol?: PrinterProtocol;
      timeoutMs?: number;
    };

    const rawHost = String(body.host || '').trim();
    // Strict validation: only valid IPv4/IPv6/hostname, no schemes/spaces/slashes
    const isValidHost =
      /^[a-zA-Z0-9.-]{1,253}$/.test(rawHost) || /^[a-fA-F0-9:]{2,45}$/.test(rawHost);
    if (!rawHost || !isValidHost || rawHost.startsWith('-')) {
      res.status(400).json({
        ok: false,
        connected: false,
        errorCode: 'INVALID_HOST',
        message: 'Dirección IP o nombre de host inválido. Use una IP local (ej. 192.168.1.50).',
        logs: ['Host rechazado por validación de formato.'],
      });
      return;
    }

    const catalogEntry = body.brand ? getCatalogEntry(body.brand) : undefined;
    const protocol: PrinterProtocol = body.protocol || catalogEntry?.protocol || 'ESCPOS';
    const portNum = Number(body.port || catalogEntry?.defaultTcpPort || 9100);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      res.status(400).json({
        ok: false,
        connected: false,
        errorCode: 'INVALID_PORT',
        message: 'Puerto TCP inválido. Debe estar entre 1 y 65535 (ej. 9100 o 1600).',
        logs: ['Puerto TCP fuera de rango permitido.'],
      });
      return;
    }

    const timeoutMs = Math.min(Math.max(Number(body.timeoutMs) || 2500, 800), 4500);
    const logs: string[] = [];
    const stamp = () => new Date().toLocaleTimeString('es-VE', { hour12: false });
    const pushLog = (m: string) => logs.push(`[${stamp()}] ${m}`);

    pushLog(`Iniciando socket TCP real hacia ${rawHost}:${portNum} (protocolo ${protocol}, timeout ${timeoutMs}ms)...`);

    const frames = getProbeFramesForProtocol(protocol);

    const probeResult = await new Promise<{
      ok: boolean;
      connected: boolean;
      hasResponse: boolean;
      responseHex?: string;
      responseAscii?: string;
      detectedSerial?: string;
      errorCode?: string;
      message: string;
    }>((resolve) => {
      const socket = new net.Socket();
      const receivedChunks: Buffer[] = [];
      let settled = false;
      let collectTimer: ReturnType<typeof setTimeout> | undefined;

      const finish = (payload: {
        ok: boolean;
        connected: boolean;
        hasResponse: boolean;
        responseHex?: string;
        responseAscii?: string;
        detectedSerial?: string;
        errorCode?: string;
        message: string;
      }) => {
        if (settled) return;
        settled = true;
        if (collectTimer) clearTimeout(collectTimer);
        socket.removeAllListeners();
        try {
          socket.destroy();
        } catch {
          // ignore
        }
        resolve(payload);
      };

      socket.setTimeout(timeoutMs);

      socket.on('connect', () => {
        pushLog(`Conexión TCP establecida con ${rawHost}:${portNum}.`);
        for (const f of frames) {
          pushLog(`Enviando ${f.label}: ${bytesToHex(f.bytes)}`);
          socket.write(Buffer.from(f.bytes));
        }
        // Wait up to 1600ms for real response bytes from the printer
        collectTimer = setTimeout(() => {
          const merged = Buffer.concat(receivedChunks);
          if (merged.length > 0) {
            const arr = new Uint8Array(merged);
            const hex = bytesToHex(arr);
            const ascii = bytesToPrintableAscii(arr);
            const detectedSerial = parseFiscalSerialFromBytes(arr, protocol);
            pushLog(`Respuesta real recibida (${arr.length} bytes): ${hex}`);
            if (detectedSerial) {
              pushLog(`Serial fiscal detectado automáticamente: ${detectedSerial}`);
            }
            finish({
              ok: true,
              connected: true,
              hasResponse: true,
              responseHex: hex,
              responseAscii: ascii,
              detectedSerial,
              message: detectedSerial
                ? `Conexión TCP exitosa e impresora respondió (${arr.length} bytes). Serial detectado: ${detectedSerial}.`
                : protocol === 'ESCPOS'
                ? `Conexión TCP exitosa con impresora térmica ESC/POS (${arr.length} bytes recibidos).`
                : `Conexión TCP exitosa (${arr.length} bytes), pero no se encontró serial fiscal legible. Ingréselo manualmente.`,
            });
          } else {
            pushLog('Puerto TCP abierto, pero la impresora no envió bytes de respuesta dentro de 1.6s.');
            finish({
              ok: true,
              connected: true,
              hasResponse: false,
              message:
                protocol === 'ESCPOS'
                  ? `Puerto TCP ${rawHost}:${portNum} abierto y accesible (muchas térmicas LAN aceptan impresión sin responder a DLE EOT por socket).`
                  : `Puerto TCP ${rawHost}:${portNum} abierto, pero no respondió trama fiscal. Verifique si requiere spooler/driver local o cargue el serial manualmente.`,
            });
          }
        }, 1600);
      });

      socket.on('data', (chunk: Buffer) => {
        receivedChunks.push(chunk);
      });

      socket.on('timeout', () => {
        pushLog(`Tiempo de espera agotado al conectar con ${rawHost}:${portNum}.`);
        finish({
          ok: false,
          connected: false,
          hasResponse: false,
          errorCode: 'ETIMEDOUT',
          message: `No hubo respuesta en ${rawHost}:${portNum} (tiempo agotado). Verifique que la impresora esté encendida, en la misma red que el servidor y sin firewall bloqueando el puerto.`,
        });
      });

      socket.on('error', (err: NodeJS.ErrnoException) => {
        const code = err.code || 'SOCKET_ERROR';
        pushLog(`Error de socket TCP (${code}): ${err.message}`);
        let friendly = `No se pudo conectar a ${rawHost}:${portNum} (${err.message}).`;
        if (code === 'ECONNREFUSED') {
          friendly = `Conexión rechazada por ${rawHost}:${portNum}. El puerto no está escuchando o la impresora no tiene servicio TCP activo.`;
        } else if (code === 'ENOTFOUND') {
          friendly = `No se encontró el host "${rawHost}". Verifique la dirección IP ingresada.`;
        } else if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
          friendly = `La dirección ${rawHost} no es alcanzable desde este servidor. Recuerde que un servidor en la nube no ve IPs privadas LAN (192.168.x.x) sin VPN/túnel; para equipos locales USB/COM use WebSerial en Chrome/Edge.`;
        }
        finish({
          ok: false,
          connected: false,
          hasResponse: false,
          errorCode: code,
          message: friendly,
        });
      });

      socket.connect(portNum, rawHost);
    });

    res.json({ ...probeResult, logs });
  });

  app.post('/api/printers/print-raw', requireAuth, async (req, res) => {
    const body = req.body as {
      host?: string;
      port?: number;
      dataBase64?: string;
      timeoutMs?: number;
    };

    const rawHost = String(body.host || '').trim();
    const isValidHost =
      /^[a-zA-Z0-9.-]{1,253}$/.test(rawHost) || /^[a-fA-F0-9:]{2,45}$/.test(rawHost);
    if (!rawHost || !isValidHost || rawHost.startsWith('-')) {
      res.status(400).json({ ok: false, message: 'Dirección IP inválida para impresión directa LAN.' });
      return;
    }

    const portNum = Number(body.port || 9100);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      res.status(400).json({ ok: false, message: 'Puerto TCP inválido (use 9100 para ESC/POS).' });
      return;
    }

    const b64 = String(body.dataBase64 || '');
    if (!b64 || b64.length > 90000) {
      res.status(400).json({ ok: false, message: 'Datos de ticket vacíos o demasiado grandes (máx. 64 KB).' });
      return;
    }

    let rawBuffer: Buffer;
    try {
      rawBuffer = Buffer.from(b64, 'base64');
    } catch {
      res.status(400).json({ ok: false, message: 'Formato base64 inválido para envío ESC/POS.' });
      return;
    }
    if (rawBuffer.length === 0 || rawBuffer.length > 65536) {
      res.status(400).json({ ok: false, message: 'Trama binaria inválida.' });
      return;
    }

    const timeoutMs = Math.min(Math.max(Number(body.timeoutMs) || 3000, 1000), 5000);

    const outcome = await new Promise<{ ok: boolean; message: string }>((resolve) => {
      const socket = new net.Socket();
      let settled = false;
      const done = (result: { ok: boolean; message: string }) => {
        if (settled) return;
        settled = true;
        socket.removeAllListeners();
        try {
          socket.destroy();
        } catch {
          // ignore
        }
        resolve(result);
      };

      socket.setTimeout(timeoutMs);
      socket.on('connect', () => {
        socket.write(rawBuffer, (err) => {
          if (err) {
            done({ ok: false, message: `Error al escribir ticket en ${rawHost}:${portNum} (${err.message}).` });
            return;
          }
          socket.end();
          setTimeout(() => {
            done({
              ok: true,
              message: `Ticket ESC/POS (${rawBuffer.length} bytes) enviado correctamente a ${rawHost}:${portNum}.`,
            });
          }, 150);
        });
      });
      socket.on('timeout', () => {
        done({
          ok: false,
          message: `Tiempo agotado al enviar impresión a ${rawHost}:${portNum}. Verifique que la impresora esté encendida y accesible en la red.`,
        });
      });
      socket.on('error', (err: NodeJS.ErrnoException) => {
        done({
          ok: false,
          message: `No se pudo imprimir por red en ${rawHost}:${portNum} (${err.code || err.message}).`,
        });
      });
      socket.connect(portNum, rawHost);
    });

    res.json(outcome);
  });

  app.post('/api/registers', requireAdmin, (req, res) => {
    const reg = req.body as AppBootstrapData['registers'][number];
    const idx = db.registers.findIndex((r) => r.id === reg.id);
    if (idx >= 0) db.registers[idx] = { ...db.registers[idx], ...reg };
    else db.registers.push({ ...reg, id: reg.id || `caja-${Date.now()}`, status: 'CERRADA', openingUsd: 0, openingBs: 0 });
    saveDatabase(db);
    res.json({ registers: db.registers });
  });

  // Users CRUD (Admin only)
  app.post('/api/users', requireAdmin, (req, res) => {
    const u = req.body as UserAccount;
    const idx = db.users.findIndex((x) => x.id === u.id);
    if (idx >= 0) {
      db.users[idx] = { ...db.users[idx], ...u };
    } else {
      db.users.push({
        ...u,
        id: u.id || `usr-${Date.now()}`,
        createdAt: new Date().toISOString(),
        active: true,
      });
    }
    saveDatabase(db);
    res.json({ users: db.users });
  });

  // Local SQLite Database status & hot backup (Admin only)
  app.get('/api/system/database-info', requireAdmin, (_req, res) => {
    try {
      res.json(getSqliteDatabaseInfo());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error leyendo base de datos SQLite.' });
    }
  });

  app.get('/api/system/backup-sqlite', requireAdmin, (_req, res) => {
    try {
      const buffer = createSqliteBackupBuffer();
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      res.setHeader('Content-Type', 'application/x-sqlite3');
      res.setHeader('Content-Disposition', `attachment; filename="zentaly-pos-backup-${stamp}.sqlite"`);
      res.send(buffer);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'No se pudo generar el respaldo SQLite.' });
    }
  });

  // Vite middleware or production static files
  if (process.env.NODE_ENV !== 'production') {
    if (process.env.DISABLE_HMR === undefined || process.env.DISABLE_HMR === '') {
      process.env.DISABLE_HMR = 'true';
    }
    if (process.env.DISABLE_HMR === 'true') {
      app.get('/@vite/client', (_req, res) => {
        res.type('application/javascript').send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  }
  style.textContent = content;
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function injectQuery(url, queryToInject) {
  if (!url || !queryToInject) return url;
  const [pathPart, hashPart] = url.split('#');
  const sep = pathPart.includes('?') ? '&' : '?';
  return pathPart + sep + queryToInject + (hashPart ? '#' + hashPart : '');
}
export function createHotContext() {
  const noop = () => {};
  return {
    data: {},
    accept: noop,
    acceptExports: noop,
    dispose: noop,
    prune: noop,
    invalidate: noop,
    decline: noop,
    on: noop,
    off: noop,
    send: noop,
  };
}
export class ErrorOverlay extends HTMLElement {}
`);
      });
    }
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  const PORT = 3000;
  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`ZENTALY POS server running on http://0.0.0.0:${PORT} (SQLite: ${SQLITE_DB_PATH})`);
  });

  const shutdown = () => {
    server.close(() => {
      closeSqliteDatabase();
      process.exit(0);
    });
    setTimeout(() => {
      closeSqliteDatabase();
      process.exit(0);
    }, 1500).unref();
  };

  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

interface ClientPayload {
  id?: string;
  rifOrCedula: string;
  name: string;
  tier: 'Detal' | 'Contratista' | 'Mayorista' | 'VIP';
  discountPercent: number;
  phone: string;
  address: string;
  email?: string;
  creditLimitUsd: number;
  balanceUsd: number;
  balanceVes: number;
}

startServer();
)) {
      if (suppliedPin.length > 128) {
        res.status(400).json({ error: 'El PIN excede la longitud permitida.' });
        return;
      }
      const salt = randomBytes(16).toString('hex');
      securePin = `scrypt${salt}${scryptSync(suppliedPin, salt, 64).toString('hex')}`;
    }
    if (!securePin) {
      res.status(400).json({ error: 'Debe establecer un PIN para el usuario.' });
      return;
    }
    if (existing) {
      db.users[idx] = { ...existing, ...u, pin: securePin };
    } else {
      db.users.push({
        ...u,
        pin: securePin,
        id: u.id || `usr-${Date.now()}`,
        createdAt: new Date().toISOString(),
        active: true,
      });
    }
    saveDatabase(db);
    const users = db.users.map(({ pin: _pin, ...safeUser }) => safeUser);
    res.json({ users });
  });

  // Local SQLite Database status & hot backup (Admin only)
  app.get('/api/system/database-info', requireAdmin, (_req, res) => {
    try {
      res.json(getSqliteDatabaseInfo());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error leyendo base de datos SQLite.' });
    }
  });

  app.get('/api/system/backup-sqlite', requireAdmin, (_req, res) => {
    try {
      const buffer = createSqliteBackupBuffer();
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      res.setHeader('Content-Type', 'application/x-sqlite3');
      res.setHeader('Content-Disposition', `attachment; filename="zentaly-pos-backup-${stamp}.sqlite"`);
      res.send(buffer);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'No se pudo generar el respaldo SQLite.' });
    }
  });

  // Vite middleware or production static files
  if (process.env.NODE_ENV !== 'production') {
    if (process.env.DISABLE_HMR === undefined || process.env.DISABLE_HMR === '') {
      process.env.DISABLE_HMR = 'true';
    }
    if (process.env.DISABLE_HMR === 'true') {
      app.get('/@vite/client', (_req, res) => {
        res.type('application/javascript').send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  }
  style.textContent = content;
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function injectQuery(url, queryToInject) {
  if (!url || !queryToInject) return url;
  const [pathPart, hashPart] = url.split('#');
  const sep = pathPart.includes('?') ? '&' : '?';
  return pathPart + sep + queryToInject + (hashPart ? '#' + hashPart : '');
}
export function createHotContext() {
  const noop = () => {};
  return {
    data: {},
    accept: noop,
    acceptExports: noop,
    dispose: noop,
    prune: noop,
    invalidate: noop,
    decline: noop,
    on: noop,
    off: noop,
    send: noop,
  };
}
export class ErrorOverlay extends HTMLElement {}
`);
      });
    }
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  const PORT = 3000;
  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`ZENTALY POS server running on http://0.0.0.0:${PORT} (SQLite: ${SQLITE_DB_PATH})`);
  });

  const shutdown = () => {
    server.close(() => {
      closeSqliteDatabase();
      process.exit(0);
    });
    setTimeout(() => {
      closeSqliteDatabase();
      process.exit(0);
    }, 1500).unref();
  };

  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

interface ClientPayload {
  id?: string;
  rifOrCedula: string;
  name: string;
  tier: 'Detal' | 'Contratista' | 'Mayorista' | 'VIP';
  discountPercent: number;
  phone: string;
  address: string;
  email?: string;
  creditLimitUsd: number;
  balanceUsd: number;
  balanceVes: number;
}

startServer();
)) {
    const [, salt, expectedHex] = stored.split('

function applySaleToDb(saleInput: Omit<SaleRecord, 'id'> & { id?: string }, actor: UserAccount): SaleRecord {
  const nowIso = new Date().toISOString();
  const isFiscal = saleInput.isFiscal && saleInput.documentKind === 'FACTURA_FISCAL';
  const isQuote = saleInput.documentKind === 'COTIZACION';

  let invoiceNumber = saleInput.invoiceNumber;
  let controlNumber = saleInput.controlNumber;

  if (!isQuote) {
    if (isFiscal) {
      const seq = db.settings.nextInvoiceSeq++;
      const ctrl = db.settings.nextControlSeq++;
      invoiceNumber = `F-${String(seq).padStart(8, '0')}`;
      controlNumber = `00-${String(ctrl).padStart(8, '0')}`;
    } else if (saleInput.documentKind === 'NOTA_ENTREGA_NO_FISCAL') {
      const seq = db.settings.nextNoFiscalSeq++;
      invoiceNumber = `NE-${String(seq).padStart(8, '0')}`;
      controlNumber = 'NO-FISCAL';
    }
  }

  const savedSale: SaleRecord = {
    ...saleInput,
    id: saleInput.id || `sale-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    invoiceNumber,
    controlNumber,
    syncedAt: saleInput.offlineCreated ? nowIso : undefined,
  };

  if (!isQuote && savedSale.status === 'COMPLETADA') {
    // Deduct stock & record Kardex
    for (const item of savedSale.items) {
      const prod = db.products.find((p) => p.id === item.productId);
      if (!prod) continue;
      const bucket = isFiscal ? 'fiscal' : 'no_fiscal';
      const prevBal = isFiscal ? prod.stockFiscal : prod.stockNoFiscal;
      const newBal = Math.max(0, Number((prevBal - item.baseQuantity).toFixed(4)));
      if (isFiscal) {
        prod.stockFiscal = newBal;
      } else {
        prod.stockNoFiscal = newBal;
      }
      prod.updatedAt = nowIso;

      const movement: KardexMovement = {
        id: `kdx-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        date: savedSale.date || nowIso,
        productId: prod.id,
        productSku: prod.sku,
        productName: prod.name,
        inventoryBucket: bucket,
        type: isFiscal ? 'VENTA_FISCAL' : 'VENTA_NO_FISCAL',
        referenceDoc: savedSale.invoiceNumber,
        qtyIn: 0,
        qtyOut: item.baseQuantity,
        previousBalance: prevBal,
        newBalance: newBal,
        unitCostUsd: prod.costUsd,
        userId: actor.id,
        userName: actor.name,
        registerId: savedSale.registerId,
        notes: savedSale.offlineCreated ? 'Sincronizado desde facturación offline' : undefined,
      };
      db.kardex.unshift(movement);
    }

    // Update Client credit balance if payment includes CREDITO
    if (savedSale.paymentBreakdown.creditoUsd > 0) {
      const cli = db.clients.find((c) => c.id === savedSale.clientId);
      if (cli) {
        cli.balanceUsd = roundOfficial(cli.balanceUsd + savedSale.paymentBreakdown.creditoUsd, 2);
        cli.balanceVes = roundOfficial(cli.balanceUsd * savedSale.exchangeRateUsed, 2);
      }
    }

    // Update open register session totals
    const register = db.registers.find((r) => r.id === savedSale.registerId);
    if (register?.currentSessionId) {
      const session = db.sessions.find((s) => s.id === register.currentSessionId && s.status === 'ABIERTA');
      if (session) {
        session.salesCount += 1;
        session.totalSalesUsd = roundOfficial(session.totalSalesUsd + savedSale.totalUsd, 2);
        if (isFiscal) {
          session.totalFiscalUsd = roundOfficial(session.totalFiscalUsd + savedSale.totalUsd, 2);
        } else {
          session.totalNoFiscalUsd = roundOfficial(session.totalNoFiscalUsd + savedSale.totalUsd, 2);
        }
        session.byMethod.efectivoUsd = roundOfficial(session.byMethod.efectivoUsd + savedSale.paymentBreakdown.efectivoUsd, 2);
        session.byMethod.efectivoBs = roundOfficial(session.byMethod.efectivoBs + savedSale.paymentBreakdown.efectivoBs, 2);
        session.byMethod.puntoDebitoBs = roundOfficial(session.byMethod.puntoDebitoBs + savedSale.paymentBreakdown.puntoDebitoBs, 2);
        session.byMethod.pagoMovilBs = roundOfficial(session.byMethod.pagoMovilBs + savedSale.paymentBreakdown.pagoMovilBs, 2);
        session.byMethod.zelleUsd = roundOfficial(session.byMethod.zelleUsd + savedSale.paymentBreakdown.zelleUsd, 2);
        session.byMethod.creditoUsd = roundOfficial(session.byMethod.creditoUsd + savedSale.paymentBreakdown.creditoUsd, 2);
        session.expectedUsd = roundOfficial(session.expectedUsd + savedSale.paymentBreakdown.efectivoUsd, 2);
        session.expectedBs = roundOfficial(session.expectedBs + savedSale.paymentBreakdown.efectivoBs, 2);
      }
    }
  }

  db.sales.unshift(savedSale);
  return savedSale;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '4mb' }));

  // Public user list (without PIN) for login selector
  app.get('/api/auth/users', (_req, res) => {
    const publicUsers = db.users
      .filter((u) => u.active)
      .map(({ pin: _pin, ...rest }) => rest);
    res.json({ users: publicUsers, companyName: db.settings.companyName });
  });

  app.post('/api/auth/login', (req, res) => {
    const { username, pin } = req.body as { username?: string; pin?: string };
    const found = db.users.find(
      (u) => u.active && u.username.toLowerCase() === (username || '').trim().toLowerCase() && u.pin === (pin || '').trim(),
    );
    if (!found) {
      res.status(401).json({ error: 'Usuario o PIN incorrecto.' });
      return;
    }
    const { pin: _pin, ...safeUser } = found;
    res.json({ user: safeUser });
  });

  // Bootstrap scoped by user role (cashier does not receive admin-only accounting books or other users' PINs)
  app.get('/api/bootstrap', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const safeUsers = db.users.map(({ pin: _pin, ...rest }) => ({ ...rest, pin: user.role === 'admin' ? _pin : '****' }));
    if (user.role === 'cashier') {
      const ownRegisterId = user.assignedRegisterId;
      res.json({
        settings: db.settings,
        rubros: db.rubros,
        rates: db.rates,
        printers: db.printers,
        registers: db.registers,
        sessions: db.sessions.filter((s) => !ownRegisterId || s.registerId === ownRegisterId),
        users: safeUsers.filter((u) => u.id === user.id),
        products: db.products.filter((p) => p.active),
        clients: db.clients,
        sales: db.sales.filter((s) => s.cashierId === user.id || s.registerId === ownRegisterId).slice(0, 60),
        purchases: [],
        kardex: [],
        zReports: [],
        cashMovements: (db.cashMovements || []).filter((m) => !ownRegisterId || m.registerId === ownRegisterId),
      });
      return;
    }
    res.json({
      ...db,
      cashMovements: db.cashMovements || [],
      users: safeUsers,
    });
  });

  // Record a sale (POS checkout / Quote)
  app.post('/api/sales', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const payload = req.body as Omit<SaleRecord, 'id'>;
    const saved = applySaleToDb(payload, user);
    saveDatabase(db);
    res.json({ sale: saved });
  });

  // Sync offline sales batch
  app.post('/api/sales/sync-offline', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const { sales } = req.body as { sales: Omit<SaleRecord, 'id'>[] };
    if (!Array.isArray(sales)) {
      res.status(400).json({ error: 'Formato inválido de cola offline.' });
      return;
    }
    const synced: SaleRecord[] = [];
    for (const s of sales) {
      synced.push(applySaleToDb({ ...s, offlineCreated: true }, user));
    }
    saveDatabase(db);
    res.json({ synced });
  });

  // Void sale / Nota de Crédito
  app.post('/api/sales/:id/void', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const sale = db.sales.find((s) => s.id === req.params.id);
    if (!sale) {
      res.status(404).json({ error: 'Documento no encontrado.' });
      return;
    }
    if (sale.status === 'ANULADA') {
      res.status(400).json({ error: 'El documento ya se encuentra anulado.' });
      return;
    }
    sale.status = 'ANULADA';
    const nowIso = new Date().toISOString();
    for (const item of sale.items) {
      const prod = db.products.find((p) => p.id === item.productId);
      if (!prod) continue;
      const prevBal = sale.isFiscal ? prod.stockFiscal : prod.stockNoFiscal;
      const newBal = Number((prevBal + item.baseQuantity).toFixed(4));
      if (sale.isFiscal) prod.stockFiscal = newBal;
      else prod.stockNoFiscal = newBal;
      db.kardex.unshift({
        id: `kdx-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        date: nowIso,
        productId: prod.id,
        productSku: prod.sku,
        productName: prod.name,
        inventoryBucket: sale.isFiscal ? 'fiscal' : 'no_fiscal',
        type: 'DEVOLUCION',
        referenceDoc: `NC-${sale.invoiceNumber}`,
        qtyIn: item.baseQuantity,
        qtyOut: 0,
        previousBalance: prevBal,
        newBalance: newBal,
        unitCostUsd: prod.costUsd,
        userId: user.id,
        userName: user.name,
        registerId: sale.registerId,
        notes: 'Anulación / Nota de Crédito',
      });
    }
    saveDatabase(db);
    res.json({ sale });
  });

  // Clients (Cashier & Admin can register/update clients for billing)
  app.post('/api/clients', requireAuth, (req, res) => {
    const clientData = req.body as Omit<ClientPayload, 'id'> & { id?: string };
    const nowIso = new Date().toISOString();
    if (clientData.id) {
      const idx = db.clients.findIndex((c) => c.id === clientData.id);
      if (idx >= 0) {
        db.clients[idx] = { ...db.clients[idx], ...clientData } as typeof db.clients[number];
        saveDatabase(db);
        res.json({ client: db.clients[idx] });
        return;
      }
    }
    const newClient = {
      id: `cli-${Date.now()}`,
      rifOrCedula: clientData.rifOrCedula || 'V-00.000.000',
      name: clientData.name || 'Cliente Nuevo',
      tier: clientData.tier || 'Detal',
      discountPercent: Number(clientData.discountPercent || 0),
      phone: clientData.phone || '',
      address: clientData.address || '',
      email: clientData.email || '',
      creditLimitUsd: Number(clientData.creditLimitUsd || 0),
      balanceUsd: Number(clientData.balanceUsd || 0),
      balanceVes: Number(clientData.balanceVes || 0),
      createdAt: nowIso,
    };
    db.clients.push(newClient);
    saveDatabase(db);
    res.json({ client: newClient });
  });

  app.post('/api/clients/:id/abono', requireAuth, (req, res) => {
    const cli = db.clients.find((c) => c.id === req.params.id);
    if (!cli) {
      res.status(404).json({ error: 'Cliente no encontrado.' });
      return;
    }
    const { amountUsd } = req.body as { amountUsd: number };
    cli.balanceUsd = roundOfficial(cli.balanceUsd - Number(amountUsd || 0), 2);
    cli.balanceVes = roundOfficial(cli.balanceUsd * db.rates.bcvUsd, 2);
    saveDatabase(db);
    res.json({ client: cli });
  });

  // Cash Register Open & Close (Authorized Cashier for own register or Admin for any)
  app.post('/api/registers/:id/open', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const reg = db.registers.find((r) => r.id === req.params.id);
    if (!reg) {
      res.status(404).json({ error: 'Caja no encontrada.' });
      return;
    }
    if (user.role === 'cashier' && user.assignedRegisterId && user.assignedRegisterId !== reg.id) {
      res.status(403).json({ error: 'No tiene permisos para abrir otra caja.' });
      return;
    }
    const { openingUsd, openingBs } = req.body as { openingUsd: number; openingBs: number };
    const nowIso = new Date().toISOString();
    const sessionId = `sess-${Date.now()}`;
    reg.status = 'ABIERTA';
    reg.currentCashierId = user.id;
    reg.currentCashierName = user.name;
    reg.openedAt = nowIso;
    reg.openingUsd = Number(openingUsd || 0);
    reg.openingBs = Number(openingBs || 0);
    reg.currentSessionId = sessionId;

    const session = {
      id: sessionId,
      registerId: reg.id,
      registerCode: reg.code,
      cashierId: user.id,
      cashierName: user.name,
      openedAt: nowIso,
      openingUsd: reg.openingUsd,
      openingBs: reg.openingBs,
      expectedUsd: reg.openingUsd,
      expectedBs: reg.openingBs,
      salesCount: 0,
      totalSalesUsd: 0,
      totalFiscalUsd: 0,
      totalNoFiscalUsd: 0,
      byMethod: {
        efectivoUsd: 0,
        efectivoBs: 0,
        puntoDebitoBs: 0,
        pagoMovilBs: 0,
        zelleUsd: 0,
        creditoUsd: 0,
      },
      status: 'ABIERTA' as const,
    };
    db.sessions.unshift(session);
    saveDatabase(db);
    res.json({ register: reg, session });
  });

  app.post('/api/registers/:id/close', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const reg = db.registers.find((r) => r.id === req.params.id);
    if (!reg) {
      res.status(404).json({ error: 'Caja no encontrada.' });
      return;
    }
    if (user.role === 'cashier' && user.assignedRegisterId && user.assignedRegisterId !== reg.id) {
      res.status(403).json({ error: 'No tiene permisos para cerrar otra caja.' });
      return;
    }
    const { countedUsd, countedBs, notes } = req.body as { countedUsd: number; countedBs: number; notes?: string };
    const session = db.sessions.find((s) => s.id === reg.currentSessionId);
    const nowIso = new Date().toISOString();
    if (session) {
      session.closedAt = nowIso;
      session.countedUsd = Number(countedUsd || 0);
      session.countedBs = Number(countedBs || 0);
      session.differenceUsd = roundOfficial(session.countedUsd - session.expectedUsd, 2);
      session.differenceBs = roundOfficial(session.countedBs - session.expectedBs, 2);
      session.status = 'CERRADA';
      session.notes = notes;
    }
    reg.status = 'CERRADA';
    reg.currentSessionId = undefined;
    reg.currentCashierId = undefined;
    reg.currentCashierName = undefined;
    saveDatabase(db);
    res.json({ register: reg, session });
  });

  // Cash Drawer Movement (Ingreso / Retiro Boveda / Gasto Caja Chica)
  app.post('/api/registers/:id/movement', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const reg = db.registers.find((r) => r.id === req.params.id);
    if (!reg) {
      res.status(404).json({ error: 'Caja no encontrada.' });
      return;
    }
    if (user.role === 'cashier' && user.assignedRegisterId && user.assignedRegisterId !== reg.id) {
      res.status(403).json({ error: 'No tiene permisos para operar otra caja.' });
      return;
    }
    const { type, currency, amount, reason } = req.body as {
      type: 'INGRESO_EFECTIVO' | 'RETIRO_BOVEDA' | 'GASTO_CAJA_CHICA';
      currency: 'USD' | 'VES';
      amount: number;
      reason: string;
    };
    const amt = Math.max(0, Number(amount || 0));
    const movement = {
      id: `cm-${Date.now()}`,
      registerId: reg.id,
      registerCode: reg.code,
      sessionId: reg.currentSessionId,
      date: new Date().toISOString(),
      type,
      currency,
      amount: amt,
      reason: reason || 'Movimiento de caja',
      userId: user.id,
      userName: user.name,
    };
    if (!db.cashMovements) db.cashMovements = [];
    db.cashMovements.unshift(movement);

    if (reg.currentSessionId) {
      const session = db.sessions.find((s) => s.id === reg.currentSessionId && s.status === 'ABIERTA');
      if (session) {
        const delta = type === 'INGRESO_EFECTIVO' ? amt : -amt;
        if (currency === 'USD') {
          session.expectedUsd = roundOfficial(session.expectedUsd + delta, 2);
        } else {
          session.expectedBs = roundOfficial(session.expectedBs + delta, 2);
        }
      }
    }
    saveDatabase(db);
    res.json({ movement });
  });

  // Issue Fiscal Z Report (Admin only)
  app.post('/api/reports/z', requireAdmin, (req, res) => {
    const user = getRequestUser(req)!;
    const { registerId } = req.body as { registerId: string };
    const reg = db.registers.find((r) => r.id === registerId);
    if (!reg) {
      res.status(404).json({ error: 'Caja no encontrada.' });
      return;
    }
    const printer = db.printers.find((p) => p.id === reg.printerId);
    const todayPrefix = new Date().toISOString().slice(0, 10);
    const fiscalSales = db.sales.filter(
      (s) =>
        s.registerId === reg.id &&
        s.isFiscal &&
        s.documentKind === 'FACTURA_FISCAL' &&
        !s.zReportNumber &&
        s.date.slice(0, 10) <= todayPrefix,
    );

    const zNum = `Z-${String(db.settings.nextZSeq++).padStart(4, '0')}`;
    const rate = db.rates.bcvUsd;
    const exemptUsd = fiscalSales.reduce((acc, s) => acc + (s.status === 'COMPLETADA' ? s.exemptBaseUsd : 0), 0);
    const base16Usd = fiscalSales.reduce((acc, s) => acc + (s.status === 'COMPLETADA' ? s.taxableBase16Usd : 0), 0);
    const iva16Usd = fiscalSales.reduce((acc, s) => acc + (s.status === 'COMPLETADA' ? s.iva16Usd : 0), 0);
    const igtf3Usd = fiscalSales.reduce((acc, s) => acc + (s.status === 'COMPLETADA' ? s.igtf3Usd : 0), 0);
    const totalUsd = fiscalSales.reduce((acc, s) => acc + (s.status === 'COMPLETADA' ? s.totalUsd : 0), 0);
    const creditNotesCount = fiscalSales.filter((s) => s.status === 'ANULADA').length;

    for (const s of fiscalSales) {
      s.zReportNumber = zNum;
    }

    const sortedInvoices = [...fiscalSales].sort((a, b) => a.invoiceNumber.localeCompare(b.invoiceNumber));
    const zReport: ZReport = {
      id: `z-${Date.now()}`,
      zNumber: zNum,
      registerId: reg.id,
      registerCode: reg.code,
      printerModel: printer?.brandLabel || 'Impresora Fiscal',
      printerSerial: printer?.serialNumber || 'N/A',
      issuedAt: new Date().toISOString(),
      issuedBy: user.name,
      firstInvoice: sortedInvoices[0]?.invoiceNumber || 'SIN MOVIMIENTO',
      lastInvoice: sortedInvoices[sortedInvoices.length - 1]?.invoiceNumber || 'SIN MOVIMIENTO',
      invoicesCount: fiscalSales.length,
      creditNotesCount,
      exemptSalesBs: roundOfficial(exemptUsd * rate, 2),
      taxableBase16Bs: roundOfficial(base16Usd * rate, 2),
      iva16Bs: roundOfficial(iva16Usd * rate, 2),
      igtf3Bs: roundOfficial(igtf3Usd * rate, 2),
      totalSalesBs: roundOfficial(totalUsd * rate, 2),
      totalSalesUsd: roundOfficial(totalUsd, 2),
      exchangeRateUsed: rate,
    };

    db.zReports.unshift(zReport);
    saveDatabase(db);
    res.json({ zReport });
  });

  // Products CRUD (Admin only)
  app.post('/api/products', requireAdmin, (req, res) => {
    const p = req.body as Product;
    const nowIso = new Date().toISOString();
    const existingIdx = db.products.findIndex((item) => item.id === p.id);
    if (existingIdx >= 0) {
      db.products[existingIdx] = { ...p, updatedAt: nowIso };
      saveDatabase(db);
      res.json({ product: db.products[existingIdx] });
      return;
    }
    const created: Product = {
      ...p,
      id: p.id || `prod-${Date.now()}`,
      active: true,
      updatedAt: nowIso,
    };
    db.products.unshift(created);
    saveDatabase(db);
    res.json({ product: created });
  });

  app.delete('/api/products/:id', requireAdmin, (req, res) => {
    const prod = db.products.find((p) => p.id === req.params.id);
    if (!prod) {
      res.status(404).json({ error: 'Producto no encontrado.' });
      return;
    }
    prod.active = false;
    saveDatabase(db);
    res.json({ ok: true });
  });

  // Inventory Movements & Dual Stock Transfers (Admin only)
  app.post('/api/inventory/move', requireAdmin, (req, res) => {
    const user = getRequestUser(req)!;
    const {
      productId,
      movementType,
      inventoryBucket,
      quantity,
      referenceDoc,
      notes,
    } = req.body as {
      productId: string;
      movementType: 'AJUSTE_ENTRADA' | 'AJUSTE_SALIDA' | 'TRASLADO_A_FISCAL' | 'TRASLADO_A_NO_FISCAL' | 'AUTOCONSUMO' | 'RETIRO';
      inventoryBucket: 'fiscal' | 'no_fiscal';
      quantity: number;
      referenceDoc: string;
      notes?: string;
    };

    const prod = db.products.find((p) => p.id === productId);
    if (!prod) {
      res.status(404).json({ error: 'Producto no encontrado.' });
      return;
    }

    const qty = Math.max(0, Number(quantity || 0));
    const nowIso = new Date().toISOString();

    if (movementType === 'TRASLADO_A_FISCAL') {
      const prevNoFiscal = prod.stockNoFiscal;
      const prevFiscal = prod.stockFiscal;
      const actualMove = Math.min(qty, prevNoFiscal);
      prod.stockNoFiscal = Number((prevNoFiscal - actualMove).toFixed(4));
      prod.stockFiscal = Number((prevFiscal + actualMove).toFixed(4));
      db.kardex.unshift(
        {
          id: `kdx-${Date.now()}-a`,
          date: nowIso,
          productId: prod.id,
          productSku: prod.sku,
          productName: prod.name,
          inventoryBucket: 'no_fiscal',
          type: 'TRASLADO_A_FISCAL',
          referenceDoc: referenceDoc || 'TRASLADO-INT',
          qtyIn: 0,
          qtyOut: actualMove,
          previousBalance: prevNoFiscal,
          newBalance: prod.stockNoFiscal,
          unitCostUsd: prod.costUsd,
          userId: user.id,
          userName: user.name,
          notes: notes || 'Traslado de No Fiscal a Fiscal',
        },
        {
          id: `kdx-${Date.now()}-b`,
          date: nowIso,
          productId: prod.id,
          productSku: prod.sku,
          productName: prod.name,
          inventoryBucket: 'fiscal',
          type: 'TRASLADO_A_FISCAL',
          referenceDoc: referenceDoc || 'TRASLADO-INT',
          qtyIn: actualMove,
          qtyOut: 0,
          previousBalance: prevFiscal,
          newBalance: prod.stockFiscal,
          unitCostUsd: prod.costUsd,
          userId: user.id,
          userName: user.name,
          notes: notes || 'Ingreso por traslado desde No Fiscal',
        },
      );
    } else if (movementType === 'TRASLADO_A_NO_FISCAL') {
      const prevFiscal = prod.stockFiscal;
      const prevNoFiscal = prod.stockNoFiscal;
      const actualMove = Math.min(qty, prevFiscal);
      prod.stockFiscal = Number((prevFiscal - actualMove).toFixed(4));
      prod.stockNoFiscal = Number((prevNoFiscal + actualMove).toFixed(4));
      db.kardex.unshift(
        {
          id: `kdx-${Date.now()}-a`,
          date: nowIso,
          productId: prod.id,
          productSku: prod.sku,
          productName: prod.name,
          inventoryBucket: 'fiscal',
          type: 'TRASLADO_A_NO_FISCAL',
          referenceDoc: referenceDoc || 'TRASLADO-INT',
          qtyIn: 0,
          qtyOut: actualMove,
          previousBalance: prevFiscal,
          newBalance: prod.stockFiscal,
          unitCostUsd: prod.costUsd,
          userId: user.id,
          userName: user.name,
          notes: notes || 'Traslado de Fiscal a No Fiscal',
        },
        {
          id: `kdx-${Date.now()}-b`,
          date: nowIso,
          productId: prod.id,
          productSku: prod.sku,
          productName: prod.name,
          inventoryBucket: 'no_fiscal',
          type: 'TRASLADO_A_NO_FISCAL',
          referenceDoc: referenceDoc || 'TRASLADO-INT',
          qtyIn: actualMove,
          qtyOut: 0,
          previousBalance: prevNoFiscal,
          newBalance: prod.stockNoFiscal,
          unitCostUsd: prod.costUsd,
          userId: user.id,
          userName: user.name,
          notes: notes || 'Ingreso por traslado desde Fiscal',
        },
      );
    } else {
      const prev = inventoryBucket === 'fiscal' ? prod.stockFiscal : prod.stockNoFiscal;
      const next =
        movementType === 'AJUSTE_ENTRADA'
          ? Number((prev + qty).toFixed(4))
          : Math.max(0, Number((prev - qty).toFixed(4)));
      if (inventoryBucket === 'fiscal') prod.stockFiscal = next;
      else prod.stockNoFiscal = next;
      db.kardex.unshift({
        id: `kdx-${Date.now()}`,
        date: nowIso,
        productId: prod.id,
        productSku: prod.sku,
        productName: prod.name,
        inventoryBucket,
        type: movementType,
        referenceDoc: referenceDoc || 'AJUSTE-INV',
        qtyIn: movementType === 'AJUSTE_ENTRADA' ? qty : 0,
        qtyOut: movementType === 'AJUSTE_ENTRADA' ? 0 : qty,
        previousBalance: prev,
        newBalance: next,
        unitCostUsd: prod.costUsd,
        userId: user.id,
        userName: user.name,
        notes,
      });
    }

    prod.updatedAt = nowIso;
    saveDatabase(db);
    res.json({ product: prod, kardex: db.kardex.slice(0, 120) });
  });

  // Purchases (Libro de Compras + Stock & Kardex entry) - Admin only
  app.post('/api/purchases', requireAdmin, (req, res) => {
    const user = getRequestUser(req)!;
    const input = req.body as Omit<PurchaseRecord, 'id' | 'createdBy'>;
    const nowIso = new Date().toISOString();
    const purchase: PurchaseRecord = {
      ...input,
      id: `pur-${Date.now()}`,
      createdBy: user.name,
    };

    for (const item of purchase.items) {
      const prod = db.products.find((p) => p.id === item.productId);
      if (!prod) continue;
      const prevBal = purchase.isFiscal ? prod.stockFiscal : prod.stockNoFiscal;
      const newBal = Number((prevBal + item.quantity).toFixed(4));
      if (purchase.isFiscal) prod.stockFiscal = newBal;
      else prod.stockNoFiscal = newBal;
      prod.costUsd = item.unitCostUsd;
      prod.updatedAt = nowIso;

      db.kardex.unshift({
        id: `kdx-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        date: purchase.date || nowIso,
        productId: prod.id,
        productSku: prod.sku,
        productName: prod.name,
        inventoryBucket: purchase.isFiscal ? 'fiscal' : 'no_fiscal',
        type: purchase.isFiscal ? 'COMPRA_FISCAL' : 'COMPRA_NO_FISCAL',
        referenceDoc: `FAC-COMP ${purchase.invoiceNumber}`,
        qtyIn: item.quantity,
        qtyOut: 0,
        previousBalance: prevBal,
        newBalance: newBal,
        unitCostUsd: item.unitCostUsd,
        userId: user.id,
        userName: user.name,
        notes: purchase.supplierName,
      });
    }

    db.purchases.unshift(purchase);
    saveDatabase(db);
    res.json({ purchase });
  });

  // BCV & Exchange Rates (Admin only)
  app.post('/api/rates', requireAdmin, (req, res) => {
    const user = getRequestUser(req)!;
    const { bcvUsd, bcvEur, referentialUsd, activeRateSource } = req.body as {
      bcvUsd: number;
      bcvEur: number;
      referentialUsd: number;
      activeRateSource: 'BCV_USD' | 'BCV_EUR' | 'REFERENCIAL';
    };
    const nowIso = new Date().toISOString();
    const roundedUsd = roundOfficial(Number(bcvUsd), 2);
    const roundedEur = roundOfficial(Number(bcvEur), 2);
    const roundedRef = roundOfficial(Number(referentialUsd), 2);
    db.rates.bcvUsd = roundedUsd;
    db.rates.bcvEur = roundedEur;
    db.rates.referentialUsd = roundedRef;
    db.rates.rawBcvUsd = undefined;
    db.rates.rawBcvEur = undefined;
    db.rates.apiSourceUrl = undefined;
    db.rates.activeRateSource = activeRateSource || db.rates.activeRateSource;
    db.rates.updatedAt = nowIso;
    db.rates.updatedBy = user.name;
    db.rates.history.unshift({
      date: nowIso,
      bcvUsd: db.rates.bcvUsd,
      bcvEur: db.rates.bcvEur,
      referentialUsd: db.rates.referentialUsd,
      source: 'Actualización Manual Admin (Redondeo oficial)',
    });
    saveDatabase(db);
    res.json({ rates: db.rates });
  });

  app.post('/api/rates/fetch-bcv', requireAdmin, async (req, res) => {
    const user = getRequestUser(req)!;
    const candidateEndpoints = [
      'https://bcv.today/api/rate.json',
      'https://bcv.today/api/v1/rate.json',
    ];

    let payload: {
      USD?: number;
      EUR?: number;
      effective_date?: string;
      date?: string;
      updated_at?: string;
    } | null = null;
    let endpointUsed = '';

    for (const url of candidateEndpoints) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      try {
        const response = await fetch(url, {
          signal: controller.signal,
          headers: { Accept: 'application/json' },
        });
        clearTimeout(timer);
        if (!response.ok) continue;
        const contentType = response.headers.get('content-type') || '';
        if (!contentType.toLowerCase().includes('json')) continue;
        const json = (await response.json()) as {
          USD?: number;
          EUR?: number;
          effective_date?: string;
          date?: string;
          updated_at?: string;
        };
        if (typeof json.USD === 'number' && Number.isFinite(json.USD) && json.USD > 0) {
          payload = json;
          endpointUsed = url;
          break;
        }
      } catch {
        clearTimeout(timer);
      }
    }

    const nowIso = new Date().toISOString();
    if (payload && typeof payload.USD === 'number') {
      const rawUsd = roundOfficial(payload.USD, 4);
      const roundedUsd = roundOfficial(payload.USD, 2);
      const hasRealEur =
        typeof payload.EUR === 'number' && Number.isFinite(payload.EUR) && payload.EUR > 0;
      const rawEur = hasRealEur ? roundOfficial(payload.EUR!, 4) : db.rates.rawBcvEur;
      const roundedEur = hasRealEur ? roundOfficial(payload.EUR!, 2) : db.rates.bcvEur;
      const effectiveDate = payload.effective_date || payload.date || nowIso.slice(0, 10);

      db.rates.bcvUsd = roundedUsd;
      db.rates.bcvEur = roundedEur;
      db.rates.rawBcvUsd = rawUsd;
      db.rates.rawBcvEur = rawEur;
      db.rates.effectiveDate = effectiveDate;
      db.rates.apiSourceUrl = endpointUsed;
      db.rates.updatedAt = payload.updated_at || nowIso;
      db.rates.updatedBy = `${user.name} (bcv.today)`;
      db.rates.history.unshift({
        date: nowIso,
        bcvUsd: db.rates.bcvUsd,
        bcvEur: db.rates.bcvEur,
        referentialUsd: db.rates.referentialUsd,
        source: `bcv.today (${endpointUsed === 'https://bcv.today/api/v1/rate.json' ? 'API v1' : 'API'}) · Valor ${effectiveDate}`,
      });
      saveDatabase(db);
      res.json({
        rates: db.rates,
        synced: true,
        endpointUsed,
        effectiveDate,
        message: `Tasa sincronizada con ${endpointUsed} (fecha valor ${effectiveDate}) y redondeo matemático oficial.`,
      });
      return;
    }

    res.json({
      rates: db.rates,
      synced: false,
      message:
        'No fue posible conectar con https://bcv.today/api/rate.json ni con el endpoint oficial v1; se mantiene la tasa local vigente.',
    });
  });

  // Dynamic Rubro & Settings (Admin only)
  app.post('/api/settings/rubro', requireAdmin, (req, res) => {
    const { activeRubroId, rubros, settings } = req.body as {
      activeRubroId?: string;
      rubros?: AppBootstrapData['rubros'];
      settings?: Partial<AppBootstrapData['settings']>;
    };
    if (activeRubroId) db.settings.activeRubroId = activeRubroId;
    if (rubros) db.rubros = rubros;
    if (settings) db.settings = { ...db.settings, ...settings };
    saveDatabase(db);
    res.json({ settings: db.settings, rubros: db.rubros });
  });

  // Printers & Registers (Admin only)
  app.post('/api/printers', requireAdmin, (req, res) => {
    const printer = req.body as AppBootstrapData['printers'][number];
    const idx = db.printers.findIndex((p) => p.id === printer.id);
    if (idx >= 0) db.printers[idx] = printer;
    else db.printers.push({ ...printer, id: printer.id || `prt-${Date.now()}` });
    saveDatabase(db);
    res.json({ printers: db.printers });
  });

  app.delete('/api/printers/:id', requireAdmin, (req, res) => {
    const { id } = req.params;
    const before = db.printers.length;
    db.printers = db.printers.filter((p) => p.id !== id);
    if (db.printers.length === before) {
      res.status(404).json({ error: 'Impresora no encontrada.' });
      return;
    }
    saveDatabase(db);
    res.json({ printers: db.printers });
  });

  app.post('/api/printers/probe', requireAdmin, async (req, res) => {
    const body = req.body as {
      host?: string;
      port?: number;
      brand?: PrinterBrand;
      protocol?: PrinterProtocol;
      timeoutMs?: number;
    };

    const rawHost = String(body.host || '').trim();
    // Strict validation: only valid IPv4/IPv6/hostname, no schemes/spaces/slashes
    const isValidHost =
      /^[a-zA-Z0-9.-]{1,253}$/.test(rawHost) || /^[a-fA-F0-9:]{2,45}$/.test(rawHost);
    if (!rawHost || !isValidHost || rawHost.startsWith('-')) {
      res.status(400).json({
        ok: false,
        connected: false,
        errorCode: 'INVALID_HOST',
        message: 'Dirección IP o nombre de host inválido. Use una IP local (ej. 192.168.1.50).',
        logs: ['Host rechazado por validación de formato.'],
      });
      return;
    }

    const catalogEntry = body.brand ? getCatalogEntry(body.brand) : undefined;
    const protocol: PrinterProtocol = body.protocol || catalogEntry?.protocol || 'ESCPOS';
    const portNum = Number(body.port || catalogEntry?.defaultTcpPort || 9100);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      res.status(400).json({
        ok: false,
        connected: false,
        errorCode: 'INVALID_PORT',
        message: 'Puerto TCP inválido. Debe estar entre 1 y 65535 (ej. 9100 o 1600).',
        logs: ['Puerto TCP fuera de rango permitido.'],
      });
      return;
    }

    const timeoutMs = Math.min(Math.max(Number(body.timeoutMs) || 2500, 800), 4500);
    const logs: string[] = [];
    const stamp = () => new Date().toLocaleTimeString('es-VE', { hour12: false });
    const pushLog = (m: string) => logs.push(`[${stamp()}] ${m}`);

    pushLog(`Iniciando socket TCP real hacia ${rawHost}:${portNum} (protocolo ${protocol}, timeout ${timeoutMs}ms)...`);

    const frames = getProbeFramesForProtocol(protocol);

    const probeResult = await new Promise<{
      ok: boolean;
      connected: boolean;
      hasResponse: boolean;
      responseHex?: string;
      responseAscii?: string;
      detectedSerial?: string;
      errorCode?: string;
      message: string;
    }>((resolve) => {
      const socket = new net.Socket();
      const receivedChunks: Buffer[] = [];
      let settled = false;
      let collectTimer: ReturnType<typeof setTimeout> | undefined;

      const finish = (payload: {
        ok: boolean;
        connected: boolean;
        hasResponse: boolean;
        responseHex?: string;
        responseAscii?: string;
        detectedSerial?: string;
        errorCode?: string;
        message: string;
      }) => {
        if (settled) return;
        settled = true;
        if (collectTimer) clearTimeout(collectTimer);
        socket.removeAllListeners();
        try {
          socket.destroy();
        } catch {
          // ignore
        }
        resolve(payload);
      };

      socket.setTimeout(timeoutMs);

      socket.on('connect', () => {
        pushLog(`Conexión TCP establecida con ${rawHost}:${portNum}.`);
        for (const f of frames) {
          pushLog(`Enviando ${f.label}: ${bytesToHex(f.bytes)}`);
          socket.write(Buffer.from(f.bytes));
        }
        // Wait up to 1600ms for real response bytes from the printer
        collectTimer = setTimeout(() => {
          const merged = Buffer.concat(receivedChunks);
          if (merged.length > 0) {
            const arr = new Uint8Array(merged);
            const hex = bytesToHex(arr);
            const ascii = bytesToPrintableAscii(arr);
            const detectedSerial = parseFiscalSerialFromBytes(arr, protocol);
            pushLog(`Respuesta real recibida (${arr.length} bytes): ${hex}`);
            if (detectedSerial) {
              pushLog(`Serial fiscal detectado automáticamente: ${detectedSerial}`);
            }
            finish({
              ok: true,
              connected: true,
              hasResponse: true,
              responseHex: hex,
              responseAscii: ascii,
              detectedSerial,
              message: detectedSerial
                ? `Conexión TCP exitosa e impresora respondió (${arr.length} bytes). Serial detectado: ${detectedSerial}.`
                : protocol === 'ESCPOS'
                ? `Conexión TCP exitosa con impresora térmica ESC/POS (${arr.length} bytes recibidos).`
                : `Conexión TCP exitosa (${arr.length} bytes), pero no se encontró serial fiscal legible. Ingréselo manualmente.`,
            });
          } else {
            pushLog('Puerto TCP abierto, pero la impresora no envió bytes de respuesta dentro de 1.6s.');
            finish({
              ok: true,
              connected: true,
              hasResponse: false,
              message:
                protocol === 'ESCPOS'
                  ? `Puerto TCP ${rawHost}:${portNum} abierto y accesible (muchas térmicas LAN aceptan impresión sin responder a DLE EOT por socket).`
                  : `Puerto TCP ${rawHost}:${portNum} abierto, pero no respondió trama fiscal. Verifique si requiere spooler/driver local o cargue el serial manualmente.`,
            });
          }
        }, 1600);
      });

      socket.on('data', (chunk: Buffer) => {
        receivedChunks.push(chunk);
      });

      socket.on('timeout', () => {
        pushLog(`Tiempo de espera agotado al conectar con ${rawHost}:${portNum}.`);
        finish({
          ok: false,
          connected: false,
          hasResponse: false,
          errorCode: 'ETIMEDOUT',
          message: `No hubo respuesta en ${rawHost}:${portNum} (tiempo agotado). Verifique que la impresora esté encendida, en la misma red que el servidor y sin firewall bloqueando el puerto.`,
        });
      });

      socket.on('error', (err: NodeJS.ErrnoException) => {
        const code = err.code || 'SOCKET_ERROR';
        pushLog(`Error de socket TCP (${code}): ${err.message}`);
        let friendly = `No se pudo conectar a ${rawHost}:${portNum} (${err.message}).`;
        if (code === 'ECONNREFUSED') {
          friendly = `Conexión rechazada por ${rawHost}:${portNum}. El puerto no está escuchando o la impresora no tiene servicio TCP activo.`;
        } else if (code === 'ENOTFOUND') {
          friendly = `No se encontró el host "${rawHost}". Verifique la dirección IP ingresada.`;
        } else if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
          friendly = `La dirección ${rawHost} no es alcanzable desde este servidor. Recuerde que un servidor en la nube no ve IPs privadas LAN (192.168.x.x) sin VPN/túnel; para equipos locales USB/COM use WebSerial en Chrome/Edge.`;
        }
        finish({
          ok: false,
          connected: false,
          hasResponse: false,
          errorCode: code,
          message: friendly,
        });
      });

      socket.connect(portNum, rawHost);
    });

    res.json({ ...probeResult, logs });
  });

  app.post('/api/printers/print-raw', requireAuth, async (req, res) => {
    const body = req.body as {
      host?: string;
      port?: number;
      dataBase64?: string;
      timeoutMs?: number;
    };

    const rawHost = String(body.host || '').trim();
    const isValidHost =
      /^[a-zA-Z0-9.-]{1,253}$/.test(rawHost) || /^[a-fA-F0-9:]{2,45}$/.test(rawHost);
    if (!rawHost || !isValidHost || rawHost.startsWith('-')) {
      res.status(400).json({ ok: false, message: 'Dirección IP inválida para impresión directa LAN.' });
      return;
    }

    const portNum = Number(body.port || 9100);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      res.status(400).json({ ok: false, message: 'Puerto TCP inválido (use 9100 para ESC/POS).' });
      return;
    }

    const b64 = String(body.dataBase64 || '');
    if (!b64 || b64.length > 90000) {
      res.status(400).json({ ok: false, message: 'Datos de ticket vacíos o demasiado grandes (máx. 64 KB).' });
      return;
    }

    let rawBuffer: Buffer;
    try {
      rawBuffer = Buffer.from(b64, 'base64');
    } catch {
      res.status(400).json({ ok: false, message: 'Formato base64 inválido para envío ESC/POS.' });
      return;
    }
    if (rawBuffer.length === 0 || rawBuffer.length > 65536) {
      res.status(400).json({ ok: false, message: 'Trama binaria inválida.' });
      return;
    }

    const timeoutMs = Math.min(Math.max(Number(body.timeoutMs) || 3000, 1000), 5000);

    const outcome = await new Promise<{ ok: boolean; message: string }>((resolve) => {
      const socket = new net.Socket();
      let settled = false;
      const done = (result: { ok: boolean; message: string }) => {
        if (settled) return;
        settled = true;
        socket.removeAllListeners();
        try {
          socket.destroy();
        } catch {
          // ignore
        }
        resolve(result);
      };

      socket.setTimeout(timeoutMs);
      socket.on('connect', () => {
        socket.write(rawBuffer, (err) => {
          if (err) {
            done({ ok: false, message: `Error al escribir ticket en ${rawHost}:${portNum} (${err.message}).` });
            return;
          }
          socket.end();
          setTimeout(() => {
            done({
              ok: true,
              message: `Ticket ESC/POS (${rawBuffer.length} bytes) enviado correctamente a ${rawHost}:${portNum}.`,
            });
          }, 150);
        });
      });
      socket.on('timeout', () => {
        done({
          ok: false,
          message: `Tiempo agotado al enviar impresión a ${rawHost}:${portNum}. Verifique que la impresora esté encendida y accesible en la red.`,
        });
      });
      socket.on('error', (err: NodeJS.ErrnoException) => {
        done({
          ok: false,
          message: `No se pudo imprimir por red en ${rawHost}:${portNum} (${err.code || err.message}).`,
        });
      });
      socket.connect(portNum, rawHost);
    });

    res.json(outcome);
  });

  app.post('/api/registers', requireAdmin, (req, res) => {
    const reg = req.body as AppBootstrapData['registers'][number];
    const idx = db.registers.findIndex((r) => r.id === reg.id);
    if (idx >= 0) db.registers[idx] = { ...db.registers[idx], ...reg };
    else db.registers.push({ ...reg, id: reg.id || `caja-${Date.now()}`, status: 'CERRADA', openingUsd: 0, openingBs: 0 });
    saveDatabase(db);
    res.json({ registers: db.registers });
  });

  // Users CRUD (Admin only)
  app.post('/api/users', requireAdmin, (req, res) => {
    const u = req.body as UserAccount;
    const idx = db.users.findIndex((x) => x.id === u.id);
    if (idx >= 0) {
      db.users[idx] = { ...db.users[idx], ...u };
    } else {
      db.users.push({
        ...u,
        id: u.id || `usr-${Date.now()}`,
        createdAt: new Date().toISOString(),
        active: true,
      });
    }
    saveDatabase(db);
    res.json({ users: db.users });
  });

  // Local SQLite Database status & hot backup (Admin only)
  app.get('/api/system/database-info', requireAdmin, (_req, res) => {
    try {
      res.json(getSqliteDatabaseInfo());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error leyendo base de datos SQLite.' });
    }
  });

  app.get('/api/system/backup-sqlite', requireAdmin, (_req, res) => {
    try {
      const buffer = createSqliteBackupBuffer();
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      res.setHeader('Content-Type', 'application/x-sqlite3');
      res.setHeader('Content-Disposition', `attachment; filename="zentaly-pos-backup-${stamp}.sqlite"`);
      res.send(buffer);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'No se pudo generar el respaldo SQLite.' });
    }
  });

  // Vite middleware or production static files
  if (process.env.NODE_ENV !== 'production') {
    if (process.env.DISABLE_HMR === undefined || process.env.DISABLE_HMR === '') {
      process.env.DISABLE_HMR = 'true';
    }
    if (process.env.DISABLE_HMR === 'true') {
      app.get('/@vite/client', (_req, res) => {
        res.type('application/javascript').send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  }
  style.textContent = content;
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function injectQuery(url, queryToInject) {
  if (!url || !queryToInject) return url;
  const [pathPart, hashPart] = url.split('#');
  const sep = pathPart.includes('?') ? '&' : '?';
  return pathPart + sep + queryToInject + (hashPart ? '#' + hashPart : '');
}
export function createHotContext() {
  const noop = () => {};
  return {
    data: {},
    accept: noop,
    acceptExports: noop,
    dispose: noop,
    prune: noop,
    invalidate: noop,
    decline: noop,
    on: noop,
    off: noop,
    send: noop,
  };
}
export class ErrorOverlay extends HTMLElement {}
`);
      });
    }
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  const PORT = 3000;
  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`ZENTALY POS server running on http://0.0.0.0:${PORT} (SQLite: ${SQLITE_DB_PATH})`);
  });

  const shutdown = () => {
    server.close(() => {
      closeSqliteDatabase();
      process.exit(0);
    });
    setTimeout(() => {
      closeSqliteDatabase();
      process.exit(0);
    }, 1500).unref();
  };

  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

interface ClientPayload {
  id?: string;
  rifOrCedula: string;
  name: string;
  tier: 'Detal' | 'Contratista' | 'Mayorista' | 'VIP';
  discountPercent: number;
  phone: string;
  address: string;
  email?: string;
  creditLimitUsd: number;
  balanceUsd: number;
  balanceVes: number;
}

startServer();
);
    if (!salt || !expectedHex || !/^[a-f0-9]{128}$/i.test(expectedHex)) return false;
    const actual = scryptSync(suppliedPin, salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    return expected.length === actual.length && timingSafeEqual(actual, expected);
  }
  if (stored !== suppliedPin) return false;
  const salt = randomBytes(16).toString('hex');
  user.pin = `scrypt${salt}${scryptSync(suppliedPin, salt, 64).toString('hex')}`;
  saveDatabase(db);
  return true;
}

function applySaleToDb(saleInput: Omit<SaleRecord, 'id'> & { id?: string }, actor: UserAccount): SaleRecord {
  const nowIso = new Date().toISOString();
  const isFiscal = saleInput.isFiscal && saleInput.documentKind === 'FACTURA_FISCAL';
  const isQuote = saleInput.documentKind === 'COTIZACION';

  let invoiceNumber = saleInput.invoiceNumber;
  let controlNumber = saleInput.controlNumber;

  if (!isQuote) {
    if (isFiscal) {
      const seq = db.settings.nextInvoiceSeq++;
      const ctrl = db.settings.nextControlSeq++;
      invoiceNumber = `F-${String(seq).padStart(8, '0')}`;
      controlNumber = `00-${String(ctrl).padStart(8, '0')}`;
    } else if (saleInput.documentKind === 'NOTA_ENTREGA_NO_FISCAL') {
      const seq = db.settings.nextNoFiscalSeq++;
      invoiceNumber = `NE-${String(seq).padStart(8, '0')}`;
      controlNumber = 'NO-FISCAL';
    }
  }

  const savedSale: SaleRecord = {
    ...saleInput,
    id: saleInput.id || `sale-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    invoiceNumber,
    controlNumber,
    syncedAt: saleInput.offlineCreated ? nowIso : undefined,
  };

  if (!isQuote && savedSale.status === 'COMPLETADA') {
    // Deduct stock & record Kardex
    for (const item of savedSale.items) {
      const prod = db.products.find((p) => p.id === item.productId);
      if (!prod) continue;
      const bucket = isFiscal ? 'fiscal' : 'no_fiscal';
      const prevBal = isFiscal ? prod.stockFiscal : prod.stockNoFiscal;
      const newBal = Math.max(0, Number((prevBal - item.baseQuantity).toFixed(4)));
      if (isFiscal) {
        prod.stockFiscal = newBal;
      } else {
        prod.stockNoFiscal = newBal;
      }
      prod.updatedAt = nowIso;

      const movement: KardexMovement = {
        id: `kdx-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        date: savedSale.date || nowIso,
        productId: prod.id,
        productSku: prod.sku,
        productName: prod.name,
        inventoryBucket: bucket,
        type: isFiscal ? 'VENTA_FISCAL' : 'VENTA_NO_FISCAL',
        referenceDoc: savedSale.invoiceNumber,
        qtyIn: 0,
        qtyOut: item.baseQuantity,
        previousBalance: prevBal,
        newBalance: newBal,
        unitCostUsd: prod.costUsd,
        userId: actor.id,
        userName: actor.name,
        registerId: savedSale.registerId,
        notes: savedSale.offlineCreated ? 'Sincronizado desde facturación offline' : undefined,
      };
      db.kardex.unshift(movement);
    }

    // Update Client credit balance if payment includes CREDITO
    if (savedSale.paymentBreakdown.creditoUsd > 0) {
      const cli = db.clients.find((c) => c.id === savedSale.clientId);
      if (cli) {
        cli.balanceUsd = roundOfficial(cli.balanceUsd + savedSale.paymentBreakdown.creditoUsd, 2);
        cli.balanceVes = roundOfficial(cli.balanceUsd * savedSale.exchangeRateUsed, 2);
      }
    }

    // Update open register session totals
    const register = db.registers.find((r) => r.id === savedSale.registerId);
    if (register?.currentSessionId) {
      const session = db.sessions.find((s) => s.id === register.currentSessionId && s.status === 'ABIERTA');
      if (session) {
        session.salesCount += 1;
        session.totalSalesUsd = roundOfficial(session.totalSalesUsd + savedSale.totalUsd, 2);
        if (isFiscal) {
          session.totalFiscalUsd = roundOfficial(session.totalFiscalUsd + savedSale.totalUsd, 2);
        } else {
          session.totalNoFiscalUsd = roundOfficial(session.totalNoFiscalUsd + savedSale.totalUsd, 2);
        }
        session.byMethod.efectivoUsd = roundOfficial(session.byMethod.efectivoUsd + savedSale.paymentBreakdown.efectivoUsd, 2);
        session.byMethod.efectivoBs = roundOfficial(session.byMethod.efectivoBs + savedSale.paymentBreakdown.efectivoBs, 2);
        session.byMethod.puntoDebitoBs = roundOfficial(session.byMethod.puntoDebitoBs + savedSale.paymentBreakdown.puntoDebitoBs, 2);
        session.byMethod.pagoMovilBs = roundOfficial(session.byMethod.pagoMovilBs + savedSale.paymentBreakdown.pagoMovilBs, 2);
        session.byMethod.zelleUsd = roundOfficial(session.byMethod.zelleUsd + savedSale.paymentBreakdown.zelleUsd, 2);
        session.byMethod.creditoUsd = roundOfficial(session.byMethod.creditoUsd + savedSale.paymentBreakdown.creditoUsd, 2);
        session.expectedUsd = roundOfficial(session.expectedUsd + savedSale.paymentBreakdown.efectivoUsd, 2);
        session.expectedBs = roundOfficial(session.expectedBs + savedSale.paymentBreakdown.efectivoBs, 2);
      }
    }
  }

  db.sales.unshift(savedSale);
  return savedSale;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '4mb' }));

  // Public user list (without PIN) for login selector
  app.get('/api/auth/users', (_req, res) => {
    const publicUsers = db.users
      .filter((u) => u.active)
      .map(({ pin: _pin, ...rest }) => rest);
    res.json({ users: publicUsers, companyName: db.settings.companyName });
  });

  app.post('/api/auth/login', (req, res) => {
    const { username, pin } = req.body as { username?: string; pin?: string };
    const found = db.users.find(
      (u) => u.active && u.username.toLowerCase() === (username || '').trim().toLowerCase() && u.pin === (pin || '').trim(),
    );
    if (!found) {
      res.status(401).json({ error: 'Usuario o PIN incorrecto.' });
      return;
    }
    const { pin: _pin, ...safeUser } = found;
    res.json({ user: safeUser });
  });

  // Bootstrap scoped by user role (cashier does not receive admin-only accounting books or other users' PINs)
  app.get('/api/bootstrap', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const safeUsers = db.users.map(({ pin: _pin, ...rest }) => ({ ...rest, pin: user.role === 'admin' ? _pin : '****' }));
    if (user.role === 'cashier') {
      const ownRegisterId = user.assignedRegisterId;
      res.json({
        settings: db.settings,
        rubros: db.rubros,
        rates: db.rates,
        printers: db.printers,
        registers: db.registers,
        sessions: db.sessions.filter((s) => !ownRegisterId || s.registerId === ownRegisterId),
        users: safeUsers.filter((u) => u.id === user.id),
        products: db.products.filter((p) => p.active),
        clients: db.clients,
        sales: db.sales.filter((s) => s.cashierId === user.id || s.registerId === ownRegisterId).slice(0, 60),
        purchases: [],
        kardex: [],
        zReports: [],
        cashMovements: (db.cashMovements || []).filter((m) => !ownRegisterId || m.registerId === ownRegisterId),
      });
      return;
    }
    res.json({
      ...db,
      cashMovements: db.cashMovements || [],
      users: safeUsers,
    });
  });

  // Record a sale (POS checkout / Quote)
  app.post('/api/sales', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const payload = req.body as Omit<SaleRecord, 'id'>;
    const saved = applySaleToDb(payload, user);
    saveDatabase(db);
    res.json({ sale: saved });
  });

  // Sync offline sales batch
  app.post('/api/sales/sync-offline', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const { sales } = req.body as { sales: Omit<SaleRecord, 'id'>[] };
    if (!Array.isArray(sales)) {
      res.status(400).json({ error: 'Formato inválido de cola offline.' });
      return;
    }
    const synced: SaleRecord[] = [];
    for (const s of sales) {
      synced.push(applySaleToDb({ ...s, offlineCreated: true }, user));
    }
    saveDatabase(db);
    res.json({ synced });
  });

  // Void sale / Nota de Crédito
  app.post('/api/sales/:id/void', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const sale = db.sales.find((s) => s.id === req.params.id);
    if (!sale) {
      res.status(404).json({ error: 'Documento no encontrado.' });
      return;
    }
    if (sale.status === 'ANULADA') {
      res.status(400).json({ error: 'El documento ya se encuentra anulado.' });
      return;
    }
    sale.status = 'ANULADA';
    const nowIso = new Date().toISOString();
    for (const item of sale.items) {
      const prod = db.products.find((p) => p.id === item.productId);
      if (!prod) continue;
      const prevBal = sale.isFiscal ? prod.stockFiscal : prod.stockNoFiscal;
      const newBal = Number((prevBal + item.baseQuantity).toFixed(4));
      if (sale.isFiscal) prod.stockFiscal = newBal;
      else prod.stockNoFiscal = newBal;
      db.kardex.unshift({
        id: `kdx-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        date: nowIso,
        productId: prod.id,
        productSku: prod.sku,
        productName: prod.name,
        inventoryBucket: sale.isFiscal ? 'fiscal' : 'no_fiscal',
        type: 'DEVOLUCION',
        referenceDoc: `NC-${sale.invoiceNumber}`,
        qtyIn: item.baseQuantity,
        qtyOut: 0,
        previousBalance: prevBal,
        newBalance: newBal,
        unitCostUsd: prod.costUsd,
        userId: user.id,
        userName: user.name,
        registerId: sale.registerId,
        notes: 'Anulación / Nota de Crédito',
      });
    }
    saveDatabase(db);
    res.json({ sale });
  });

  // Clients (Cashier & Admin can register/update clients for billing)
  app.post('/api/clients', requireAuth, (req, res) => {
    const clientData = req.body as Omit<ClientPayload, 'id'> & { id?: string };
    const nowIso = new Date().toISOString();
    if (clientData.id) {
      const idx = db.clients.findIndex((c) => c.id === clientData.id);
      if (idx >= 0) {
        db.clients[idx] = { ...db.clients[idx], ...clientData } as typeof db.clients[number];
        saveDatabase(db);
        res.json({ client: db.clients[idx] });
        return;
      }
    }
    const newClient = {
      id: `cli-${Date.now()}`,
      rifOrCedula: clientData.rifOrCedula || 'V-00.000.000',
      name: clientData.name || 'Cliente Nuevo',
      tier: clientData.tier || 'Detal',
      discountPercent: Number(clientData.discountPercent || 0),
      phone: clientData.phone || '',
      address: clientData.address || '',
      email: clientData.email || '',
      creditLimitUsd: Number(clientData.creditLimitUsd || 0),
      balanceUsd: Number(clientData.balanceUsd || 0),
      balanceVes: Number(clientData.balanceVes || 0),
      createdAt: nowIso,
    };
    db.clients.push(newClient);
    saveDatabase(db);
    res.json({ client: newClient });
  });

  app.post('/api/clients/:id/abono', requireAuth, (req, res) => {
    const cli = db.clients.find((c) => c.id === req.params.id);
    if (!cli) {
      res.status(404).json({ error: 'Cliente no encontrado.' });
      return;
    }
    const { amountUsd } = req.body as { amountUsd: number };
    cli.balanceUsd = roundOfficial(cli.balanceUsd - Number(amountUsd || 0), 2);
    cli.balanceVes = roundOfficial(cli.balanceUsd * db.rates.bcvUsd, 2);
    saveDatabase(db);
    res.json({ client: cli });
  });

  // Cash Register Open & Close (Authorized Cashier for own register or Admin for any)
  app.post('/api/registers/:id/open', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const reg = db.registers.find((r) => r.id === req.params.id);
    if (!reg) {
      res.status(404).json({ error: 'Caja no encontrada.' });
      return;
    }
    if (user.role === 'cashier' && user.assignedRegisterId && user.assignedRegisterId !== reg.id) {
      res.status(403).json({ error: 'No tiene permisos para abrir otra caja.' });
      return;
    }
    const { openingUsd, openingBs } = req.body as { openingUsd: number; openingBs: number };
    const nowIso = new Date().toISOString();
    const sessionId = `sess-${Date.now()}`;
    reg.status = 'ABIERTA';
    reg.currentCashierId = user.id;
    reg.currentCashierName = user.name;
    reg.openedAt = nowIso;
    reg.openingUsd = Number(openingUsd || 0);
    reg.openingBs = Number(openingBs || 0);
    reg.currentSessionId = sessionId;

    const session = {
      id: sessionId,
      registerId: reg.id,
      registerCode: reg.code,
      cashierId: user.id,
      cashierName: user.name,
      openedAt: nowIso,
      openingUsd: reg.openingUsd,
      openingBs: reg.openingBs,
      expectedUsd: reg.openingUsd,
      expectedBs: reg.openingBs,
      salesCount: 0,
      totalSalesUsd: 0,
      totalFiscalUsd: 0,
      totalNoFiscalUsd: 0,
      byMethod: {
        efectivoUsd: 0,
        efectivoBs: 0,
        puntoDebitoBs: 0,
        pagoMovilBs: 0,
        zelleUsd: 0,
        creditoUsd: 0,
      },
      status: 'ABIERTA' as const,
    };
    db.sessions.unshift(session);
    saveDatabase(db);
    res.json({ register: reg, session });
  });

  app.post('/api/registers/:id/close', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const reg = db.registers.find((r) => r.id === req.params.id);
    if (!reg) {
      res.status(404).json({ error: 'Caja no encontrada.' });
      return;
    }
    if (user.role === 'cashier' && user.assignedRegisterId && user.assignedRegisterId !== reg.id) {
      res.status(403).json({ error: 'No tiene permisos para cerrar otra caja.' });
      return;
    }
    const { countedUsd, countedBs, notes } = req.body as { countedUsd: number; countedBs: number; notes?: string };
    const session = db.sessions.find((s) => s.id === reg.currentSessionId);
    const nowIso = new Date().toISOString();
    if (session) {
      session.closedAt = nowIso;
      session.countedUsd = Number(countedUsd || 0);
      session.countedBs = Number(countedBs || 0);
      session.differenceUsd = roundOfficial(session.countedUsd - session.expectedUsd, 2);
      session.differenceBs = roundOfficial(session.countedBs - session.expectedBs, 2);
      session.status = 'CERRADA';
      session.notes = notes;
    }
    reg.status = 'CERRADA';
    reg.currentSessionId = undefined;
    reg.currentCashierId = undefined;
    reg.currentCashierName = undefined;
    saveDatabase(db);
    res.json({ register: reg, session });
  });

  // Cash Drawer Movement (Ingreso / Retiro Boveda / Gasto Caja Chica)
  app.post('/api/registers/:id/movement', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const reg = db.registers.find((r) => r.id === req.params.id);
    if (!reg) {
      res.status(404).json({ error: 'Caja no encontrada.' });
      return;
    }
    if (user.role === 'cashier' && user.assignedRegisterId && user.assignedRegisterId !== reg.id) {
      res.status(403).json({ error: 'No tiene permisos para operar otra caja.' });
      return;
    }
    const { type, currency, amount, reason } = req.body as {
      type: 'INGRESO_EFECTIVO' | 'RETIRO_BOVEDA' | 'GASTO_CAJA_CHICA';
      currency: 'USD' | 'VES';
      amount: number;
      reason: string;
    };
    const amt = Math.max(0, Number(amount || 0));
    const movement = {
      id: `cm-${Date.now()}`,
      registerId: reg.id,
      registerCode: reg.code,
      sessionId: reg.currentSessionId,
      date: new Date().toISOString(),
      type,
      currency,
      amount: amt,
      reason: reason || 'Movimiento de caja',
      userId: user.id,
      userName: user.name,
    };
    if (!db.cashMovements) db.cashMovements = [];
    db.cashMovements.unshift(movement);

    if (reg.currentSessionId) {
      const session = db.sessions.find((s) => s.id === reg.currentSessionId && s.status === 'ABIERTA');
      if (session) {
        const delta = type === 'INGRESO_EFECTIVO' ? amt : -amt;
        if (currency === 'USD') {
          session.expectedUsd = roundOfficial(session.expectedUsd + delta, 2);
        } else {
          session.expectedBs = roundOfficial(session.expectedBs + delta, 2);
        }
      }
    }
    saveDatabase(db);
    res.json({ movement });
  });

  // Issue Fiscal Z Report (Admin only)
  app.post('/api/reports/z', requireAdmin, (req, res) => {
    const user = getRequestUser(req)!;
    const { registerId } = req.body as { registerId: string };
    const reg = db.registers.find((r) => r.id === registerId);
    if (!reg) {
      res.status(404).json({ error: 'Caja no encontrada.' });
      return;
    }
    const printer = db.printers.find((p) => p.id === reg.printerId);
    const todayPrefix = new Date().toISOString().slice(0, 10);
    const fiscalSales = db.sales.filter(
      (s) =>
        s.registerId === reg.id &&
        s.isFiscal &&
        s.documentKind === 'FACTURA_FISCAL' &&
        !s.zReportNumber &&
        s.date.slice(0, 10) <= todayPrefix,
    );

    const zNum = `Z-${String(db.settings.nextZSeq++).padStart(4, '0')}`;
    const rate = db.rates.bcvUsd;
    const exemptUsd = fiscalSales.reduce((acc, s) => acc + (s.status === 'COMPLETADA' ? s.exemptBaseUsd : 0), 0);
    const base16Usd = fiscalSales.reduce((acc, s) => acc + (s.status === 'COMPLETADA' ? s.taxableBase16Usd : 0), 0);
    const iva16Usd = fiscalSales.reduce((acc, s) => acc + (s.status === 'COMPLETADA' ? s.iva16Usd : 0), 0);
    const igtf3Usd = fiscalSales.reduce((acc, s) => acc + (s.status === 'COMPLETADA' ? s.igtf3Usd : 0), 0);
    const totalUsd = fiscalSales.reduce((acc, s) => acc + (s.status === 'COMPLETADA' ? s.totalUsd : 0), 0);
    const creditNotesCount = fiscalSales.filter((s) => s.status === 'ANULADA').length;

    for (const s of fiscalSales) {
      s.zReportNumber = zNum;
    }

    const sortedInvoices = [...fiscalSales].sort((a, b) => a.invoiceNumber.localeCompare(b.invoiceNumber));
    const zReport: ZReport = {
      id: `z-${Date.now()}`,
      zNumber: zNum,
      registerId: reg.id,
      registerCode: reg.code,
      printerModel: printer?.brandLabel || 'Impresora Fiscal',
      printerSerial: printer?.serialNumber || 'N/A',
      issuedAt: new Date().toISOString(),
      issuedBy: user.name,
      firstInvoice: sortedInvoices[0]?.invoiceNumber || 'SIN MOVIMIENTO',
      lastInvoice: sortedInvoices[sortedInvoices.length - 1]?.invoiceNumber || 'SIN MOVIMIENTO',
      invoicesCount: fiscalSales.length,
      creditNotesCount,
      exemptSalesBs: roundOfficial(exemptUsd * rate, 2),
      taxableBase16Bs: roundOfficial(base16Usd * rate, 2),
      iva16Bs: roundOfficial(iva16Usd * rate, 2),
      igtf3Bs: roundOfficial(igtf3Usd * rate, 2),
      totalSalesBs: roundOfficial(totalUsd * rate, 2),
      totalSalesUsd: roundOfficial(totalUsd, 2),
      exchangeRateUsed: rate,
    };

    db.zReports.unshift(zReport);
    saveDatabase(db);
    res.json({ zReport });
  });

  // Products CRUD (Admin only)
  app.post('/api/products', requireAdmin, (req, res) => {
    const p = req.body as Product;
    const nowIso = new Date().toISOString();
    const existingIdx = db.products.findIndex((item) => item.id === p.id);
    if (existingIdx >= 0) {
      db.products[existingIdx] = { ...p, updatedAt: nowIso };
      saveDatabase(db);
      res.json({ product: db.products[existingIdx] });
      return;
    }
    const created: Product = {
      ...p,
      id: p.id || `prod-${Date.now()}`,
      active: true,
      updatedAt: nowIso,
    };
    db.products.unshift(created);
    saveDatabase(db);
    res.json({ product: created });
  });

  app.delete('/api/products/:id', requireAdmin, (req, res) => {
    const prod = db.products.find((p) => p.id === req.params.id);
    if (!prod) {
      res.status(404).json({ error: 'Producto no encontrado.' });
      return;
    }
    prod.active = false;
    saveDatabase(db);
    res.json({ ok: true });
  });

  // Inventory Movements & Dual Stock Transfers (Admin only)
  app.post('/api/inventory/move', requireAdmin, (req, res) => {
    const user = getRequestUser(req)!;
    const {
      productId,
      movementType,
      inventoryBucket,
      quantity,
      referenceDoc,
      notes,
    } = req.body as {
      productId: string;
      movementType: 'AJUSTE_ENTRADA' | 'AJUSTE_SALIDA' | 'TRASLADO_A_FISCAL' | 'TRASLADO_A_NO_FISCAL' | 'AUTOCONSUMO' | 'RETIRO';
      inventoryBucket: 'fiscal' | 'no_fiscal';
      quantity: number;
      referenceDoc: string;
      notes?: string;
    };

    const prod = db.products.find((p) => p.id === productId);
    if (!prod) {
      res.status(404).json({ error: 'Producto no encontrado.' });
      return;
    }

    const qty = Math.max(0, Number(quantity || 0));
    const nowIso = new Date().toISOString();

    if (movementType === 'TRASLADO_A_FISCAL') {
      const prevNoFiscal = prod.stockNoFiscal;
      const prevFiscal = prod.stockFiscal;
      const actualMove = Math.min(qty, prevNoFiscal);
      prod.stockNoFiscal = Number((prevNoFiscal - actualMove).toFixed(4));
      prod.stockFiscal = Number((prevFiscal + actualMove).toFixed(4));
      db.kardex.unshift(
        {
          id: `kdx-${Date.now()}-a`,
          date: nowIso,
          productId: prod.id,
          productSku: prod.sku,
          productName: prod.name,
          inventoryBucket: 'no_fiscal',
          type: 'TRASLADO_A_FISCAL',
          referenceDoc: referenceDoc || 'TRASLADO-INT',
          qtyIn: 0,
          qtyOut: actualMove,
          previousBalance: prevNoFiscal,
          newBalance: prod.stockNoFiscal,
          unitCostUsd: prod.costUsd,
          userId: user.id,
          userName: user.name,
          notes: notes || 'Traslado de No Fiscal a Fiscal',
        },
        {
          id: `kdx-${Date.now()}-b`,
          date: nowIso,
          productId: prod.id,
          productSku: prod.sku,
          productName: prod.name,
          inventoryBucket: 'fiscal',
          type: 'TRASLADO_A_FISCAL',
          referenceDoc: referenceDoc || 'TRASLADO-INT',
          qtyIn: actualMove,
          qtyOut: 0,
          previousBalance: prevFiscal,
          newBalance: prod.stockFiscal,
          unitCostUsd: prod.costUsd,
          userId: user.id,
          userName: user.name,
          notes: notes || 'Ingreso por traslado desde No Fiscal',
        },
      );
    } else if (movementType === 'TRASLADO_A_NO_FISCAL') {
      const prevFiscal = prod.stockFiscal;
      const prevNoFiscal = prod.stockNoFiscal;
      const actualMove = Math.min(qty, prevFiscal);
      prod.stockFiscal = Number((prevFiscal - actualMove).toFixed(4));
      prod.stockNoFiscal = Number((prevNoFiscal + actualMove).toFixed(4));
      db.kardex.unshift(
        {
          id: `kdx-${Date.now()}-a`,
          date: nowIso,
          productId: prod.id,
          productSku: prod.sku,
          productName: prod.name,
          inventoryBucket: 'fiscal',
          type: 'TRASLADO_A_NO_FISCAL',
          referenceDoc: referenceDoc || 'TRASLADO-INT',
          qtyIn: 0,
          qtyOut: actualMove,
          previousBalance: prevFiscal,
          newBalance: prod.stockFiscal,
          unitCostUsd: prod.costUsd,
          userId: user.id,
          userName: user.name,
          notes: notes || 'Traslado de Fiscal a No Fiscal',
        },
        {
          id: `kdx-${Date.now()}-b`,
          date: nowIso,
          productId: prod.id,
          productSku: prod.sku,
          productName: prod.name,
          inventoryBucket: 'no_fiscal',
          type: 'TRASLADO_A_NO_FISCAL',
          referenceDoc: referenceDoc || 'TRASLADO-INT',
          qtyIn: actualMove,
          qtyOut: 0,
          previousBalance: prevNoFiscal,
          newBalance: prod.stockNoFiscal,
          unitCostUsd: prod.costUsd,
          userId: user.id,
          userName: user.name,
          notes: notes || 'Ingreso por traslado desde Fiscal',
        },
      );
    } else {
      const prev = inventoryBucket === 'fiscal' ? prod.stockFiscal : prod.stockNoFiscal;
      const next =
        movementType === 'AJUSTE_ENTRADA'
          ? Number((prev + qty).toFixed(4))
          : Math.max(0, Number((prev - qty).toFixed(4)));
      if (inventoryBucket === 'fiscal') prod.stockFiscal = next;
      else prod.stockNoFiscal = next;
      db.kardex.unshift({
        id: `kdx-${Date.now()}`,
        date: nowIso,
        productId: prod.id,
        productSku: prod.sku,
        productName: prod.name,
        inventoryBucket,
        type: movementType,
        referenceDoc: referenceDoc || 'AJUSTE-INV',
        qtyIn: movementType === 'AJUSTE_ENTRADA' ? qty : 0,
        qtyOut: movementType === 'AJUSTE_ENTRADA' ? 0 : qty,
        previousBalance: prev,
        newBalance: next,
        unitCostUsd: prod.costUsd,
        userId: user.id,
        userName: user.name,
        notes,
      });
    }

    prod.updatedAt = nowIso;
    saveDatabase(db);
    res.json({ product: prod, kardex: db.kardex.slice(0, 120) });
  });

  // Purchases (Libro de Compras + Stock & Kardex entry) - Admin only
  app.post('/api/purchases', requireAdmin, (req, res) => {
    const user = getRequestUser(req)!;
    const input = req.body as Omit<PurchaseRecord, 'id' | 'createdBy'>;
    const nowIso = new Date().toISOString();
    const purchase: PurchaseRecord = {
      ...input,
      id: `pur-${Date.now()}`,
      createdBy: user.name,
    };

    for (const item of purchase.items) {
      const prod = db.products.find((p) => p.id === item.productId);
      if (!prod) continue;
      const prevBal = purchase.isFiscal ? prod.stockFiscal : prod.stockNoFiscal;
      const newBal = Number((prevBal + item.quantity).toFixed(4));
      if (purchase.isFiscal) prod.stockFiscal = newBal;
      else prod.stockNoFiscal = newBal;
      prod.costUsd = item.unitCostUsd;
      prod.updatedAt = nowIso;

      db.kardex.unshift({
        id: `kdx-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        date: purchase.date || nowIso,
        productId: prod.id,
        productSku: prod.sku,
        productName: prod.name,
        inventoryBucket: purchase.isFiscal ? 'fiscal' : 'no_fiscal',
        type: purchase.isFiscal ? 'COMPRA_FISCAL' : 'COMPRA_NO_FISCAL',
        referenceDoc: `FAC-COMP ${purchase.invoiceNumber}`,
        qtyIn: item.quantity,
        qtyOut: 0,
        previousBalance: prevBal,
        newBalance: newBal,
        unitCostUsd: item.unitCostUsd,
        userId: user.id,
        userName: user.name,
        notes: purchase.supplierName,
      });
    }

    db.purchases.unshift(purchase);
    saveDatabase(db);
    res.json({ purchase });
  });

  // BCV & Exchange Rates (Admin only)
  app.post('/api/rates', requireAdmin, (req, res) => {
    const user = getRequestUser(req)!;
    const { bcvUsd, bcvEur, referentialUsd, activeRateSource } = req.body as {
      bcvUsd: number;
      bcvEur: number;
      referentialUsd: number;
      activeRateSource: 'BCV_USD' | 'BCV_EUR' | 'REFERENCIAL';
    };
    const nowIso = new Date().toISOString();
    const roundedUsd = roundOfficial(Number(bcvUsd), 2);
    const roundedEur = roundOfficial(Number(bcvEur), 2);
    const roundedRef = roundOfficial(Number(referentialUsd), 2);
    db.rates.bcvUsd = roundedUsd;
    db.rates.bcvEur = roundedEur;
    db.rates.referentialUsd = roundedRef;
    db.rates.rawBcvUsd = undefined;
    db.rates.rawBcvEur = undefined;
    db.rates.apiSourceUrl = undefined;
    db.rates.activeRateSource = activeRateSource || db.rates.activeRateSource;
    db.rates.updatedAt = nowIso;
    db.rates.updatedBy = user.name;
    db.rates.history.unshift({
      date: nowIso,
      bcvUsd: db.rates.bcvUsd,
      bcvEur: db.rates.bcvEur,
      referentialUsd: db.rates.referentialUsd,
      source: 'Actualización Manual Admin (Redondeo oficial)',
    });
    saveDatabase(db);
    res.json({ rates: db.rates });
  });

  app.post('/api/rates/fetch-bcv', requireAdmin, async (req, res) => {
    const user = getRequestUser(req)!;
    const candidateEndpoints = [
      'https://bcv.today/api/rate.json',
      'https://bcv.today/api/v1/rate.json',
    ];

    let payload: {
      USD?: number;
      EUR?: number;
      effective_date?: string;
      date?: string;
      updated_at?: string;
    } | null = null;
    let endpointUsed = '';

    for (const url of candidateEndpoints) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      try {
        const response = await fetch(url, {
          signal: controller.signal,
          headers: { Accept: 'application/json' },
        });
        clearTimeout(timer);
        if (!response.ok) continue;
        const contentType = response.headers.get('content-type') || '';
        if (!contentType.toLowerCase().includes('json')) continue;
        const json = (await response.json()) as {
          USD?: number;
          EUR?: number;
          effective_date?: string;
          date?: string;
          updated_at?: string;
        };
        if (typeof json.USD === 'number' && Number.isFinite(json.USD) && json.USD > 0) {
          payload = json;
          endpointUsed = url;
          break;
        }
      } catch {
        clearTimeout(timer);
      }
    }

    const nowIso = new Date().toISOString();
    if (payload && typeof payload.USD === 'number') {
      const rawUsd = roundOfficial(payload.USD, 4);
      const roundedUsd = roundOfficial(payload.USD, 2);
      const hasRealEur =
        typeof payload.EUR === 'number' && Number.isFinite(payload.EUR) && payload.EUR > 0;
      const rawEur = hasRealEur ? roundOfficial(payload.EUR!, 4) : db.rates.rawBcvEur;
      const roundedEur = hasRealEur ? roundOfficial(payload.EUR!, 2) : db.rates.bcvEur;
      const effectiveDate = payload.effective_date || payload.date || nowIso.slice(0, 10);

      db.rates.bcvUsd = roundedUsd;
      db.rates.bcvEur = roundedEur;
      db.rates.rawBcvUsd = rawUsd;
      db.rates.rawBcvEur = rawEur;
      db.rates.effectiveDate = effectiveDate;
      db.rates.apiSourceUrl = endpointUsed;
      db.rates.updatedAt = payload.updated_at || nowIso;
      db.rates.updatedBy = `${user.name} (bcv.today)`;
      db.rates.history.unshift({
        date: nowIso,
        bcvUsd: db.rates.bcvUsd,
        bcvEur: db.rates.bcvEur,
        referentialUsd: db.rates.referentialUsd,
        source: `bcv.today (${endpointUsed === 'https://bcv.today/api/v1/rate.json' ? 'API v1' : 'API'}) · Valor ${effectiveDate}`,
      });
      saveDatabase(db);
      res.json({
        rates: db.rates,
        synced: true,
        endpointUsed,
        effectiveDate,
        message: `Tasa sincronizada con ${endpointUsed} (fecha valor ${effectiveDate}) y redondeo matemático oficial.`,
      });
      return;
    }

    res.json({
      rates: db.rates,
      synced: false,
      message:
        'No fue posible conectar con https://bcv.today/api/rate.json ni con el endpoint oficial v1; se mantiene la tasa local vigente.',
    });
  });

  // Dynamic Rubro & Settings (Admin only)
  app.post('/api/settings/rubro', requireAdmin, (req, res) => {
    const { activeRubroId, rubros, settings } = req.body as {
      activeRubroId?: string;
      rubros?: AppBootstrapData['rubros'];
      settings?: Partial<AppBootstrapData['settings']>;
    };
    if (activeRubroId) db.settings.activeRubroId = activeRubroId;
    if (rubros) db.rubros = rubros;
    if (settings) db.settings = { ...db.settings, ...settings };
    saveDatabase(db);
    res.json({ settings: db.settings, rubros: db.rubros });
  });

  // Printers & Registers (Admin only)
  app.post('/api/printers', requireAdmin, (req, res) => {
    const printer = req.body as AppBootstrapData['printers'][number];
    const idx = db.printers.findIndex((p) => p.id === printer.id);
    if (idx >= 0) db.printers[idx] = printer;
    else db.printers.push({ ...printer, id: printer.id || `prt-${Date.now()}` });
    saveDatabase(db);
    res.json({ printers: db.printers });
  });

  app.delete('/api/printers/:id', requireAdmin, (req, res) => {
    const { id } = req.params;
    const before = db.printers.length;
    db.printers = db.printers.filter((p) => p.id !== id);
    if (db.printers.length === before) {
      res.status(404).json({ error: 'Impresora no encontrada.' });
      return;
    }
    saveDatabase(db);
    res.json({ printers: db.printers });
  });

  app.post('/api/printers/probe', requireAdmin, async (req, res) => {
    const body = req.body as {
      host?: string;
      port?: number;
      brand?: PrinterBrand;
      protocol?: PrinterProtocol;
      timeoutMs?: number;
    };

    const rawHost = String(body.host || '').trim();
    // Strict validation: only valid IPv4/IPv6/hostname, no schemes/spaces/slashes
    const isValidHost =
      /^[a-zA-Z0-9.-]{1,253}$/.test(rawHost) || /^[a-fA-F0-9:]{2,45}$/.test(rawHost);
    if (!rawHost || !isValidHost || rawHost.startsWith('-')) {
      res.status(400).json({
        ok: false,
        connected: false,
        errorCode: 'INVALID_HOST',
        message: 'Dirección IP o nombre de host inválido. Use una IP local (ej. 192.168.1.50).',
        logs: ['Host rechazado por validación de formato.'],
      });
      return;
    }

    const catalogEntry = body.brand ? getCatalogEntry(body.brand) : undefined;
    const protocol: PrinterProtocol = body.protocol || catalogEntry?.protocol || 'ESCPOS';
    const portNum = Number(body.port || catalogEntry?.defaultTcpPort || 9100);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      res.status(400).json({
        ok: false,
        connected: false,
        errorCode: 'INVALID_PORT',
        message: 'Puerto TCP inválido. Debe estar entre 1 y 65535 (ej. 9100 o 1600).',
        logs: ['Puerto TCP fuera de rango permitido.'],
      });
      return;
    }

    const timeoutMs = Math.min(Math.max(Number(body.timeoutMs) || 2500, 800), 4500);
    const logs: string[] = [];
    const stamp = () => new Date().toLocaleTimeString('es-VE', { hour12: false });
    const pushLog = (m: string) => logs.push(`[${stamp()}] ${m}`);

    pushLog(`Iniciando socket TCP real hacia ${rawHost}:${portNum} (protocolo ${protocol}, timeout ${timeoutMs}ms)...`);

    const frames = getProbeFramesForProtocol(protocol);

    const probeResult = await new Promise<{
      ok: boolean;
      connected: boolean;
      hasResponse: boolean;
      responseHex?: string;
      responseAscii?: string;
      detectedSerial?: string;
      errorCode?: string;
      message: string;
    }>((resolve) => {
      const socket = new net.Socket();
      const receivedChunks: Buffer[] = [];
      let settled = false;
      let collectTimer: ReturnType<typeof setTimeout> | undefined;

      const finish = (payload: {
        ok: boolean;
        connected: boolean;
        hasResponse: boolean;
        responseHex?: string;
        responseAscii?: string;
        detectedSerial?: string;
        errorCode?: string;
        message: string;
      }) => {
        if (settled) return;
        settled = true;
        if (collectTimer) clearTimeout(collectTimer);
        socket.removeAllListeners();
        try {
          socket.destroy();
        } catch {
          // ignore
        }
        resolve(payload);
      };

      socket.setTimeout(timeoutMs);

      socket.on('connect', () => {
        pushLog(`Conexión TCP establecida con ${rawHost}:${portNum}.`);
        for (const f of frames) {
          pushLog(`Enviando ${f.label}: ${bytesToHex(f.bytes)}`);
          socket.write(Buffer.from(f.bytes));
        }
        // Wait up to 1600ms for real response bytes from the printer
        collectTimer = setTimeout(() => {
          const merged = Buffer.concat(receivedChunks);
          if (merged.length > 0) {
            const arr = new Uint8Array(merged);
            const hex = bytesToHex(arr);
            const ascii = bytesToPrintableAscii(arr);
            const detectedSerial = parseFiscalSerialFromBytes(arr, protocol);
            pushLog(`Respuesta real recibida (${arr.length} bytes): ${hex}`);
            if (detectedSerial) {
              pushLog(`Serial fiscal detectado automáticamente: ${detectedSerial}`);
            }
            finish({
              ok: true,
              connected: true,
              hasResponse: true,
              responseHex: hex,
              responseAscii: ascii,
              detectedSerial,
              message: detectedSerial
                ? `Conexión TCP exitosa e impresora respondió (${arr.length} bytes). Serial detectado: ${detectedSerial}.`
                : protocol === 'ESCPOS'
                ? `Conexión TCP exitosa con impresora térmica ESC/POS (${arr.length} bytes recibidos).`
                : `Conexión TCP exitosa (${arr.length} bytes), pero no se encontró serial fiscal legible. Ingréselo manualmente.`,
            });
          } else {
            pushLog('Puerto TCP abierto, pero la impresora no envió bytes de respuesta dentro de 1.6s.');
            finish({
              ok: true,
              connected: true,
              hasResponse: false,
              message:
                protocol === 'ESCPOS'
                  ? `Puerto TCP ${rawHost}:${portNum} abierto y accesible (muchas térmicas LAN aceptan impresión sin responder a DLE EOT por socket).`
                  : `Puerto TCP ${rawHost}:${portNum} abierto, pero no respondió trama fiscal. Verifique si requiere spooler/driver local o cargue el serial manualmente.`,
            });
          }
        }, 1600);
      });

      socket.on('data', (chunk: Buffer) => {
        receivedChunks.push(chunk);
      });

      socket.on('timeout', () => {
        pushLog(`Tiempo de espera agotado al conectar con ${rawHost}:${portNum}.`);
        finish({
          ok: false,
          connected: false,
          hasResponse: false,
          errorCode: 'ETIMEDOUT',
          message: `No hubo respuesta en ${rawHost}:${portNum} (tiempo agotado). Verifique que la impresora esté encendida, en la misma red que el servidor y sin firewall bloqueando el puerto.`,
        });
      });

      socket.on('error', (err: NodeJS.ErrnoException) => {
        const code = err.code || 'SOCKET_ERROR';
        pushLog(`Error de socket TCP (${code}): ${err.message}`);
        let friendly = `No se pudo conectar a ${rawHost}:${portNum} (${err.message}).`;
        if (code === 'ECONNREFUSED') {
          friendly = `Conexión rechazada por ${rawHost}:${portNum}. El puerto no está escuchando o la impresora no tiene servicio TCP activo.`;
        } else if (code === 'ENOTFOUND') {
          friendly = `No se encontró el host "${rawHost}". Verifique la dirección IP ingresada.`;
        } else if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
          friendly = `La dirección ${rawHost} no es alcanzable desde este servidor. Recuerde que un servidor en la nube no ve IPs privadas LAN (192.168.x.x) sin VPN/túnel; para equipos locales USB/COM use WebSerial en Chrome/Edge.`;
        }
        finish({
          ok: false,
          connected: false,
          hasResponse: false,
          errorCode: code,
          message: friendly,
        });
      });

      socket.connect(portNum, rawHost);
    });

    res.json({ ...probeResult, logs });
  });

  app.post('/api/printers/print-raw', requireAuth, async (req, res) => {
    const body = req.body as {
      host?: string;
      port?: number;
      dataBase64?: string;
      timeoutMs?: number;
    };

    const rawHost = String(body.host || '').trim();
    const isValidHost =
      /^[a-zA-Z0-9.-]{1,253}$/.test(rawHost) || /^[a-fA-F0-9:]{2,45}$/.test(rawHost);
    if (!rawHost || !isValidHost || rawHost.startsWith('-')) {
      res.status(400).json({ ok: false, message: 'Dirección IP inválida para impresión directa LAN.' });
      return;
    }

    const portNum = Number(body.port || 9100);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      res.status(400).json({ ok: false, message: 'Puerto TCP inválido (use 9100 para ESC/POS).' });
      return;
    }

    const b64 = String(body.dataBase64 || '');
    if (!b64 || b64.length > 90000) {
      res.status(400).json({ ok: false, message: 'Datos de ticket vacíos o demasiado grandes (máx. 64 KB).' });
      return;
    }

    let rawBuffer: Buffer;
    try {
      rawBuffer = Buffer.from(b64, 'base64');
    } catch {
      res.status(400).json({ ok: false, message: 'Formato base64 inválido para envío ESC/POS.' });
      return;
    }
    if (rawBuffer.length === 0 || rawBuffer.length > 65536) {
      res.status(400).json({ ok: false, message: 'Trama binaria inválida.' });
      return;
    }

    const timeoutMs = Math.min(Math.max(Number(body.timeoutMs) || 3000, 1000), 5000);

    const outcome = await new Promise<{ ok: boolean; message: string }>((resolve) => {
      const socket = new net.Socket();
      let settled = false;
      const done = (result: { ok: boolean; message: string }) => {
        if (settled) return;
        settled = true;
        socket.removeAllListeners();
        try {
          socket.destroy();
        } catch {
          // ignore
        }
        resolve(result);
      };

      socket.setTimeout(timeoutMs);
      socket.on('connect', () => {
        socket.write(rawBuffer, (err) => {
          if (err) {
            done({ ok: false, message: `Error al escribir ticket en ${rawHost}:${portNum} (${err.message}).` });
            return;
          }
          socket.end();
          setTimeout(() => {
            done({
              ok: true,
              message: `Ticket ESC/POS (${rawBuffer.length} bytes) enviado correctamente a ${rawHost}:${portNum}.`,
            });
          }, 150);
        });
      });
      socket.on('timeout', () => {
        done({
          ok: false,
          message: `Tiempo agotado al enviar impresión a ${rawHost}:${portNum}. Verifique que la impresora esté encendida y accesible en la red.`,
        });
      });
      socket.on('error', (err: NodeJS.ErrnoException) => {
        done({
          ok: false,
          message: `No se pudo imprimir por red en ${rawHost}:${portNum} (${err.code || err.message}).`,
        });
      });
      socket.connect(portNum, rawHost);
    });

    res.json(outcome);
  });

  app.post('/api/registers', requireAdmin, (req, res) => {
    const reg = req.body as AppBootstrapData['registers'][number];
    const idx = db.registers.findIndex((r) => r.id === reg.id);
    if (idx >= 0) db.registers[idx] = { ...db.registers[idx], ...reg };
    else db.registers.push({ ...reg, id: reg.id || `caja-${Date.now()}`, status: 'CERRADA', openingUsd: 0, openingBs: 0 });
    saveDatabase(db);
    res.json({ registers: db.registers });
  });

  // Users CRUD (Admin only)
  app.post('/api/users', requireAdmin, (req, res) => {
    const u = req.body as UserAccount;
    const idx = db.users.findIndex((x) => x.id === u.id);
    if (idx >= 0) {
      db.users[idx] = { ...db.users[idx], ...u };
    } else {
      db.users.push({
        ...u,
        id: u.id || `usr-${Date.now()}`,
        createdAt: new Date().toISOString(),
        active: true,
      });
    }
    saveDatabase(db);
    res.json({ users: db.users });
  });

  // Local SQLite Database status & hot backup (Admin only)
  app.get('/api/system/database-info', requireAdmin, (_req, res) => {
    try {
      res.json(getSqliteDatabaseInfo());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error leyendo base de datos SQLite.' });
    }
  });

  app.get('/api/system/backup-sqlite', requireAdmin, (_req, res) => {
    try {
      const buffer = createSqliteBackupBuffer();
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      res.setHeader('Content-Type', 'application/x-sqlite3');
      res.setHeader('Content-Disposition', `attachment; filename="zentaly-pos-backup-${stamp}.sqlite"`);
      res.send(buffer);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'No se pudo generar el respaldo SQLite.' });
    }
  });

  // Vite middleware or production static files
  if (process.env.NODE_ENV !== 'production') {
    if (process.env.DISABLE_HMR === undefined || process.env.DISABLE_HMR === '') {
      process.env.DISABLE_HMR = 'true';
    }
    if (process.env.DISABLE_HMR === 'true') {
      app.get('/@vite/client', (_req, res) => {
        res.type('application/javascript').send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  }
  style.textContent = content;
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function injectQuery(url, queryToInject) {
  if (!url || !queryToInject) return url;
  const [pathPart, hashPart] = url.split('#');
  const sep = pathPart.includes('?') ? '&' : '?';
  return pathPart + sep + queryToInject + (hashPart ? '#' + hashPart : '');
}
export function createHotContext() {
  const noop = () => {};
  return {
    data: {},
    accept: noop,
    acceptExports: noop,
    dispose: noop,
    prune: noop,
    invalidate: noop,
    decline: noop,
    on: noop,
    off: noop,
    send: noop,
  };
}
export class ErrorOverlay extends HTMLElement {}
`);
      });
    }
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  const PORT = 3000;
  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`ZENTALY POS server running on http://0.0.0.0:${PORT} (SQLite: ${SQLITE_DB_PATH})`);
  });

  const shutdown = () => {
    server.close(() => {
      closeSqliteDatabase();
      process.exit(0);
    });
    setTimeout(() => {
      closeSqliteDatabase();
      process.exit(0);
    }, 1500).unref();
  };

  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

interface ClientPayload {
  id?: string;
  rifOrCedula: string;
  name: string;
  tier: 'Detal' | 'Contratista' | 'Mayorista' | 'VIP';
  discountPercent: number;
  phone: string;
  address: string;
  email?: string;
  creditLimitUsd: number;
  balanceUsd: number;
  balanceVes: number;
}

startServer();
