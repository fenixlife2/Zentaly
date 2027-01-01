import express from 'express';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import fs from 'fs';
import net from 'net';
import { startLanDiscovery } from './server/lanDiscovery.ts';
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
  saveRubroTemplatesToSqlite,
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
import { areInventoryBalancesValid, getRestoredInventoryBalance } from './src/utils/inventoryValidation.ts';
import { withRollbackSnapshot } from './src/utils/transaction.ts';
import { findDuplicateSupplierBarcode, findDuplicateSupplierProductCode, normalizeProductSupplierAssociations } from './src/utils/productSuppliers.ts';
import { findDuplicatePurchaseDocument } from './src/utils/purchaseValidation.ts';
import { isAllowedNewSaleStatus } from './src/utils/saleValidation.ts';
import { applyCashMovement, reconcileClosedSessionAfterOfflineCash } from './src/utils/cashReconciliation.ts';
import {
  calculatePaymentUsdEquivalent,
  normalizePaymentBreakdown,
  refundDoesNotExceedOriginal,
  refundMatchesPaidAmount,
} from './src/utils/payments.ts';
import type {
  AppBootstrapData,
  CashMovement,
  PaymentBreakdown,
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

// Keep catalog mutations and their SQLite persistence in one rollback boundary.
function persistDatabaseMutation<T>(mutation: () => T): T {
  return withRollbackSnapshot(
    db,
    (snapshot) => { db = snapshot; },
    () => {
      const result = mutation();
      saveDatabase(db);
      return result;
    },
  );
}

let db: AppBootstrapData = loadDatabaseFromSqlite();

// Add newly shipped built-in rubro fields without replacing user-defined templates,
// existing field settings, products, or operational records.
let rubroTemplatesChanged = false;
for (const defaultRubro of createInitialSeedData().rubros) {
  const existingRubro = db.rubros.find((rubro) => rubro.id === defaultRubro.id);
  if (!existingRubro) {
    db.rubros.push(structuredClone(defaultRubro));
    rubroTemplatesChanged = true;
    continue;
  }
  const mergedCategories = Array.from(new Set([...(existingRubro.categories || []), ...defaultRubro.categories]));
  if (mergedCategories.length !== (existingRubro.categories || []).length) {
    existingRubro.categories = mergedCategories;
    rubroTemplatesChanged = true;
  }
  const existingFields = existingRubro.fields || [];
  for (const defaultField of defaultRubro.fields) {
    const currentField = existingFields.find((field) => field.key === defaultField.key);
    if (!currentField) {
      existingFields.push(structuredClone(defaultField));
      rubroTemplatesChanged = true;
    } else if (defaultField.categories && !currentField.categories) {
      currentField.categories = [...defaultField.categories];
      rubroTemplatesChanged = true;
    }
  }
  existingRubro.fields = existingFields;
}
if (rubroTemplatesChanged) saveRubroTemplatesToSqlite(db.rubros);

// Backward-compatible, in-memory normalization for SQLite records created before
// the additional payment methods existed. Existing amounts are preserved; only
// absent or invalid fields receive a zero default.
for (const sale of db.sales || []) {
  sale.paymentBreakdown = normalizePaymentBreakdown(sale.paymentBreakdown);
  if (sale.refundBreakdown) {
    sale.refundBreakdown = normalizePaymentBreakdown(sale.refundBreakdown);
  }
}
for (const session of db.sessions || []) {
  session.byMethod = normalizePaymentBreakdown(session.byMethod);
}

const activeSessions = new Map<string, { userId: string; expiresAt: number }>();
const loginAttempts = new Map<string, { count: number; windowStartedAt: number; blockedUntil?: number }>();
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 8;
function getBearerToken(req: express.Request): string | undefined {
  const header = req.header('authorization') || '';
  return /^Bearer ([A-Za-z0-9_-]{40,})$/.exec(header)?.[1];
}
function getRequestUser(req: express.Request): UserAccount | undefined {
  const token = getBearerToken(req);
  if (!token) return undefined;
  const session = activeSessions.get(token);
  if (!session) return undefined;
  if (session.expiresAt <= Date.now()) { activeSessions.delete(token); return undefined; }
  return db.users.find((u) => u.id === session.userId && u.active);
}
function requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (!getRequestUser(req)) { res.status(401).json({ error: 'Sesión no válida o vencida. Inicie sesión nuevamente.' }); return; }
  next();
}
function requireAdmin(req: express.Request, res: express.Response, next: express.NextFunction) {
  const user = getRequestUser(req);
  if (!user) { res.status(401).json({ error: 'Sesión no válida.' }); return; }
  if (user.role !== 'admin') { res.status(403).json({ error: 'Acceso denegado: Se requiere rol de Administrador.' }); return; }
  next();
}
function verifyAndUpgradePin(user: UserAccount, suppliedPin: string): boolean {
  const stored = String(user.pin || '');
  if (stored.startsWith('scrypt$')) {
    const [, salt, expectedHex] = stored.split('$');
    if (!salt || !expectedHex || !/^[a-f0-9]{128}$/i.test(expectedHex)) return false;
    const actual = scryptSync(suppliedPin, salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    return expected.length === actual.length && timingSafeEqual(actual, expected);
  }
  if (stored !== suppliedPin) return false;
  const salt = randomBytes(16).toString('hex');
  user.pin = 'scrypt$' + salt + '$' + scryptSync(suppliedPin, salt, 64).toString('hex');
  saveDatabase(db);
  return true;
}

function applySaleToDb(saleInput: Omit<SaleRecord, 'id'> & { id?: string }, actor: UserAccount): SaleRecord {
  if (!saleInput || typeof saleInput !== 'object' ||
      !Array.isArray(saleInput.items) || saleInput.items.length === 0) {
    throw Object.assign(new Error('La venta debe contener al menos un producto.'), { statusCode: 400 });
  }
  if (!isAllowedNewSaleStatus(saleInput.status)) {
    throw Object.assign(new Error('El estado de una nueva venta debe ser COMPLETADA. Las anulaciones deben realizarse desde el proceso administrativo correspondiente.'), { statusCode: 400 });
  }
  if (saleInput.offlineCreated) {
    const offlineTimestamp = typeof saleInput.date === 'string' ? Date.parse(saleInput.date) : NaN;
    if (!Number.isFinite(offlineTimestamp) || offlineTimestamp > Date.now() + 5 * 60 * 1000) {
      throw Object.assign(new Error('La fecha de la venta offline no es válida o está adelantada.'), { statusCode: 400 });
    }
    const priorRateHistory = (db.rates.history || [])
      .filter((entry) => {
        const entryTime = Date.parse(entry.date);
        return Number.isFinite(entryTime) && entryTime <= offlineTimestamp;
      })
      .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))[0];
    if (priorRateHistory) {
      const historicalRate = priorRateHistory.activeRateSource === 'BCV_EUR'
        ? priorRateHistory.bcvEur
        : priorRateHistory.activeRateSource === 'REFERENCIAL'
        ? priorRateHistory.referentialUsd
        : priorRateHistory.activeRateSource === 'BCV_USD'
        ? priorRateHistory.bcvUsd
        : undefined;
      const allowedRates = Number.isFinite(historicalRate)
        ? [historicalRate as number]
        : [priorRateHistory.bcvUsd, priorRateHistory.bcvEur, priorRateHistory.referentialUsd];
      if (!allowedRates.some((rate) => Number.isFinite(rate) &&
          Math.abs(roundOfficial(rate, 2) - roundOfficial(saleInput.exchangeRateUsed, 2)) <= 0.01)) {
        throw Object.assign(new Error('La tasa de la venta offline no coincide con el historial de tasas vigente en la fecha de la venta.'), { statusCode: 409 });
      }
    } else {
      const rateUpdatedAt = Date.parse(db.rates.updatedAt);
      if (Number.isFinite(rateUpdatedAt) && rateUpdatedAt <= offlineTimestamp) {
        const currentHistoricalRate = db.rates.activeRateSource === 'BCV_EUR'
          ? db.rates.bcvEur
          : db.rates.activeRateSource === 'REFERENCIAL'
          ? db.rates.referentialUsd
          : db.rates.bcvUsd;
        if (Math.abs(roundOfficial(currentHistoricalRate, 2) - roundOfficial(saleInput.exchangeRateUsed, 2)) > 0.01) {
          throw Object.assign(new Error('La tasa de la venta offline no coincide con la tasa vigente registrada.'), { statusCode: 409 });
        }
      }
    }
  }
  const nowIso = new Date().toISOString();
  const isFiscal = saleInput.isFiscal && saleInput.documentKind === 'FACTURA_FISCAL';
  const isQuote = saleInput.documentKind === 'COTIZACION';
  if (!['FACTURA_FISCAL', 'NOTA_ENTREGA_NO_FISCAL', 'NOTA_CREDITO', 'COTIZACION'].includes(saleInput.documentKind)) throw Object.assign(new Error('Tipo de documento inválido.'), { statusCode: 400 });
  if (saleInput.documentKind === 'NOTA_CREDITO') throw Object.assign(new Error('Las notas de crédito se generan únicamente mediante la anulación de un documento original.'), { statusCode: 400 });
  const register = db.registers.find((r) => r.id === saleInput.registerId);
  if (!register) throw Object.assign(new Error('Caja no encontrada.'), { statusCode: 400 });
  const client = db.clients.find((candidate) => candidate.id === saleInput.clientId);
  if (!client) throw Object.assign(new Error('Debe seleccionar un cliente válido para registrar el documento.'), { statusCode: 400 });
  if (actor.role === 'cashier' && (!actor.assignedRegisterId || actor.assignedRegisterId !== register.id)) throw Object.assign(new Error('No puede registrar ventas fuera de su caja asignada.'), { statusCode: 403 });
  const activeSession = register.currentSessionId
    ? db.sessions.find((session) => session.id === register.currentSessionId && session.registerId === register.id && session.status === 'ABIERTA')
    : undefined;
  if (saleInput.offlineCreated && saleInput.sessionId) {
    const originSession = db.sessions.find((session) =>
      session.id === saleInput.sessionId && session.registerId === register.id &&
      (actor.role !== 'cashier' || session.cashierId === actor.id)
    );
    if (!originSession) {
      throw Object.assign(new Error('La sesión de caja original de la venta offline no existe o no corresponde al cajero.'), { statusCode: 409 });
    }
    const offlineSaleTimestamp = Date.parse(saleInput.date);
    const sessionOpenedAt = Date.parse(originSession.openedAt);
    const sessionClosedAt = originSession.closedAt ? Date.parse(originSession.closedAt) : Date.now();
    const clockToleranceMs = 5 * 60 * 1000;
    if (!Number.isFinite(sessionOpenedAt) || !Number.isFinite(sessionClosedAt) ||
        offlineSaleTimestamp < sessionOpenedAt - clockToleranceMs ||
        offlineSaleTimestamp > sessionClosedAt + clockToleranceMs) {
      throw Object.assign(new Error('La fecha de la venta offline no corresponde al horario de la sesión de caja original.'), { statusCode: 409 });
    }
  }
  if (!isQuote && saleInput.status === 'COMPLETADA' && !saleInput.offlineCreated &&
      (register.status !== 'ABIERTA' || !activeSession)) {
    throw Object.assign(new Error('Debe existir una sesión de caja abierta para completar una venta.'), { statusCode: 409 });
  }
  if (actor.role === 'cashier') {
    if (actor.assignedRegisterId !== register.id) {
      throw Object.assign(new Error('No puede registrar ventas fuera de su caja asignada.'), { statusCode: 403 });
    }
    if (!saleInput.offlineCreated && (
      register.status !== 'ABIERTA' || register.currentCashierId !== actor.id ||
      !activeSession || activeSession.cashierId !== actor.id
    )) {
      throw Object.assign(new Error('Debe tener una sesión de caja abierta y asignada para registrar ventas.'), { statusCode: 409 });
    }
  }
  const requiredByProduct = new Map<string, number>();
  for (const item of saleInput.items) {
    if (!item.productId || !Number.isFinite(item.baseQuantity) || item.baseQuantity <= 0 ||
        item.baseQuantity > 100000000 || !Number.isFinite(item.quantity) || item.quantity <= 0 ||
        !Number.isFinite(item.factor) || item.factor <= 0 || !Number.isFinite(item.unitPriceUsd) || item.unitPriceUsd < 0 ||
        !Number.isFinite(item.discountPercent) || item.discountPercent < 0 || item.discountPercent > 100 ||
        !Number.isFinite(item.subtotalUsd) || item.subtotalUsd < 0 ||
        !Number.isFinite(item.taxUsd) || item.taxUsd < 0 || !Number.isFinite(item.totalUsd) || item.totalUsd < 0) throw Object.assign(new Error('Producto, presentación, precio o cantidad inválida en la venta.'), { statusCode: 400 });
    const product = db.products.find((p) => p.id === item.productId && p.active);
    if (!product) throw Object.assign(new Error('Uno de los productos no existe o está inactivo.'), { statusCode: 400 });
    requiredByProduct.set(item.productId, (requiredByProduct.get(item.productId) || 0) + item.baseQuantity);
  }
  if (!isQuote && saleInput.status === 'COMPLETADA') {
    for (const [productId, required] of requiredByProduct) {
      const product = db.products.find((p) => p.id === productId)!;
      const available = isFiscal ? product.stockFiscal : product.stockNoFiscal;
      if (!Number.isFinite(available) || available < required) throw Object.assign(new Error('Inventario insuficiente para ' + product.name + '. Disponible: ' + available + '.'), { statusCode: 409 });
    }
  }
  if (!['EFECTIVO_USD', 'EFECTIVO_BS', 'PUNTO_DEBITO', 'BIOPAGO', 'TRANSFERENCIA_BS', 'ZELLE_USD', 'CASHEA_USD', 'PAGO_MOVIL_TRANSF', 'MIXTO', 'CREDITO'].includes(saleInput.paymentMethod)) {
    throw Object.assign(new Error('Método de pago inválido.'), { statusCode: 400 });
  }
  const rawPayment = saleInput.paymentBreakdown as Partial<PaymentBreakdown> | undefined;
  const payment: PaymentBreakdown = {
    efectivoUsd: rawPayment?.efectivoUsd ?? 0,
    efectivoBs: rawPayment?.efectivoBs ?? 0,
    puntoDebitoBs: rawPayment?.puntoDebitoBs ?? 0,
    biopagoBs: rawPayment?.biopagoBs ?? 0,
    transferenciaBs: rawPayment?.transferenciaBs ?? 0,
    pagoMovilBs: rawPayment?.pagoMovilBs ?? 0,
    zelleUsd: rawPayment?.zelleUsd ?? 0,
    casheaUsd: rawPayment?.casheaUsd ?? 0,
    creditoUsd: rawPayment?.creditoUsd ?? 0,
  };
  if (!rawPayment || Object.values(payment).some((amount) => !Number.isFinite(amount) || amount < 0)) {
    throw Object.assign(new Error('Desglose de pago inválido.'), { statusCode: 400 });
  }
  const saleAmounts = [saleInput.exchangeRateUsed, saleInput.totalUsd, saleInput.totalVes,
    saleInput.subtotalUsd, saleInput.discountUsd, saleInput.exemptBaseUsd,
    saleInput.taxableBase16Usd, saleInput.taxableBase8Usd, saleInput.iva16Usd,
    saleInput.iva8Usd, saleInput.igtf3Usd, saleInput.amountReceivedUsd, saleInput.changeUsd,
    saleInput.amountReceivedBs ?? 0, saleInput.changeBs ?? 0];
  if (saleAmounts.some((amount) => !Number.isFinite(amount) || amount < 0) || saleInput.exchangeRateUsed <= 0) {
    throw Object.assign(new Error('Los montos, la tasa y los totales de la venta deben ser válidos.'), { statusCode: 400 });
  }
  if (!isQuote && saleInput.isFiscal !== (saleInput.documentKind === 'FACTURA_FISCAL')) {
    throw Object.assign(new Error('El tipo de documento no coincide con la modalidad fiscal de la venta.'), { statusCode: 400 });
  }
  if (!saleInput.offlineCreated) {
    const currentRate = db.rates.activeRateSource === 'BCV_EUR'
      ? db.rates.bcvEur
      : db.rates.activeRateSource === 'REFERENCIAL'
      ? db.rates.referentialUsd
      : db.rates.bcvUsd;
    if (roundOfficial(saleInput.exchangeRateUsed, 2) !== roundOfficial(currentRate, 2)) {
      throw Object.assign(new Error('La tasa de cambio cambió. Actualice la pantalla antes de registrar la venta.'), { statusCode: 409 });
    }
  }
  if (!isQuote && saleInput.status === 'COMPLETADA') {
    const paidUsdEquivalent = calculatePaymentUsdEquivalent(payment, saleInput.exchangeRateUsed);
    if (Math.abs(paidUsdEquivalent - saleInput.totalUsd) > 0.02) {
      throw Object.assign(new Error('El desglose de pagos no cubre exactamente el total de la venta.'), { statusCode: 409 });
    }
    const paymentMethods: Record<string, keyof PaymentBreakdown> = {
      EFECTIVO_USD: 'efectivoUsd',
      EFECTIVO_BS: 'efectivoBs',
      PUNTO_DEBITO: 'puntoDebitoBs',
      BIOPAGO: 'biopagoBs',
      TRANSFERENCIA_BS: 'transferenciaBs',
      ZELLE_USD: 'zelleUsd',
      CASHEA_USD: 'casheaUsd',
      PAGO_MOVIL_TRANSF: 'pagoMovilBs',
      CREDITO: 'creditoUsd',
    };
    const primaryMethod = paymentMethods[saleInput.paymentMethod];
    if (primaryMethod && Object.entries(payment).some(([key, amount]) =>
      key !== primaryMethod && amount > 0
    )) {
      throw Object.assign(new Error('El desglose de pagos no corresponde al método de pago seleccionado.'), { statusCode: 409 });
    }
    if (saleInput.paymentMethod === 'EFECTIVO_USD' &&
        (saleInput.amountReceivedUsd + 0.001 < saleInput.totalUsd ||
         roundOfficial(saleInput.changeUsd, 2) !== roundOfficial(saleInput.amountReceivedUsd - saleInput.totalUsd, 2))) {
      throw Object.assign(new Error('El efectivo recibido o el vuelto no coincide con el total de la venta.'), { statusCode: 409 });
    }
    if (saleInput.paymentMethod === 'EFECTIVO_BS' &&
        ((saleInput.amountReceivedBs ?? 0) + 0.001 < saleInput.totalVes ||
         roundOfficial(saleInput.changeBs ?? 0, 2) !== roundOfficial((saleInput.amountReceivedBs ?? 0) - saleInput.totalVes, 2))) {
      throw Object.assign(new Error('El efectivo recibido o el vuelto en bolívares no coincide con el total de la venta.'), { statusCode: 409 });
    }
  }
  if (saleInput.items.some((item) => !['general_16', 'reduced_8', 'exempt_0'].includes(String(item.taxType)))) {
    throw Object.assign(new Error('Tipo de impuesto inválido en uno de los productos.'), { statusCode: 400 });
  }

  // Recalculate every line and document total from the trusted product catalogue.
  // The browser may request a discount, but it cannot choose a different unit price,
  // presentation factor, tax class, subtotal, tax amount or document total.
  const computed = {
    gross: 0, discount: 0, exempt: 0, taxable16: 0, taxable8: 0, iva16: 0, iva8: 0,
  };
  for (const item of saleInput.items) {
    const product = db.products.find((candidate) => candidate.id === item.productId)!;
    const unitOptions = Array.isArray(product.unitOptions) && product.unitOptions.length > 0
      ? product.unitOptions
      : [{ code: product.baseUnit, label: product.baseUnit, factor: 1, priceUsd: product.priceUsd }];
    const unit = unitOptions.find((option) =>
      option.code === item.unitCode && option.label === item.unitLabel &&
      option.factor === item.factor &&
      roundOfficial(option.priceUsd, 4) === roundOfficial(item.unitPriceUsd, 4)
    );
    if (!unit || item.unitLabel !== unit.label ||
        item.sku !== product.sku || item.name !== product.name ||
        (item.packLabel || '') !== (product.packUnitLabel || '') ||
        !Number.isFinite(unit.factor) || unit.factor <= 0 ||
        !Number.isFinite(unit.priceUsd) || unit.priceUsd < 0 ||
        item.factor !== unit.factor ||
        roundOfficial(item.unitPriceUsd, 4) !== roundOfficial(unit.priceUsd, 4) ||
        roundOfficial(item.baseQuantity, 4) !== roundOfficial(item.quantity * unit.factor, 4)) {
      throw Object.assign(new Error('La presentación, el factor o el precio unitario no coincide con el catálogo del producto.'), { statusCode: 409 });
    }
    if (!isQuote && item.taxType !== (isFiscal ? product.taxType : 'exempt_0')) {
      throw Object.assign(new Error('El tipo de impuesto de la línea no coincide con la configuración del producto.'), { statusCode: 409 });
    }
    const gross = item.quantity * unit.priceUsd;
    const discount = gross * (item.discountPercent / 100);
    const net = roundOfficial(gross - discount, 2);
    const taxType = item.taxType;
    const taxRate = taxType === 'general_16'
      ? db.settings.ivaGeneralPercent / 100
      : taxType === 'reduced_8'
      ? db.settings.ivaReducedPercent / 100
      : 0;
    const tax = roundOfficial(net * taxRate, 2);
    const lineTotal = roundOfficial(net + tax, 2);
    if (roundOfficial(item.subtotalUsd, 2) !== net ||
        roundOfficial(item.taxUsd, 2) !== tax ||
        roundOfficial(item.totalUsd, 2) !== lineTotal) {
      throw Object.assign(new Error('El subtotal, IVA o total de una línea no coincide con el cálculo del servidor.'), { statusCode: 409 });
    }
    computed.gross += gross;
    computed.discount += discount;
    if (taxType === 'exempt_0') computed.exempt += net;
    else if (taxType === 'reduced_8') { computed.taxable8 += net; computed.iva8 += tax; }
    else { computed.taxable16 += net; computed.iva16 += tax; }
  }
  const expectedSubtotal = roundOfficial(computed.gross, 2);
  const expectedDiscount = roundOfficial(computed.discount, 2);
  const expectedExempt = roundOfficial(computed.exempt, 2);
  const expectedTaxable16 = roundOfficial(computed.taxable16, 2);
  const expectedTaxable8 = roundOfficial(computed.taxable8, 2);
  const expectedIva16 = roundOfficial(computed.iva16, 2);
  const expectedIva8 = roundOfficial(computed.iva8, 2);
  const beforeIgtf = roundOfficial(expectedExempt + expectedTaxable16 + expectedTaxable8 + expectedIva16 + expectedIva8, 2);
  const expectedIgtf = roundOfficial(beforeIgtf * (db.settings.igtfPercent / 100), 2);
  const totalsMatch =
    roundOfficial(saleInput.subtotalUsd, 2) === expectedSubtotal &&
    roundOfficial(saleInput.discountUsd, 2) === expectedDiscount &&
    roundOfficial(saleInput.exemptBaseUsd, 2) === expectedExempt &&
    roundOfficial(saleInput.taxableBase16Usd, 2) === expectedTaxable16 &&
    roundOfficial(saleInput.taxableBase8Usd, 2) === expectedTaxable8 &&
    roundOfficial(saleInput.iva16Usd, 2) === expectedIva16 &&
    roundOfficial(saleInput.iva8Usd, 2) === expectedIva8 &&
    (roundOfficial(saleInput.igtf3Usd, 2) === 0 || roundOfficial(saleInput.igtf3Usd, 2) === expectedIgtf) &&
    roundOfficial(saleInput.totalUsd, 2) === roundOfficial(beforeIgtf + saleInput.igtf3Usd, 2) &&
    roundOfficial(saleInput.totalVes, 2) === roundOfficial(saleInput.totalUsd * saleInput.exchangeRateUsed, 2);
  if (!totalsMatch || (saleInput.igtf3Usd > 0 &&
      (!isQuote && (!isFiscal || saleInput.paymentMethod !== 'EFECTIVO_USD')))) {
    throw Object.assign(new Error('Los totales, impuestos, IGTF o conversión a bolívares no coinciden con el cálculo del servidor.'), { statusCode: 409 });
  }
  if (!isQuote && saleInput.status === 'COMPLETADA' && payment.creditoUsd > 0) {
    const client = db.clients.find((candidate) => candidate.id === saleInput.clientId);
    if (!client) throw Object.assign(new Error('Debe seleccionar un cliente válido para registrar una venta a crédito.'), { statusCode: 400 });
    if (!Number.isFinite(client.balanceUsd) || !Number.isFinite(client.creditLimitUsd) ||
        client.balanceUsd < 0 || client.creditLimitUsd < 0 ||
        roundOfficial(client.balanceUsd + payment.creditoUsd, 2) > client.creditLimitUsd) {
      throw Object.assign(new Error('La venta supera el límite de crédito disponible del cliente.'), { statusCode: 409 });
    }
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
    date: saleInput.offlineCreated ? saleInput.date : nowIso,
    registerId: register.id,
    sessionId: saleInput.offlineCreated ? saleInput.sessionId : activeSession?.id,
    registerName: register.code,
    cashierId: actor.id,
    cashierName: actor.name,
    clientId: client.id,
    clientRif: client.rifOrCedula,
    clientName: client.name,
    amountReceivedUsd: roundOfficial(saleInput.amountReceivedUsd, 2),
    changeUsd: roundOfficial(saleInput.changeUsd, 2),
    amountReceivedBs: roundOfficial(saleInput.amountReceivedBs ?? 0, 2),
    changeBs: roundOfficial(saleInput.changeBs ?? 0, 2),
    id: saleInput.id || `sale-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    invoiceNumber,
    controlNumber,
    paymentBreakdown: payment,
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

    // Attribute the sale to the session in which it was created. Never charge an
    // offline sale to whichever session happens to be open when it synchronizes.
    const targetSession = savedSale.sessionId
      ? db.sessions.find((item) => item.id === savedSale.sessionId && item.registerId === savedSale.registerId)
      : undefined;
    if (targetSession) {
      targetSession.salesCount = (targetSession.salesCount || 0) + 1;
      targetSession.totalSalesUsd = roundOfficial((targetSession.totalSalesUsd || 0) + savedSale.totalUsd, 2);
      if (isFiscal) {
        targetSession.totalFiscalUsd = roundOfficial((targetSession.totalFiscalUsd || 0) + savedSale.totalUsd, 2);
      } else {
        targetSession.totalNoFiscalUsd = roundOfficial((targetSession.totalNoFiscalUsd || 0) + savedSale.totalUsd, 2);
      }
      if (!targetSession.byMethod) targetSession.byMethod = {
        efectivoUsd: 0, efectivoBs: 0, puntoDebitoBs: 0, biopagoBs: 0,
        transferenciaBs: 0, pagoMovilBs: 0, zelleUsd: 0, casheaUsd: 0, creditoUsd: 0,
      };
      targetSession.byMethod.efectivoUsd = roundOfficial((targetSession.byMethod.efectivoUsd || 0) + savedSale.paymentBreakdown.efectivoUsd, 2);
      targetSession.byMethod.efectivoBs = roundOfficial((targetSession.byMethod.efectivoBs || 0) + savedSale.paymentBreakdown.efectivoBs, 2);
      targetSession.byMethod.puntoDebitoBs = roundOfficial((targetSession.byMethod.puntoDebitoBs || 0) + savedSale.paymentBreakdown.puntoDebitoBs, 2);
      targetSession.byMethod.biopagoBs = roundOfficial((targetSession.byMethod.biopagoBs || 0) + savedSale.paymentBreakdown.biopagoBs, 2);
      targetSession.byMethod.transferenciaBs = roundOfficial((targetSession.byMethod.transferenciaBs || 0) + savedSale.paymentBreakdown.transferenciaBs, 2);
      targetSession.byMethod.pagoMovilBs = roundOfficial((targetSession.byMethod.pagoMovilBs || 0) + savedSale.paymentBreakdown.pagoMovilBs, 2);
      targetSession.byMethod.zelleUsd = roundOfficial((targetSession.byMethod.zelleUsd || 0) + savedSale.paymentBreakdown.zelleUsd, 2);
      targetSession.byMethod.casheaUsd = roundOfficial((targetSession.byMethod.casheaUsd || 0) + savedSale.paymentBreakdown.casheaUsd, 2);
      targetSession.byMethod.creditoUsd = roundOfficial((targetSession.byMethod.creditoUsd || 0) + savedSale.paymentBreakdown.creditoUsd, 2);
      // Reconcile offline cash against its original session. If that session was
      // already closed, preserve the physical count and update only its variance.
      if (targetSession.status === 'CERRADA') {
        const usd = reconcileClosedSessionAfterOfflineCash(
          targetSession.expectedUsd || 0, targetSession.countedUsd, savedSale.paymentBreakdown.efectivoUsd,
        );
        const bs = reconcileClosedSessionAfterOfflineCash(
          targetSession.expectedBs || 0, targetSession.countedBs, savedSale.paymentBreakdown.efectivoBs,
        );
        targetSession.expectedUsd = usd.expected;
        targetSession.expectedBs = bs.expected;
        if (usd.difference !== undefined) targetSession.differenceUsd = usd.difference;
        if (bs.difference !== undefined) targetSession.differenceBs = bs.difference;
      } else {
        targetSession.expectedUsd = applyCashMovement(targetSession.expectedUsd || 0, savedSale.paymentBreakdown.efectivoUsd, 'IN');
        targetSession.expectedBs = applyCashMovement(targetSession.expectedBs || 0, savedSale.paymentBreakdown.efectivoBs, 'IN');
      }
    }
  }

  db.sales.unshift(savedSale);
  return savedSale;
}

let stopServerHandler: (() => Promise<void>) | null = null;

export async function stopServer(): Promise<void> {
  await stopServerHandler?.();
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '4mb' }));

  // Minimal health probe used by desktop clients before opening the shared LAN session.
  app.get('/api/system/lan-health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, service: 'zentaly', transport: 'lan', storage: 'sqlite-local' });
  });

  // Public user list (without PIN) for login selector
  app.get('/api/auth/users', (_req, res) => {
    const publicUsers = db.users
      .filter((u) => u.active)
      .map(({ pin: _pin, ...rest }) => rest);
    const remoteAddress = String(req.socket.remoteAddress || req.ip || '').toLowerCase();
    const setupAllowed = remoteAddress === '127.0.0.1' ||
      remoteAddress === '::1' ||
      remoteAddress === '::ffff:127.0.0.1';
    res.json({
      users: publicUsers,
      companyName: db.settings.companyName,
      setupRequired: db.users.length === 0,
      setupAllowed,
    });
  });

  // The first administrator can only be created from the server computer itself.
  // This prevents a LAN client from claiming a fresh installation before its owner.
  app.post('/api/auth/setup', (req, res) => {
    const remoteAddress = String(req.socket.remoteAddress || req.ip || '').toLowerCase();
    const isLoopback = remoteAddress === '127.0.0.1' ||
      remoteAddress === '::1' ||
      remoteAddress === '::ffff:127.0.0.1';
    if (!isLoopback) {
      res.status(403).json({ error: 'La creación del administrador inicial solo se permite desde el equipo servidor.' });
      return;
    }
    if (db.users.length > 0) {
      res.status(409).json({ error: 'El administrador inicial ya fue creado.' });
      return;
    }
    const name = String(req.body?.name || '').trim();
    const username = String(req.body?.username || '').trim().toLowerCase();
    const pin = String(req.body?.pin || '').trim();
    if (name.length < 2 || name.length > 100) {
      res.status(400).json({ error: 'Ingrese el nombre completo del administrador.' });
      return;
    }
    if (!/^[a-z0-9._-]{3,40}$/.test(username)) {
      res.status(400).json({ error: 'El usuario debe tener entre 3 y 40 caracteres: letras, números, punto, guion o guion bajo.' });
      return;
    }
    if (pin.length < 6 || pin.length > 64) {
      res.status(400).json({ error: 'El PIN inicial debe tener entre 6 y 64 caracteres.' });
      return;
    }
    const salt = randomBytes(16).toString('hex');
    const securePin = 'scrypt
    const { username, pin } = req.body as { username?: string; pin?: string };
    const cleanUsername = String(username || '').trim().toLowerCase();
    const cleanPin = String(pin || '').trim();
    if (!cleanUsername || !cleanPin || cleanPin.length > 128) { res.status(400).json({ error: 'Ingrese usuario y PIN válidos.' }); return; }
    const key = String(req.ip || req.socket.remoteAddress || 'unknown');
    const now = Date.now();
    let attempt = loginAttempts.get(key);
    if (!attempt || now - attempt.windowStartedAt >= LOGIN_WINDOW_MS) {
      attempt = { count: 0, windowStartedAt: now };
      loginAttempts.set(key, attempt);
    }
    if (attempt.blockedUntil && attempt.blockedUntil > now) {
      res.setHeader('Retry-After', String(Math.ceil((attempt.blockedUntil - now) / 1000)));
      res.status(429).json({ error: 'Demasiados intentos. Espere 15 minutos antes de volver a intentar.' });
      return;
    }
    const found = db.users.find((u) => u.active && u.username.toLowerCase() === cleanUsername);
    if (!found || !verifyAndUpgradePin(found, cleanPin)) {
      attempt.count += 1;
      if (attempt.count >= LOGIN_MAX_ATTEMPTS) attempt.blockedUntil = now + LOGIN_WINDOW_MS;
      res.status(attempt.count >= LOGIN_MAX_ATTEMPTS ? 429 : 401).json({ error: attempt.count >= LOGIN_MAX_ATTEMPTS ? 'Demasiados intentos. Espere 15 minutos antes de volver a intentar.' : 'Usuario o PIN incorrecto.' });
      return;
    }
    loginAttempts.delete(key);
    const token = randomBytes(32).toString('base64url');
    activeSessions.set(token, { userId: found.id, expiresAt: now + SESSION_TTL_MS });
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
        products: db.products.filter((p) => p.active).map((product) => ({
          ...product,
          supplierAssociations: undefined,
          supplierSearchCodes: (product.supplierAssociations || [])
            .filter((association) => association.active)
            .flatMap((association) => [
              association.supplierProductCode,
              association.supplierBarcode,
              association.catalogReference,
            ].filter((value): value is string => Boolean(value && value.trim()))),
        })),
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
      const saved = withRollbackSnapshot(
        db,
        (snapshot) => { db = snapshot; },
        () => {
          const sale = applySaleToDb(payload, user);
          saveDatabase(db);
          return sale;
        },
      );
      res.json({ sale: saved });
    } catch (err) {
      const error = err as Error & { statusCode?: number };
      res.status(error.statusCode || 400).json({ error: error.message || 'No se pudo registrar la venta.' });
    }
  });

  // Sync offline sales batch
  app.post('/api/sales/sync-offline', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const sales = req.body && typeof req.body === 'object'
      ? (req.body as { sales?: (Omit<SaleRecord, 'id'> & { id: string })[] }).sales
      : undefined;
    if (!Array.isArray(sales) || sales.length === 0 || sales.length > 100) {
      res.status(400).json({ error: 'La cola offline debe contener entre 1 y 100 ventas.' });
      return;
    }
    const snapshot = structuredClone(db);
    const synced: SaleRecord[] = [];
    try {
      for (const sale of sales) {
        if (!sale || typeof sale.id !== 'string' || !sale.id.startsWith('off-')) throw Object.assign(new Error('Identificador de venta offline inválido.'), { statusCode: 400 });
        const existing = db.sales.find((item) => item.id === sale.id);
        if (existing) {
          // Idempotent retries may only reveal a document to its original cashier.
          if (user.role === 'cashier' &&
              (existing.cashierId !== user.id || existing.registerId !== user.assignedRegisterId)) {
            throw Object.assign(new Error('No tiene permiso para consultar esta venta sincronizada.'), { statusCode: 403 });
          }
          synced.push(existing);
          continue;
        }
        synced.push(applySaleToDb({ ...sale, offlineCreated: true }, user));
      }
      saveDatabase(db);
      res.json({ synced });
    } catch (err) {
      db = snapshot;
      const error = err as Error & { statusCode?: number };
      res.status(error.statusCode || 400).json({ error: error.message || 'No se pudo sincronizar la cola offline.' });
    }
  });

  // Void sale / Nota de Crédito
  app.post('/api/sales/:id/void', requireAdmin, (req, res) => {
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
    if (sale.isFiscal && sale.zReportNumber) {
      res.status(409).json({ error: 'La factura fiscal ya fue incluida en un reporte Z. No puede anularse desde este módulo; debe tramitarse la nota de crédito fiscal por el procedimiento correspondiente.' });
      return;
    }
    const isQuote = sale.documentKind === 'COTIZACION';
    // Validate cumulative restoration per product before changing sale, stock, client, or Kardex.
    if (!isQuote && sale.status === 'COMPLETADA') {
      const restoreQuantities = new Map<string, number[]>();
      for (const item of sale.items) {
        const quantities = restoreQuantities.get(item.productId) || [];
        quantities.push(item.baseQuantity);
        restoreQuantities.set(item.productId, quantities);
      }
      for (const [productId, quantities] of restoreQuantities) {
        const product = db.products.find((candidate) => candidate.id === productId);
        const balance = product && (sale.isFiscal ? product.stockFiscal : product.stockNoFiscal);
        if (!product || getRestoredInventoryBalance(balance as number, quantities) === undefined) {
          throw Object.assign(new Error('No se puede anular: la restitución acumulada dejaría las existencias fuera del rango permitido. Revise el inventario antes de continuar.'), { statusCode: 409 });
        }
      }
    }
    // Only completed sales deducted stock. Suspended documents and quotations must never restore it.
    const productsToRestore = isQuote || sale.status !== 'COMPLETADA' ? [] : sale.items.map((item) => {
      const product = db.products.find((candidate) => candidate.id === item.productId);
      if (!product || !Number.isFinite(item.baseQuantity) || item.baseQuantity <= 0) {
        throw Object.assign(new Error('No se puede anular: falta un producto o una cantidad válida para restituir el inventario.'), { statusCode: 409 });
      }
      const balance = sale.isFiscal ? product.stockFiscal : product.stockNoFiscal;
      if (!Number.isFinite(balance) || !Number.isFinite(balance + item.baseQuantity)) {
        throw Object.assign(new Error('No se puede restituir el inventario por un saldo inválido.'), { statusCode: 409 });
      }
      return { item, product };
    });
    const client = sale.status === 'COMPLETADA' && sale.paymentBreakdown.creditoUsd > 0
      ? db.clients.find((candidate) => candidate.id === sale.clientId)
      : undefined;
    if (sale.status === 'COMPLETADA' && sale.paymentBreakdown.creditoUsd > 0 && !client) {
      res.status(409).json({ error: 'No se puede anular: no se encontró el cliente asociado al saldo a crédito.' });
      return;
    }
    if (sale.status === 'COMPLETADA' && sale.paymentBreakdown.creditoUsd > 0 &&
        (!Number.isFinite(client?.balanceUsd) || client!.balanceUsd + 0.01 < sale.paymentBreakdown.creditoUsd)) {
      res.status(409).json({ error: 'No se puede anular automáticamente: el cliente ya abonó parte del crédito de esta venta o su saldo actual no permite revertirlo sin generar un saldo incorrecto. Requiere conciliación manual del crédito.' });
      return;
    }
    const savedSale = withRollbackSnapshot(
      db,
      (snapshot) => { db = snapshot; },
      () => {
        const nowIso = new Date().toISOString();
        const amountAlreadyPaidUsd = roundOfficial(sale.totalUsd - (sale.paymentBreakdown.creditoUsd || 0), 2);
        sale.refundStatus = sale.status === 'COMPLETADA' && amountAlreadyPaidUsd > 0.02 ? 'PENDIENTE' : 'NO_APLICA';
        sale.status = 'ANULADA';
        sale.voidedAt = nowIso;
        sale.voidedBy = user.id;
        sale.voidedByName = user.name;
        for (const { item, product } of productsToRestore) {
          const prevBal = sale.isFiscal ? product.stockFiscal : product.stockNoFiscal;
          const newBal = Number((prevBal + item.baseQuantity).toFixed(4));
          if (sale.isFiscal) product.stockFiscal = newBal;
          else product.stockNoFiscal = newBal;
          product.updatedAt = nowIso;
          db.kardex.unshift({
            id: `kdx-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            date: nowIso,
            productId: product.id,
            productSku: product.sku,
            productName: product.name,
            inventoryBucket: sale.isFiscal ? 'fiscal' : 'no_fiscal',
            type: 'DEVOLUCION',
            referenceDoc: `NC-${sale.invoiceNumber}`,
            qtyIn: item.baseQuantity,
            qtyOut: 0,
            previousBalance: prevBal,
            newBalance: newBal,
            unitCostUsd: product.costUsd,
            userId: user.id,
            userName: user.name,
            registerId: sale.registerId,
            notes: 'Anulación / Nota de Crédito',
          });
        }
        if (client) {
          client.balanceUsd = roundOfficial(client.balanceUsd - sale.paymentBreakdown.creditoUsd, 2);
          client.balanceVes = roundOfficial(client.balanceUsd * db.rates.bcvUsd, 2);
        }
        saveDatabase(db);
        return sale;
      },
    );
    res.json({ sale: savedSale });
  });

  // Register a refund only after the administrator confirms the money was actually returned.
  app.post('/api/sales/:id/refund', requireAdmin, (req, res) => {
    const user = getRequestUser(req)!;
    const sale = db.sales.find((item) => item.id === req.params.id);
    if (!sale) { res.status(404).json({ error: 'Venta no encontrada.' }); return; }
    if (sale.status !== 'ANULADA') { res.status(409).json({ error: 'Primero debe realizar la anulación administrativa de la venta.' }); return; }
    if (sale.refundStatus !== 'PENDIENTE') {
      res.status(409).json({ error: 'La venta no tiene un reembolso pendiente o ya fue reembolsada.' });
      return;
    }
    const original = sale.paymentBreakdown;
    const raw = req.body?.refundBreakdown as Partial<PaymentBreakdown> | undefined;
    if (!raw || typeof raw !== 'object') { res.status(400).json({ error: 'Indique el desglose real del reembolso.' }); return; }
    const refund: PaymentBreakdown = {
      efectivoUsd: raw.efectivoUsd ?? 0,
      efectivoBs: raw.efectivoBs ?? 0,
      puntoDebitoBs: raw.puntoDebitoBs ?? 0,
      biopagoBs: raw.biopagoBs ?? 0,
      transferenciaBs: raw.transferenciaBs ?? 0,
      pagoMovilBs: raw.pagoMovilBs ?? 0,
      zelleUsd: raw.zelleUsd ?? 0,
      casheaUsd: raw.casheaUsd ?? 0,
      creditoUsd: 0,
    };
    if (Object.values(refund).some((amount) => typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0)) {
      res.status(400).json({ error: 'Los importes del reembolso deben ser números válidos y no negativos.' }); return;
    }
    if (!refundDoesNotExceedOriginal(refund, original)) {
      res.status(409).json({ error: 'No puede reembolsar por un medio más de lo originalmente cobrado.' });
      return;
    }
    if (!refundMatchesPaidAmount(refund, sale.totalUsd, original.creditoUsd || 0, sale.exchangeRateUsed)) {
      res.status(409).json({ error: 'El desglose del reembolso debe cubrir exactamente el importe efectivamente pagado. El crédito del cliente ya se revierte por separado.' });
      return;
    }
    const register = db.registers.find((item) => item.id === sale.registerId);
    const activeSession = register?.currentSessionId
      ? db.sessions.find((item) => item.id === register.currentSessionId && item.registerId === sale.registerId && item.status === 'ABIERTA')
      : undefined;
    if (activeSession && (
      refund.efectivoUsd > activeSession.expectedUsd + 0.001 ||
      refund.efectivoBs > activeSession.expectedBs + 0.001
    )) {
      res.status(409).json({ error: 'El efectivo disponible en la caja abierta no alcanza para entregar este reembolso. Registre la devolución desde una caja con fondos suficientes.' });
      return;
    }
    const result = withRollbackSnapshot(
      db,
      (snapshot) => { db = snapshot; },
      () => {
        const now = new Date().toISOString();
        const movements: CashMovement[] = [];
        const addCashRefund = (currency: 'USD' | 'VES', amount: number) => {
          if (amount <= 0) return;
          movements.push({
            id: 'cm-refund-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
            registerId: sale.registerId,
            registerCode: register?.code || sale.registerName,
            sessionId: activeSession?.id,
            saleId: sale.id,
            date: now,
            type: 'DEVOLUCION_CLIENTE',
            currency,
            amount: roundOfficial(amount, 2),
            reason: 'Reembolso de venta anulada ' + sale.invoiceNumber,
            userId: user.id,
            userName: user.name,
          });
        };
        addCashRefund('USD', refund.efectivoUsd);
        addCashRefund('VES', refund.efectivoBs);
        if (!db.cashMovements) db.cashMovements = [];
        db.cashMovements.unshift(...movements);
        if (activeSession) {
          activeSession.expectedUsd = applyCashMovement(activeSession.expectedUsd, refund.efectivoUsd, 'OUT');
          activeSession.expectedBs = applyCashMovement(activeSession.expectedBs, refund.efectivoBs, 'OUT');
        }
        sale.refundBreakdown = refund;
        sale.refundStatus = 'COMPLETADO';
        sale.refundedAt = now;
        sale.refundedBy = user.id;
        sale.refundedByName = user.name;
        saveDatabase(db);
        return { sale, movements };
      },
    );
    res.json(result);
  });

  // Clients (Cashier & Admin can register/update clients for billing)
  app.post('/api/clients', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const clientData = req.body as Omit<ClientPayload, 'id'> & { id?: string };
    if (!clientData || typeof clientData.name !== 'string' || !clientData.name.trim()) {
      res.status(400).json({ error: 'El nombre del cliente es obligatorio.' });
      return;
    }
    const nowIso = new Date().toISOString();
    const allowedTiers: AppBootstrapData['clients'][number]['tier'][] = ['Detal', 'Contratista', 'Mayorista', 'VIP'];
    if (clientData.tier !== undefined && !allowedTiers.includes(clientData.tier)) {
      res.status(400).json({ error: 'Categoría de cliente inválida.' });
      return;
    }
    if (clientData.discountPercent !== undefined &&
        (typeof clientData.discountPercent !== 'number' || !Number.isFinite(clientData.discountPercent) ||
         clientData.discountPercent < 0 || clientData.discountPercent > 100)) {
      res.status(400).json({ error: 'El descuento del cliente debe estar entre 0 y 100%.' });
      return;
    }
    if (user.role === 'admin') {
      for (const [field, value] of [
        ['creditLimitUsd', clientData.creditLimitUsd],
        ['balanceUsd', clientData.balanceUsd],
        ['balanceVes', clientData.balanceVes],
      ] as const) {
        if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) ||
            (field === 'creditLimitUsd' && value < 0))) {
          res.status(400).json({ error: 'El límite y los saldos del cliente deben ser importes válidos.' });
          return;
        }
      }
    }
    if (clientData.id) {
      const idx = db.clients.findIndex((c) => c.id === clientData.id);
      if (idx < 0) { res.status(404).json({ error: 'Cliente no encontrado.' }); return; }
      const current = db.clients[idx];
      const safeChanges = {
        rifOrCedula: clientData.rifOrCedula ?? current.rifOrCedula,
        name: clientData.name.trim(),
        tier: clientData.tier ?? current.tier,
        discountPercent: clientData.discountPercent ?? current.discountPercent,
        phone: clientData.phone ?? current.phone,
        address: clientData.address ?? current.address,
        email: clientData.email ?? current.email,
      };
      if (user.role === 'admin') {
        db.clients[idx] = { ...current, ...safeChanges,
          creditLimitUsd: clientData.creditLimitUsd ?? current.creditLimitUsd,
          balanceUsd: clientData.balanceUsd ?? current.balanceUsd,
          balanceVes: clientData.balanceVes ?? current.balanceVes,
        };
      } else {
        db.clients[idx] = { ...current, ...safeChanges };
      }
      saveDatabase(db);
      res.json({ client: db.clients[idx] });
      return;
    }
    const creditLimitUsd = user.role === 'admin' ? (clientData.creditLimitUsd ?? 0) : 0;
    const newClient = {
      id: `cli-${Date.now()}`,
      rifOrCedula: clientData.rifOrCedula || 'V-00.000.000',
      name: clientData.name.trim(),
      tier: clientData.tier || 'Detal',
      discountPercent: clientData.discountPercent ?? 0,
      phone: clientData.phone || '',
      address: clientData.address || '',
      email: clientData.email || '',
      creditLimitUsd,
      balanceUsd: 0,
      balanceVes: 0,
      createdAt: nowIso,
    };
    db.clients.push(newClient);
    saveDatabase(db);
    res.json({ client: newClient });
  });

  app.post('/api/clients/:id/abono', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    let cashierRegister: AppBootstrapData['registers'][number] | undefined;
    let cashierSession: AppBootstrapData['sessions'][number] | undefined;
    if (user.role === 'cashier') {
      cashierRegister = db.registers.find((item) => item.id === user.assignedRegisterId);
      cashierSession = cashierRegister?.currentSessionId
        ? db.sessions.find((item) => item.id === cashierRegister!.currentSessionId &&
          item.registerId === cashierRegister!.id && item.status === 'ABIERTA' &&
          item.cashierId === user.id)
        : undefined;
      if (!cashierRegister || cashierRegister.status !== 'ABIERTA' ||
          cashierRegister.currentCashierId !== user.id || !cashierSession) {
        res.status(403).json({ error: 'Debe tener abierta su caja asignada para registrar abonos.' });
        return;
      }
    }
    const cli = db.clients.find((c) => c.id === req.params.id);
    if (!cli) {
      res.status(404).json({ error: 'Cliente no encontrado.' });
      return;
    }
    const amountUsd = req.body?.amountUsd;
    if (typeof amountUsd !== 'number' || !Number.isFinite(amountUsd) ||
        amountUsd <= 0 || amountUsd > cli.balanceUsd) {
      res.status(400).json({ error: 'El abono debe ser positivo y no puede superar el saldo pendiente.' });
      return;
    }
    const nextBalance = roundOfficial(cli.balanceUsd - amountUsd, 2);
    if (nextBalance < 0) {
      res.status(400).json({ error: 'El abono supera el saldo pendiente.' });
      return;
    }
    const result = withRollbackSnapshot(
      db,
      (snapshot) => { db = snapshot; },
      () => {
        const nowIso = new Date().toISOString();
        // A cashier's customer payment is cash received: reflect it in the same open session
        // and its cash-movement audit trail, not only in the customer's outstanding balance.
        if (cashierRegister && cashierSession) {
          cashierSession.expectedUsd = applyCashMovement(cashierSession.expectedUsd, amountUsd, 'IN');
          if (!db.cashMovements) db.cashMovements = [];
          db.cashMovements.unshift({
            id: `cm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            registerId: cashierRegister.id,
            registerCode: cashierRegister.code,
            sessionId: cashierSession.id,
            date: nowIso,
            type: 'INGRESO_EFECTIVO',
            currency: 'USD',
            amount: amountUsd,
            reason: `Abono de cliente: ${cli.name}`,
            userId: user.id,
            userName: user.name,
          });
        }
        if (!Array.isArray(cli.paymentHistory)) cli.paymentHistory = [];
        cli.paymentHistory.unshift({
          id: `client-payment-${Date.now()}-${randomBytes(5).toString('hex')}`,
          date: nowIso,
          amountUsd: roundOfficial(amountUsd, 2),
          userId: user.id,
          userName: user.name,
          role: user.role === 'cashier' ? 'cashier' : 'admin',
          origin: cashierRegister && cashierSession ? 'CAJA_EFECTIVO' : 'REGISTRO_ADMINISTRATIVO',
          ...(cashierRegister && cashierSession ? { registerId: cashierRegister.id, sessionId: cashierSession.id } : {}),
        });
        cli.balanceUsd = nextBalance;
        cli.balanceVes = roundOfficial(nextBalance * db.rates.bcvUsd, 2);
        saveDatabase(db);
        return { client: cli };
      },
    );
    res.json(result);
  });

  // Cash Register Open & Close (Authorized Cashier for own register or Admin for any)
  app.post('/api/registers/:id/open', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const reg = db.registers.find((r) => r.id === req.params.id);
    if (!reg) {
      res.status(404).json({ error: 'Caja no encontrada.' });
      return;
    }
    if (user.role === 'cashier' && (!user.assignedRegisterId || user.assignedRegisterId !== reg.id)) {
      res.status(403).json({ error: 'No tiene permisos para abrir una caja no asignada.' });
      return;
    }
    if (reg.status === 'ABIERTA' || reg.currentSessionId) {
      res.status(409).json({ error: 'La caja ya tiene una sesión abierta.' });
      return;
    }
    const { openingUsd, openingBs } = req.body as { openingUsd: number; openingBs: number };
    if (!Number.isFinite(Number(openingUsd)) || Number(openingUsd) < 0 || !Number.isFinite(Number(openingBs)) || Number(openingBs) < 0) {
      res.status(400).json({ error: 'Los montos de apertura deben ser números válidos y no negativos.' });
      return;
    }
    const result = withRollbackSnapshot(
      db,
      (snapshot) => { db = snapshot; },
      () => {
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
        biopagoBs: 0,
        transferenciaBs: 0,
        pagoMovilBs: 0,
        zelleUsd: 0,
        casheaUsd: 0,
        creditoUsd: 0,
      },
      status: 'ABIERTA' as const,
    };
        db.sessions.unshift(session);
        saveDatabase(db);
        return { register: reg, session };
      },
    );
    res.json(result);
  });

  app.post('/api/registers/:id/close', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const reg = db.registers.find((r) => r.id === req.params.id);
    if (!reg) {
      res.status(404).json({ error: 'Caja no encontrada.' });
      return;
    }
    if (user.role === 'cashier' && (!user.assignedRegisterId || user.assignedRegisterId !== reg.id)) {
      res.status(403).json({ error: 'No tiene permisos para cerrar una caja no asignada.' });
      return;
    }
    const { countedUsd, countedBs, notes } = req.body as { countedUsd: number; countedBs: number; notes?: string };
    const session = db.sessions.find((s) => s.id === reg.currentSessionId && s.status === 'ABIERTA');
    if (!session) { res.status(409).json({ error: 'La caja no tiene una sesión abierta para cerrar.' }); return; }
    if (user.role === 'cashier' && session.cashierId !== user.id) {
      res.status(403).json({ error: 'Solo puede cerrar la sesión que usted abrió.' });
      return;
    }
    if (!Number.isFinite(Number(countedUsd)) || Number(countedUsd) < 0 || !Number.isFinite(Number(countedBs)) || Number(countedBs) < 0) {
      res.status(400).json({ error: 'Los montos de cierre deben ser números válidos y no negativos.' });
      return;
    }
    const result = withRollbackSnapshot(
      db,
      (snapshot) => { db = snapshot; },
      () => {
        const nowIso = new Date().toISOString();
        session.closedAt = nowIso;
        session.countedUsd = Number(countedUsd || 0);
        session.countedBs = Number(countedBs || 0);
        session.differenceUsd = roundOfficial(session.countedUsd - session.expectedUsd, 2);
        session.differenceBs = roundOfficial(session.countedBs - session.expectedBs, 2);
        session.status = 'CERRADA';
        session.notes = notes;
        reg.status = 'CERRADA';
        reg.currentSessionId = undefined;
        reg.currentCashierId = undefined;
        reg.currentCashierName = undefined;
        saveDatabase(db);
        return { register: reg, session };
      },
    );
    res.json(result);
  });

  // Cash Drawer Movement (Ingreso / Retiro Boveda / Gasto Caja Chica)
  app.post('/api/registers/:id/movement', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const reg = db.registers.find((r) => r.id === req.params.id);
    if (!reg) {
      res.status(404).json({ error: 'Caja no encontrada.' });
      return;
    }
    if (user.role === 'cashier' && (!user.assignedRegisterId || user.assignedRegisterId !== reg.id)) {
      res.status(403).json({ error: 'No tiene permisos para operar otra caja.' });
      return;
    }
    const { type, currency, amount, reason } = req.body as {
      type: 'INGRESO_EFECTIVO' | 'RETIRO_BOVEDA' | 'GASTO_CAJA_CHICA';
      currency: 'USD' | 'VES';
      amount: number;
      reason: string;
    };
    if (!['INGRESO_EFECTIVO', 'RETIRO_BOVEDA', 'GASTO_CAJA_CHICA'].includes(type) ||
        !['USD', 'VES'].includes(currency) || !Number.isFinite(amount) || amount <= 0 || amount > 100000000 ||
        (reason !== undefined && typeof reason !== 'string')) {
      res.status(400).json({ error: 'Tipo, moneda, monto o motivo del movimiento inválido.' });
      return;
    }
    if (user.role === 'cashier') {
      const session = reg.currentSessionId
        ? db.sessions.find((item) => item.id === reg.currentSessionId && item.registerId === reg.id && item.status === 'ABIERTA' && item.cashierId === user.id)
        : undefined;
      if (reg.status !== 'ABIERTA' || reg.currentCashierId !== user.id || !session) {
        res.status(409).json({ error: 'Debe tener abierta su sesión de caja para registrar movimientos.' });
        return;
      }
    }
    const activeSession = reg.currentSessionId
      ? db.sessions.find((item) => item.id === reg.currentSessionId && item.registerId === reg.id && item.status === 'ABIERTA')
      : undefined;
    if (activeSession && type !== 'INGRESO_EFECTIVO' &&
        amount > (currency === 'USD' ? activeSession.expectedUsd : activeSession.expectedBs)) {
      res.status(409).json({ error: 'El retiro o gasto supera el efectivo disponible en la sesión de caja.' });
      return;
    }
    const result = withRollbackSnapshot(
      db,
      (snapshot) => { db = snapshot; },
      () => {
        const amt = Number(amount);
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
        if (currency === 'USD') {
          session.expectedUsd = applyCashMovement(session.expectedUsd, amt, type === 'INGRESO_EFECTIVO' ? 'IN' : 'OUT');
        } else {
          session.expectedBs = applyCashMovement(session.expectedBs, amt, type === 'INGRESO_EFECTIVO' ? 'IN' : 'OUT');
        }
      }
    }
        saveDatabase(db);
        return { movement };
      },
    );
    res.json(result);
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
    const rate = db.rates.activeRateSource === 'BCV_EUR'
      ? db.rates.bcvEur
      : db.rates.activeRateSource === 'REFERENCIAL'
      ? db.rates.referentialUsd
      : db.rates.bcvUsd;
    // Convert each issued invoice with the exchange rate actually recorded on that invoice.
    const completedFiscalSales = fiscalSales.filter((sale) => sale.status === 'COMPLETADA');
    const exemptSalesBs = completedFiscalSales.reduce((acc, sale) =>
      acc + sale.exemptBaseUsd * sale.exchangeRateUsed, 0);
    const base16SalesBs = completedFiscalSales.reduce((acc, sale) =>
      acc + sale.taxableBase16Usd * sale.exchangeRateUsed, 0);
    const iva16SalesBs = completedFiscalSales.reduce((acc, sale) =>
      acc + sale.iva16Usd * sale.exchangeRateUsed, 0);
    const base8SalesBs = completedFiscalSales.reduce((acc, sale) =>
      acc + sale.taxableBase8Usd * sale.exchangeRateUsed, 0);
    const iva8SalesBs = completedFiscalSales.reduce((acc, sale) =>
      acc + sale.iva8Usd * sale.exchangeRateUsed, 0);
    const igtfSalesBs = completedFiscalSales.reduce((acc, sale) =>
      acc + sale.igtf3Usd * sale.exchangeRateUsed, 0);
    const totalSalesBs = completedFiscalSales.reduce((acc, sale) => acc + sale.totalVes, 0);
    const totalUsd = completedFiscalSales.reduce((acc, sale) => acc + sale.totalUsd, 0);
    const creditNotesCount = fiscalSales.filter((sale) => sale.status === 'ANULADA').length;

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
      exemptSalesBs: roundOfficial(exemptSalesBs, 2),
      taxableBase16Bs: roundOfficial(base16SalesBs, 2),
      iva16Bs: roundOfficial(iva16SalesBs, 2),
      taxableBase8Bs: roundOfficial(base8SalesBs, 2),
      iva8Bs: roundOfficial(iva8SalesBs, 2),
      igtf3Bs: roundOfficial(igtfSalesBs, 2),
      totalSalesBs: roundOfficial(totalSalesBs, 2),
      totalSalesUsd: roundOfficial(totalUsd, 2),
      exchangeRateUsed: rate,
    };

    db.zReports.unshift(zReport);
    saveDatabase(db);
    res.json({ zReport });
  });

  // Products CRUD (Admin only)
  app.post('/api/products', requireAdmin, (req, res) => {
    const input = req.body as Partial<Product>;
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      res.status(400).json({ error: 'Datos de producto inválidos.' });
      return;
    }
    const requiredText = ['sku', 'barcode', 'name', 'category', 'baseUnit', 'rubroId'] as const;
    if (requiredText.some((key) => typeof input[key] !== 'string' || !input[key]!.trim())) {
      res.status(400).json({ error: 'Complete los datos obligatorios del producto.' });
      return;
    }
    if (!Array.isArray(input.unitOptions) || !input.unitOptions.every((unit) =>
      unit && typeof unit.code === 'string' && typeof unit.label === 'string' &&
      Number.isFinite(unit.factor) && unit.factor > 0 && Number.isFinite(unit.priceUsd) && unit.priceUsd >= 0
    )) {
      res.status(400).json({ error: 'Las presentaciones o unidades del producto son inválidas.' });
      return;
    }
    const numericFields = ['costUsd', 'priceUsd', 'stockFiscal', 'stockNoFiscal', 'minStock'] as const;
    if (numericFields.some((key) => !Number.isFinite(input[key]) || input[key]! < 0)) {
      res.status(400).json({ error: 'Los precios y existencias deben ser números válidos no negativos.' });
      return;
    }
    if ((input.stockFiscal ?? 0) > 1000000000 || (input.stockNoFiscal ?? 0) > 1000000000) {
      res.status(400).json({ error: 'Las existencias iniciales no pueden superar el límite máximo permitido.' });
      return;
    }
    if (!['general_16', 'reduced_8', 'exempt_0'].includes(String(input.taxType))) {
      res.status(400).json({ error: 'Tipo de impuesto inválido.' });
      return;
    }
    if (input.packFactor !== undefined && (!Number.isFinite(input.packFactor) || input.packFactor <= 0)) {
      res.status(400).json({ error: 'Factor de empaque inválido.' });
      return;
    }
    if (input.customAttributes !== undefined && (!input.customAttributes || typeof input.customAttributes !== 'object' || Array.isArray(input.customAttributes))) {
      res.status(400).json({ error: 'Atributos adicionales inválidos.' });
      return;
    }

    let supplierAssociations: Product['supplierAssociations'];
    if (input.supplierAssociations !== undefined) {
      try {
        supplierAssociations = normalizeProductSupplierAssociations(input.supplierAssociations);
      } catch (error) {
        res.status(400).json({ error: error instanceof Error ? error.message : 'Asociaciones de proveedores inválidas.' });
        return;
      }
    }

    const nowIso = new Date().toISOString();
    const existingIdx = typeof input.id === 'string' ? db.products.findIndex((item) => item.id === input.id) : -1;
    const effectiveSupplierAssociations = supplierAssociations ??
      (existingIdx >= 0 ? db.products[existingIdx].supplierAssociations || [] : []);
    const duplicateSupplierCode = findDuplicateSupplierProductCode(
      db.products,
      existingIdx >= 0 ? db.products[existingIdx].id : undefined,
      effectiveSupplierAssociations,
    );
    if (duplicateSupplierCode) {
      res.status(409).json({ error: 'El código ' + duplicateSupplierCode + ' ya está asociado a otro producto para este proveedor.' });
      return;
    }
    const duplicateSupplierBarcode = findDuplicateSupplierBarcode(
      db.products,
      existingIdx >= 0 ? db.products[existingIdx].id : undefined,
      effectiveSupplierAssociations,
    );
    if (duplicateSupplierBarcode) {
      res.status(409).json({ error: 'El código de barras ' + duplicateSupplierBarcode + ' ya está asociado a otro producto para este proveedor.' });
      return;
    }
    if (existingIdx >= 0) {
      const current = db.products[existingIdx];
      const duplicate = db.products.some((product, index) =>
        index !== existingIdx &&
        (product.sku === input.sku!.trim() || product.barcode === input.barcode!.trim())
      );
      if (duplicate) {
        res.status(409).json({ error: 'Ya existe otro producto con ese SKU o código de barras.' });
        return;
      }
      const updated: Product = {
        ...current,
        sku: input.sku!.trim(), barcode: input.barcode!.trim(), name: input.name!.trim(),
        category: input.category!.trim(), baseUnit: input.baseUnit!.trim(),
        packUnitLabel: input.packUnitLabel, packFactor: input.packFactor,
        unitOptions: input.unitOptions, costUsd: input.costUsd!, priceUsd: input.priceUsd!,
        taxType: input.taxType!, minStock: input.minStock!, rubroId: input.rubroId!.trim(),
        customAttributes: input.customAttributes || {},
        supplierAssociations: supplierAssociations ?? current.supplierAssociations ?? [], updatedAt: nowIso,
      };
      persistDatabaseMutation(() => {
        db.products[existingIdx] = updated;
        return updated;
      });
      res.json({ product: updated });
      return;
    }
    const created: Product = {
      id: typeof input.id === 'string' && input.id.trim() ? input.id : `prod-${Date.now()}`,
      sku: input.sku!.trim(), barcode: input.barcode!.trim(), name: input.name!.trim(),
      category: input.category!.trim(), baseUnit: input.baseUnit!.trim(),
      packUnitLabel: input.packUnitLabel, packFactor: input.packFactor,
      unitOptions: input.unitOptions, costUsd: input.costUsd!, priceUsd: input.priceUsd!,
      taxType: input.taxType!, stockFiscal: input.stockFiscal!, stockNoFiscal: input.stockNoFiscal!,
      minStock: input.minStock!, rubroId: input.rubroId!.trim(),
      customAttributes: input.customAttributes || {}, supplierAssociations: supplierAssociations ?? [], active: true, updatedAt: nowIso,
    };
    if (db.products.some((product) => product.id === created.id || product.sku === created.sku || product.barcode === created.barcode)) {
      res.status(409).json({ error: 'Ya existe un producto con ese identificador, SKU o código de barras.' });
      return;
    }
    persistDatabaseMutation(() => {
      db.products.unshift(created);
      return created;
    });
    res.json({ product: created });
  });

  app.delete('/api/products/:id', requireAdmin, (req, res) => {
    const prod = db.products.find((p) => p.id === req.params.id);
    if (!prod) {
      res.status(404).json({ error: 'Producto no encontrado.' });
      return;
    }
    persistDatabaseMutation(() => {
      prod.active = false;
      return true;
    });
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
    if (!areInventoryBalancesValid(prod.stockFiscal, prod.stockNoFiscal)) {
      res.status(409).json({ error: 'No se puede mover inventario: las existencias actuales contienen un saldo inválido. Corrija el inventario antes de continuar.' });
      return;
    }

    const allowedMovementTypes = ['AJUSTE_ENTRADA', 'AJUSTE_SALIDA', 'TRASLADO_A_FISCAL', 'TRASLADO_A_NO_FISCAL', 'AUTOCONSUMO', 'RETIRO'];
    if (!allowedMovementTypes.includes(movementType) || !['fiscal', 'no_fiscal'].includes(inventoryBucket)) {
      res.status(400).json({ error: 'Tipo de movimiento o inventario inválido.' });
      return;
    }
    const qty = Number(quantity);
    if (!Number.isFinite(qty) || qty <= 0 || qty > 100000000) {
      res.status(400).json({ error: 'La cantidad debe ser un número positivo y válido.' });
      return;
    }
    const sourceStock = movementType === 'TRASLADO_A_FISCAL'
      ? prod.stockNoFiscal
      : movementType === 'TRASLADO_A_NO_FISCAL'
        ? prod.stockFiscal
        : inventoryBucket === 'fiscal' ? prod.stockFiscal : prod.stockNoFiscal;
    if (movementType !== 'AJUSTE_ENTRADA' && sourceStock < qty) {
      res.status(409).json({ error: 'Inventario insuficiente para completar el movimiento.' });
      return;
    }
    const projectedFiscal = movementType === 'TRASLADO_A_FISCAL'
      ? prod.stockFiscal + qty
      : movementType === 'TRASLADO_A_NO_FISCAL'
        ? prod.stockFiscal - qty
        : inventoryBucket === 'fiscal'
          ? movementType === 'AJUSTE_ENTRADA' ? prod.stockFiscal + qty : prod.stockFiscal - qty
          : prod.stockFiscal;
    const projectedNoFiscal = movementType === 'TRASLADO_A_FISCAL'
      ? prod.stockNoFiscal - qty
      : movementType === 'TRASLADO_A_NO_FISCAL'
        ? prod.stockNoFiscal + qty
        : inventoryBucket === 'no_fiscal'
          ? movementType === 'AJUSTE_ENTRADA' ? prod.stockNoFiscal + qty : prod.stockNoFiscal - qty
          : prod.stockNoFiscal;
    if (![projectedFiscal, projectedNoFiscal].every((balance) =>
      Number.isFinite(balance) && balance >= 0 && balance <= 1000000000
    )) {
      res.status(409).json({ error: 'El movimiento excede el límite permitido o produciría un saldo de inventario inválido.' });
      return;
    }
    const result = withRollbackSnapshot(
      db,
      (snapshot) => { db = snapshot; },
      () => {
        const nowIso = new Date().toISOString();

        if (movementType === 'TRASLADO_A_FISCAL') {
      const prevNoFiscal = prod.stockNoFiscal;
      const prevFiscal = prod.stockFiscal;
      const actualMove = qty;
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
      const actualMove = qty;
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
          : Number((prev - qty).toFixed(4));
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
        return { product: prod, kardex: db.kardex.slice(0, 120) };
      },
    );
    res.json(result);
  });

  // Purchases (Libro de Compras + Stock & Kardex entry) - Admin only
  app.post('/api/purchases', requireAdmin, (req, res) => {
    const user = getRequestUser(req)!;
    const input = req.body as Partial<PurchaseRecord>;
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        typeof input.isFiscal !== 'boolean' || !Array.isArray(input.items) ||
        input.items.length === 0 || input.items.length > 500) {
      res.status(400).json({ error: 'Datos de compra inválidos o sin artículos.' });
      return;
    }
    const requiredText = ['invoiceNumber', 'controlNumber', 'supplierRif', 'supplierName'] as const;
    if (requiredText.some((key) => typeof input[key] !== 'string' || !input[key]!.trim())) {
      res.status(400).json({ error: 'Complete los datos del proveedor y del documento de compra.' });
      return;
    }
    const numericFields = ['exchangeRateUsed', 'exemptUsd', 'taxableBase16Usd', 'iva16Usd', 'ivaWithheldUsd', 'totalUsd', 'totalVes'] as const;
    if (numericFields.some((key) => !Number.isFinite(input[key]) || input[key]! < 0) ||
        !Number.isFinite(input.exchangeRateUsed) || input.exchangeRateUsed! <= 0) {
      res.status(400).json({ error: 'Los montos de la compra y la tasa deben ser válidos.' });
      return;
    }
    if (input.date !== undefined && (typeof input.date !== 'string' || !Number.isFinite(Date.parse(input.date)))) {
      res.status(400).json({ error: 'Fecha de compra inválida.' });
      return;
    }
    if (findDuplicatePurchaseDocument(db.purchases, {
      supplierRif: input.supplierRif!,
      invoiceNumber: input.invoiceNumber!,
      controlNumber: input.controlNumber!,
      isFiscal: input.isFiscal,
    })) {
      res.status(409).json({ error: 'Esta factura de compra ya fue registrada para el mismo proveedor. Verifique el número de factura y el número de control.' });
      return;
    }

    // Validate every line and resolve all products before changing stock: no partial purchases.
    const resolvedItems: { item: PurchaseRecord['items'][number]; product: Product }[] = [];
    for (const rawItem of input.items) {
      if (!rawItem || typeof rawItem.productId !== 'string' || !rawItem.productId ||
          !Number.isFinite(rawItem.quantity) || rawItem.quantity <= 0 ||
          !Number.isFinite(rawItem.unitCostUsd) || rawItem.unitCostUsd < 0 ||
          !['general_16', 'reduced_8', 'exempt_0'].includes(String(rawItem.taxType))) {
        res.status(400).json({ error: 'Uno de los artículos contiene datos inválidos.' });
        return;
      }
      const product = db.products.find((p) => p.id === rawItem.productId && p.active);
      if (!product) {
        res.status(400).json({ error: 'Uno de los productos no existe o está inactivo: ' + rawItem.productId });
        return;
      }
      if (rawItem.supplierProductCode !== undefined || rawItem.supplierAssociationId !== undefined) {
        if (typeof rawItem.supplierProductCode !== 'string' || !rawItem.supplierProductCode.trim() ||
            typeof rawItem.supplierAssociationId !== 'string' || !rawItem.supplierAssociationId.trim()) {
          res.status(400).json({ error: 'La referencia del proveedor debe incluir su asociación y código.' });
          return;
        }
        const association = (product.supplierAssociations || []).find((item) =>
          item.id === rawItem.supplierAssociationId && item.active
        );
        const supplierMatches = association && (
          association.supplierRif
            ? association.supplierRif.trim().toUpperCase() === String(input.supplierRif).trim().toUpperCase()
            : association.supplierName.trim().toLowerCase() === String(input.supplierName).trim().toLowerCase()
        );
        if (!association || !supplierMatches || association.supplierProductCode !== rawItem.supplierProductCode.trim()) {
          res.status(409).json({ error: 'La referencia seleccionada no corresponde al proveedor asociado a este producto.' });
          return;
        }
      }
      if (!areInventoryBalancesValid(product.stockFiscal, product.stockNoFiscal)) {
        res.status(409).json({ error: 'No se puede registrar la compra: las existencias actuales del producto contienen un saldo inválido. Corrija el inventario antes de continuar.' });
        return;
      }
      const projected = (input.isFiscal ? product.stockFiscal : product.stockNoFiscal) +
        resolvedItems.filter((entry) => entry.product.id === product.id).reduce((sum, entry) => sum + entry.item.quantity, 0) +
        rawItem.quantity;
      if (!Number.isFinite(projected) || projected < 0 || projected > 1000000000) {
        res.status(400).json({ error: 'La cantidad acumulada supera el límite permitido para ' + product.name + '.' });
        return;
      }
      resolvedItems.push({ item: rawItem, product });
    }

    const nowIso = new Date().toISOString();
    const purchase: PurchaseRecord = {
      ...(input as Omit<PurchaseRecord, 'id' | 'createdBy'>),
      id: `pur-${Date.now()}`,
      createdBy: user.name,
      items: resolvedItems.map(({ item, product }) => ({
        productId: product.id, sku: product.sku, name: product.name,
        quantity: item.quantity, unitCostUsd: item.unitCostUsd, taxType: item.taxType,
        supplierProductCode: item.supplierProductCode, supplierAssociationId: item.supplierAssociationId,
      })),
    };
    const result = withRollbackSnapshot(
      db,
      (snapshot) => { db = snapshot; },
      () => {
        const kardexEntries: KardexMovement[] = [];
        for (const { item, product } of resolvedItems) {
      const prevBal = input.isFiscal ? product.stockFiscal : product.stockNoFiscal;
      const newBal = Number((prevBal + item.quantity).toFixed(4));
      if (input.isFiscal) product.stockFiscal = newBal;
      else product.stockNoFiscal = newBal;
      product.costUsd = item.unitCostUsd;
      if (item.supplierAssociationId) {
        const supplierAssociation = (product.supplierAssociations || []).find((association) =>
          association.id === item.supplierAssociationId
        );
        if (supplierAssociation) {
          supplierAssociation.lastPurchaseCostUsd = item.unitCostUsd;
          supplierAssociation.lastUpdatedAt = nowIso;
        }
      }
      product.updatedAt = nowIso;
      kardexEntries.push({
        id: `kdx-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        date: purchase.date || nowIso, productId: product.id, productSku: product.sku,
        productName: product.name, inventoryBucket: input.isFiscal ? 'fiscal' : 'no_fiscal',
        type: input.isFiscal ? 'COMPRA_FISCAL' : 'COMPRA_NO_FISCAL',
        referenceDoc: `FAC-COMP ${purchase.invoiceNumber}`, qtyIn: item.quantity, qtyOut: 0,
        previousBalance: prevBal, newBalance: newBal, unitCostUsd: item.unitCostUsd,
        userId: user.id, userName: user.name, notes: purchase.supplierName,
      });
    }
        db.kardex.unshift(...kardexEntries);
        db.purchases.unshift(purchase);
        saveDatabase(db);
        return { purchase };
      },
    );
    res.json(result);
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
    if ([bcvUsd, bcvEur, referentialUsd].some((rate) =>
      typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0 || rate > 1000000000
    ) || !['BCV_USD', 'BCV_EUR', 'REFERENCIAL'].includes(activeRateSource)) {
      res.status(400).json({ error: 'Las tasas deben ser números positivos válidos y la fuente seleccionada debe ser reconocida.' });
      return;
    }
    const nowIso = new Date().toISOString();
    const roundedUsd = roundOfficial(bcvUsd, 2);
    const roundedEur = roundOfficial(bcvEur, 2);
    const roundedRef = roundOfficial(referentialUsd, 2);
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
      activeRateSource: db.rates.activeRateSource,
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
        activeRateSource: db.rates.activeRateSource,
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
    if (settings) {
      const percentageFields = ['ivaGeneralPercent', 'ivaReducedPercent', 'igtfPercent'] as const;
      for (const field of percentageFields) {
        const value = settings[field];
        if (value !== undefined &&
            (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100)) {
          res.status(400).json({ error: 'Los porcentajes de IVA e IGTF deben estar entre 0 y 100.' });
          return;
        }
      }
    }
    if (rubros !== undefined && !Array.isArray(rubros)) {
      res.status(400).json({ error: 'La configuración de rubros debe ser una lista válida.' });
      return;
    }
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

    const user = getRequestUser(req)!;
    const configuredPrinter = db.printers.find((printer) =>
      printer.connectionType === 'RED_IP' &&
      printer.portOrIp === rawHost &&
      Number(printer.tcpPort || 9100) === portNum
    );
    if (!configuredPrinter) {
      res.status(403).json({ ok: false, message: 'La impresión directa solo está permitida hacia impresoras de red registradas en el sistema.' });
      return;
    }
    if (user.role === 'cashier') {
      const assignedRegister = db.registers.find((register) =>
        register.id === user.assignedRegisterId &&
        register.printerId === configuredPrinter.id
      );
      if (!assignedRegister) {
        res.status(403).json({ ok: false, message: 'No tiene autorización para imprimir en esta impresora.' });
        return;
      }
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
    if (!u || typeof u.username !== 'string' || !u.username.trim() || typeof u.name !== 'string' || !u.name.trim()) { res.status(400).json({ error: 'Nombre y usuario son obligatorios.' }); return; }
    const idx = db.users.findIndex((x) => x.id === u.id);
    const existing = idx >= 0 ? db.users[idx] : undefined;
    const suppliedPin = typeof u.pin === 'string' ? u.pin.trim() : '';
    let securePin = existing?.pin || '';
    if (suppliedPin && !suppliedPin.startsWith('scrypt$')) {
      if (suppliedPin.length > 128) { res.status(400).json({ error: 'El PIN excede la longitud permitida.' }); return; }
      const salt = randomBytes(16).toString('hex');
      securePin = 'scrypt$' + salt + '$' + scryptSync(suppliedPin, salt, 64).toString('hex');
    }
    if (!securePin) { res.status(400).json({ error: 'Debe establecer un PIN para el usuario.' }); return; }
    if (existing) db.users[idx] = { ...existing, ...u, pin: securePin };
    else db.users.push({ ...u, pin: securePin, id: u.id || 'usr-' + Date.now(), createdAt: new Date().toISOString(), active: true });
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
    const distPath = path.resolve(process.env.ZENTALY_WEB_DIST_DIR || path.resolve(__dirname, 'dist'));
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  const PORT = Number(process.env.ZENTALY_PORT || 3000);
  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`ZENTALY POS server running on http://0.0.0.0:${PORT} (SQLite: ${SQLITE_DB_PATH})`);
  });
  const lanDiscovery = process.env.ZENTALY_DISABLE_LAN_DISCOVERY === 'true'
    ? null
    : startLanDiscovery({ port: PORT });

  stopServerHandler = () => new Promise((resolve) => {
    lanDiscovery?.close();
    server.close(() => {
      closeSqliteDatabase();
      resolve();
    });
  });

  const shutdown = () => {
    const forceExit = setTimeout(() => {
      closeSqliteDatabase();
      process.exit(0);
    }, 5000);
    forceExit.unref();
    void stopServer().finally(() => {
      clearTimeout(forceExit);
      process.exit(0);
    });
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
 + salt + '
    const { username, pin } = req.body as { username?: string; pin?: string };
    const cleanUsername = String(username || '').trim().toLowerCase();
    const cleanPin = String(pin || '').trim();
    if (!cleanUsername || !cleanPin || cleanPin.length > 128) { res.status(400).json({ error: 'Ingrese usuario y PIN válidos.' }); return; }
    const key = String(req.ip || req.socket.remoteAddress || 'unknown');
    const now = Date.now();
    let attempt = loginAttempts.get(key);
    if (!attempt || now - attempt.windowStartedAt >= LOGIN_WINDOW_MS) {
      attempt = { count: 0, windowStartedAt: now };
      loginAttempts.set(key, attempt);
    }
    if (attempt.blockedUntil && attempt.blockedUntil > now) {
      res.setHeader('Retry-After', String(Math.ceil((attempt.blockedUntil - now) / 1000)));
      res.status(429).json({ error: 'Demasiados intentos. Espere 15 minutos antes de volver a intentar.' });
      return;
    }
    const found = db.users.find((u) => u.active && u.username.toLowerCase() === cleanUsername);
    if (!found || !verifyAndUpgradePin(found, cleanPin)) {
      attempt.count += 1;
      if (attempt.count >= LOGIN_MAX_ATTEMPTS) attempt.blockedUntil = now + LOGIN_WINDOW_MS;
      res.status(attempt.count >= LOGIN_MAX_ATTEMPTS ? 429 : 401).json({ error: attempt.count >= LOGIN_MAX_ATTEMPTS ? 'Demasiados intentos. Espere 15 minutos antes de volver a intentar.' : 'Usuario o PIN incorrecto.' });
      return;
    }
    loginAttempts.delete(key);
    const token = randomBytes(32).toString('base64url');
    activeSessions.set(token, { userId: found.id, expiresAt: now + SESSION_TTL_MS });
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
        products: db.products.filter((p) => p.active).map((product) => ({
          ...product,
          supplierAssociations: undefined,
          supplierSearchCodes: (product.supplierAssociations || [])
            .filter((association) => association.active)
            .flatMap((association) => [
              association.supplierProductCode,
              association.supplierBarcode,
              association.catalogReference,
            ].filter((value): value is string => Boolean(value && value.trim()))),
        })),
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
      const saved = withRollbackSnapshot(
        db,
        (snapshot) => { db = snapshot; },
        () => {
          const sale = applySaleToDb(payload, user);
          saveDatabase(db);
          return sale;
        },
      );
      res.json({ sale: saved });
    } catch (err) {
      const error = err as Error & { statusCode?: number };
      res.status(error.statusCode || 400).json({ error: error.message || 'No se pudo registrar la venta.' });
    }
  });

  // Sync offline sales batch
  app.post('/api/sales/sync-offline', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const sales = req.body && typeof req.body === 'object'
      ? (req.body as { sales?: (Omit<SaleRecord, 'id'> & { id: string })[] }).sales
      : undefined;
    if (!Array.isArray(sales) || sales.length === 0 || sales.length > 100) {
      res.status(400).json({ error: 'La cola offline debe contener entre 1 y 100 ventas.' });
      return;
    }
    const snapshot = structuredClone(db);
    const synced: SaleRecord[] = [];
    try {
      for (const sale of sales) {
        if (!sale || typeof sale.id !== 'string' || !sale.id.startsWith('off-')) throw Object.assign(new Error('Identificador de venta offline inválido.'), { statusCode: 400 });
        const existing = db.sales.find((item) => item.id === sale.id);
        if (existing) {
          // Idempotent retries may only reveal a document to its original cashier.
          if (user.role === 'cashier' &&
              (existing.cashierId !== user.id || existing.registerId !== user.assignedRegisterId)) {
            throw Object.assign(new Error('No tiene permiso para consultar esta venta sincronizada.'), { statusCode: 403 });
          }
          synced.push(existing);
          continue;
        }
        synced.push(applySaleToDb({ ...sale, offlineCreated: true }, user));
      }
      saveDatabase(db);
      res.json({ synced });
    } catch (err) {
      db = snapshot;
      const error = err as Error & { statusCode?: number };
      res.status(error.statusCode || 400).json({ error: error.message || 'No se pudo sincronizar la cola offline.' });
    }
  });

  // Void sale / Nota de Crédito
  app.post('/api/sales/:id/void', requireAdmin, (req, res) => {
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
    if (sale.isFiscal && sale.zReportNumber) {
      res.status(409).json({ error: 'La factura fiscal ya fue incluida en un reporte Z. No puede anularse desde este módulo; debe tramitarse la nota de crédito fiscal por el procedimiento correspondiente.' });
      return;
    }
    const isQuote = sale.documentKind === 'COTIZACION';
    // Validate cumulative restoration per product before changing sale, stock, client, or Kardex.
    if (!isQuote && sale.status === 'COMPLETADA') {
      const restoreQuantities = new Map<string, number[]>();
      for (const item of sale.items) {
        const quantities = restoreQuantities.get(item.productId) || [];
        quantities.push(item.baseQuantity);
        restoreQuantities.set(item.productId, quantities);
      }
      for (const [productId, quantities] of restoreQuantities) {
        const product = db.products.find((candidate) => candidate.id === productId);
        const balance = product && (sale.isFiscal ? product.stockFiscal : product.stockNoFiscal);
        if (!product || getRestoredInventoryBalance(balance as number, quantities) === undefined) {
          throw Object.assign(new Error('No se puede anular: la restitución acumulada dejaría las existencias fuera del rango permitido. Revise el inventario antes de continuar.'), { statusCode: 409 });
        }
      }
    }
    // Only completed sales deducted stock. Suspended documents and quotations must never restore it.
    const productsToRestore = isQuote || sale.status !== 'COMPLETADA' ? [] : sale.items.map((item) => {
      const product = db.products.find((candidate) => candidate.id === item.productId);
      if (!product || !Number.isFinite(item.baseQuantity) || item.baseQuantity <= 0) {
        throw Object.assign(new Error('No se puede anular: falta un producto o una cantidad válida para restituir el inventario.'), { statusCode: 409 });
      }
      const balance = sale.isFiscal ? product.stockFiscal : product.stockNoFiscal;
      if (!Number.isFinite(balance) || !Number.isFinite(balance + item.baseQuantity)) {
        throw Object.assign(new Error('No se puede restituir el inventario por un saldo inválido.'), { statusCode: 409 });
      }
      return { item, product };
    });
    const client = sale.status === 'COMPLETADA' && sale.paymentBreakdown.creditoUsd > 0
      ? db.clients.find((candidate) => candidate.id === sale.clientId)
      : undefined;
    if (sale.status === 'COMPLETADA' && sale.paymentBreakdown.creditoUsd > 0 && !client) {
      res.status(409).json({ error: 'No se puede anular: no se encontró el cliente asociado al saldo a crédito.' });
      return;
    }
    if (sale.status === 'COMPLETADA' && sale.paymentBreakdown.creditoUsd > 0 &&
        (!Number.isFinite(client?.balanceUsd) || client!.balanceUsd + 0.01 < sale.paymentBreakdown.creditoUsd)) {
      res.status(409).json({ error: 'No se puede anular automáticamente: el cliente ya abonó parte del crédito de esta venta o su saldo actual no permite revertirlo sin generar un saldo incorrecto. Requiere conciliación manual del crédito.' });
      return;
    }
    const savedSale = withRollbackSnapshot(
      db,
      (snapshot) => { db = snapshot; },
      () => {
        const nowIso = new Date().toISOString();
        const amountAlreadyPaidUsd = roundOfficial(sale.totalUsd - (sale.paymentBreakdown.creditoUsd || 0), 2);
        sale.refundStatus = sale.status === 'COMPLETADA' && amountAlreadyPaidUsd > 0.02 ? 'PENDIENTE' : 'NO_APLICA';
        sale.status = 'ANULADA';
        sale.voidedAt = nowIso;
        sale.voidedBy = user.id;
        sale.voidedByName = user.name;
        for (const { item, product } of productsToRestore) {
          const prevBal = sale.isFiscal ? product.stockFiscal : product.stockNoFiscal;
          const newBal = Number((prevBal + item.baseQuantity).toFixed(4));
          if (sale.isFiscal) product.stockFiscal = newBal;
          else product.stockNoFiscal = newBal;
          product.updatedAt = nowIso;
          db.kardex.unshift({
            id: `kdx-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            date: nowIso,
            productId: product.id,
            productSku: product.sku,
            productName: product.name,
            inventoryBucket: sale.isFiscal ? 'fiscal' : 'no_fiscal',
            type: 'DEVOLUCION',
            referenceDoc: `NC-${sale.invoiceNumber}`,
            qtyIn: item.baseQuantity,
            qtyOut: 0,
            previousBalance: prevBal,
            newBalance: newBal,
            unitCostUsd: product.costUsd,
            userId: user.id,
            userName: user.name,
            registerId: sale.registerId,
            notes: 'Anulación / Nota de Crédito',
          });
        }
        if (client) {
          client.balanceUsd = roundOfficial(client.balanceUsd - sale.paymentBreakdown.creditoUsd, 2);
          client.balanceVes = roundOfficial(client.balanceUsd * db.rates.bcvUsd, 2);
        }
        saveDatabase(db);
        return sale;
      },
    );
    res.json({ sale: savedSale });
  });

  // Register a refund only after the administrator confirms the money was actually returned.
  app.post('/api/sales/:id/refund', requireAdmin, (req, res) => {
    const user = getRequestUser(req)!;
    const sale = db.sales.find((item) => item.id === req.params.id);
    if (!sale) { res.status(404).json({ error: 'Venta no encontrada.' }); return; }
    if (sale.status !== 'ANULADA') { res.status(409).json({ error: 'Primero debe realizar la anulación administrativa de la venta.' }); return; }
    if (sale.refundStatus !== 'PENDIENTE') {
      res.status(409).json({ error: 'La venta no tiene un reembolso pendiente o ya fue reembolsada.' });
      return;
    }
    const original = sale.paymentBreakdown;
    const raw = req.body?.refundBreakdown as Partial<PaymentBreakdown> | undefined;
    if (!raw || typeof raw !== 'object') { res.status(400).json({ error: 'Indique el desglose real del reembolso.' }); return; }
    const refund: PaymentBreakdown = {
      efectivoUsd: raw.efectivoUsd ?? 0,
      efectivoBs: raw.efectivoBs ?? 0,
      puntoDebitoBs: raw.puntoDebitoBs ?? 0,
      biopagoBs: raw.biopagoBs ?? 0,
      transferenciaBs: raw.transferenciaBs ?? 0,
      pagoMovilBs: raw.pagoMovilBs ?? 0,
      zelleUsd: raw.zelleUsd ?? 0,
      casheaUsd: raw.casheaUsd ?? 0,
      creditoUsd: 0,
    };
    if (Object.values(refund).some((amount) => typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0)) {
      res.status(400).json({ error: 'Los importes del reembolso deben ser números válidos y no negativos.' }); return;
    }
    if (!refundDoesNotExceedOriginal(refund, original)) {
      res.status(409).json({ error: 'No puede reembolsar por un medio más de lo originalmente cobrado.' });
      return;
    }
    if (!refundMatchesPaidAmount(refund, sale.totalUsd, original.creditoUsd || 0, sale.exchangeRateUsed)) {
      res.status(409).json({ error: 'El desglose del reembolso debe cubrir exactamente el importe efectivamente pagado. El crédito del cliente ya se revierte por separado.' });
      return;
    }
    const register = db.registers.find((item) => item.id === sale.registerId);
    const activeSession = register?.currentSessionId
      ? db.sessions.find((item) => item.id === register.currentSessionId && item.registerId === sale.registerId && item.status === 'ABIERTA')
      : undefined;
    if (activeSession && (
      refund.efectivoUsd > activeSession.expectedUsd + 0.001 ||
      refund.efectivoBs > activeSession.expectedBs + 0.001
    )) {
      res.status(409).json({ error: 'El efectivo disponible en la caja abierta no alcanza para entregar este reembolso. Registre la devolución desde una caja con fondos suficientes.' });
      return;
    }
    const result = withRollbackSnapshot(
      db,
      (snapshot) => { db = snapshot; },
      () => {
        const now = new Date().toISOString();
        const movements: CashMovement[] = [];
        const addCashRefund = (currency: 'USD' | 'VES', amount: number) => {
          if (amount <= 0) return;
          movements.push({
            id: 'cm-refund-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
            registerId: sale.registerId,
            registerCode: register?.code || sale.registerName,
            sessionId: activeSession?.id,
            saleId: sale.id,
            date: now,
            type: 'DEVOLUCION_CLIENTE',
            currency,
            amount: roundOfficial(amount, 2),
            reason: 'Reembolso de venta anulada ' + sale.invoiceNumber,
            userId: user.id,
            userName: user.name,
          });
        };
        addCashRefund('USD', refund.efectivoUsd);
        addCashRefund('VES', refund.efectivoBs);
        if (!db.cashMovements) db.cashMovements = [];
        db.cashMovements.unshift(...movements);
        if (activeSession) {
          activeSession.expectedUsd = applyCashMovement(activeSession.expectedUsd, refund.efectivoUsd, 'OUT');
          activeSession.expectedBs = applyCashMovement(activeSession.expectedBs, refund.efectivoBs, 'OUT');
        }
        sale.refundBreakdown = refund;
        sale.refundStatus = 'COMPLETADO';
        sale.refundedAt = now;
        sale.refundedBy = user.id;
        sale.refundedByName = user.name;
        saveDatabase(db);
        return { sale, movements };
      },
    );
    res.json(result);
  });

  // Clients (Cashier & Admin can register/update clients for billing)
  app.post('/api/clients', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const clientData = req.body as Omit<ClientPayload, 'id'> & { id?: string };
    if (!clientData || typeof clientData.name !== 'string' || !clientData.name.trim()) {
      res.status(400).json({ error: 'El nombre del cliente es obligatorio.' });
      return;
    }
    const nowIso = new Date().toISOString();
    const allowedTiers: AppBootstrapData['clients'][number]['tier'][] = ['Detal', 'Contratista', 'Mayorista', 'VIP'];
    if (clientData.tier !== undefined && !allowedTiers.includes(clientData.tier)) {
      res.status(400).json({ error: 'Categoría de cliente inválida.' });
      return;
    }
    if (clientData.discountPercent !== undefined &&
        (typeof clientData.discountPercent !== 'number' || !Number.isFinite(clientData.discountPercent) ||
         clientData.discountPercent < 0 || clientData.discountPercent > 100)) {
      res.status(400).json({ error: 'El descuento del cliente debe estar entre 0 y 100%.' });
      return;
    }
    if (user.role === 'admin') {
      for (const [field, value] of [
        ['creditLimitUsd', clientData.creditLimitUsd],
        ['balanceUsd', clientData.balanceUsd],
        ['balanceVes', clientData.balanceVes],
      ] as const) {
        if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) ||
            (field === 'creditLimitUsd' && value < 0))) {
          res.status(400).json({ error: 'El límite y los saldos del cliente deben ser importes válidos.' });
          return;
        }
      }
    }
    if (clientData.id) {
      const idx = db.clients.findIndex((c) => c.id === clientData.id);
      if (idx < 0) { res.status(404).json({ error: 'Cliente no encontrado.' }); return; }
      const current = db.clients[idx];
      const safeChanges = {
        rifOrCedula: clientData.rifOrCedula ?? current.rifOrCedula,
        name: clientData.name.trim(),
        tier: clientData.tier ?? current.tier,
        discountPercent: clientData.discountPercent ?? current.discountPercent,
        phone: clientData.phone ?? current.phone,
        address: clientData.address ?? current.address,
        email: clientData.email ?? current.email,
      };
      if (user.role === 'admin') {
        db.clients[idx] = { ...current, ...safeChanges,
          creditLimitUsd: clientData.creditLimitUsd ?? current.creditLimitUsd,
          balanceUsd: clientData.balanceUsd ?? current.balanceUsd,
          balanceVes: clientData.balanceVes ?? current.balanceVes,
        };
      } else {
        db.clients[idx] = { ...current, ...safeChanges };
      }
      saveDatabase(db);
      res.json({ client: db.clients[idx] });
      return;
    }
    const creditLimitUsd = user.role === 'admin' ? (clientData.creditLimitUsd ?? 0) : 0;
    const newClient = {
      id: `cli-${Date.now()}`,
      rifOrCedula: clientData.rifOrCedula || 'V-00.000.000',
      name: clientData.name.trim(),
      tier: clientData.tier || 'Detal',
      discountPercent: clientData.discountPercent ?? 0,
      phone: clientData.phone || '',
      address: clientData.address || '',
      email: clientData.email || '',
      creditLimitUsd,
      balanceUsd: 0,
      balanceVes: 0,
      createdAt: nowIso,
    };
    db.clients.push(newClient);
    saveDatabase(db);
    res.json({ client: newClient });
  });

  app.post('/api/clients/:id/abono', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    let cashierRegister: AppBootstrapData['registers'][number] | undefined;
    let cashierSession: AppBootstrapData['sessions'][number] | undefined;
    if (user.role === 'cashier') {
      cashierRegister = db.registers.find((item) => item.id === user.assignedRegisterId);
      cashierSession = cashierRegister?.currentSessionId
        ? db.sessions.find((item) => item.id === cashierRegister!.currentSessionId &&
          item.registerId === cashierRegister!.id && item.status === 'ABIERTA' &&
          item.cashierId === user.id)
        : undefined;
      if (!cashierRegister || cashierRegister.status !== 'ABIERTA' ||
          cashierRegister.currentCashierId !== user.id || !cashierSession) {
        res.status(403).json({ error: 'Debe tener abierta su caja asignada para registrar abonos.' });
        return;
      }
    }
    const cli = db.clients.find((c) => c.id === req.params.id);
    if (!cli) {
      res.status(404).json({ error: 'Cliente no encontrado.' });
      return;
    }
    const amountUsd = req.body?.amountUsd;
    if (typeof amountUsd !== 'number' || !Number.isFinite(amountUsd) ||
        amountUsd <= 0 || amountUsd > cli.balanceUsd) {
      res.status(400).json({ error: 'El abono debe ser positivo y no puede superar el saldo pendiente.' });
      return;
    }
    const nextBalance = roundOfficial(cli.balanceUsd - amountUsd, 2);
    if (nextBalance < 0) {
      res.status(400).json({ error: 'El abono supera el saldo pendiente.' });
      return;
    }
    const result = withRollbackSnapshot(
      db,
      (snapshot) => { db = snapshot; },
      () => {
        const nowIso = new Date().toISOString();
        // A cashier's customer payment is cash received: reflect it in the same open session
        // and its cash-movement audit trail, not only in the customer's outstanding balance.
        if (cashierRegister && cashierSession) {
          cashierSession.expectedUsd = applyCashMovement(cashierSession.expectedUsd, amountUsd, 'IN');
          if (!db.cashMovements) db.cashMovements = [];
          db.cashMovements.unshift({
            id: `cm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            registerId: cashierRegister.id,
            registerCode: cashierRegister.code,
            sessionId: cashierSession.id,
            date: nowIso,
            type: 'INGRESO_EFECTIVO',
            currency: 'USD',
            amount: amountUsd,
            reason: `Abono de cliente: ${cli.name}`,
            userId: user.id,
            userName: user.name,
          });
        }
        if (!Array.isArray(cli.paymentHistory)) cli.paymentHistory = [];
        cli.paymentHistory.unshift({
          id: `client-payment-${Date.now()}-${randomBytes(5).toString('hex')}`,
          date: nowIso,
          amountUsd: roundOfficial(amountUsd, 2),
          userId: user.id,
          userName: user.name,
          role: user.role === 'cashier' ? 'cashier' : 'admin',
          origin: cashierRegister && cashierSession ? 'CAJA_EFECTIVO' : 'REGISTRO_ADMINISTRATIVO',
          ...(cashierRegister && cashierSession ? { registerId: cashierRegister.id, sessionId: cashierSession.id } : {}),
        });
        cli.balanceUsd = nextBalance;
        cli.balanceVes = roundOfficial(nextBalance * db.rates.bcvUsd, 2);
        saveDatabase(db);
        return { client: cli };
      },
    );
    res.json(result);
  });

  // Cash Register Open & Close (Authorized Cashier for own register or Admin for any)
  app.post('/api/registers/:id/open', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const reg = db.registers.find((r) => r.id === req.params.id);
    if (!reg) {
      res.status(404).json({ error: 'Caja no encontrada.' });
      return;
    }
    if (user.role === 'cashier' && (!user.assignedRegisterId || user.assignedRegisterId !== reg.id)) {
      res.status(403).json({ error: 'No tiene permisos para abrir una caja no asignada.' });
      return;
    }
    if (reg.status === 'ABIERTA' || reg.currentSessionId) {
      res.status(409).json({ error: 'La caja ya tiene una sesión abierta.' });
      return;
    }
    const { openingUsd, openingBs } = req.body as { openingUsd: number; openingBs: number };
    if (!Number.isFinite(Number(openingUsd)) || Number(openingUsd) < 0 || !Number.isFinite(Number(openingBs)) || Number(openingBs) < 0) {
      res.status(400).json({ error: 'Los montos de apertura deben ser números válidos y no negativos.' });
      return;
    }
    const result = withRollbackSnapshot(
      db,
      (snapshot) => { db = snapshot; },
      () => {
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
        biopagoBs: 0,
        transferenciaBs: 0,
        pagoMovilBs: 0,
        zelleUsd: 0,
        casheaUsd: 0,
        creditoUsd: 0,
      },
      status: 'ABIERTA' as const,
    };
        db.sessions.unshift(session);
        saveDatabase(db);
        return { register: reg, session };
      },
    );
    res.json(result);
  });

  app.post('/api/registers/:id/close', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const reg = db.registers.find((r) => r.id === req.params.id);
    if (!reg) {
      res.status(404).json({ error: 'Caja no encontrada.' });
      return;
    }
    if (user.role === 'cashier' && (!user.assignedRegisterId || user.assignedRegisterId !== reg.id)) {
      res.status(403).json({ error: 'No tiene permisos para cerrar una caja no asignada.' });
      return;
    }
    const { countedUsd, countedBs, notes } = req.body as { countedUsd: number; countedBs: number; notes?: string };
    const session = db.sessions.find((s) => s.id === reg.currentSessionId && s.status === 'ABIERTA');
    if (!session) { res.status(409).json({ error: 'La caja no tiene una sesión abierta para cerrar.' }); return; }
    if (user.role === 'cashier' && session.cashierId !== user.id) {
      res.status(403).json({ error: 'Solo puede cerrar la sesión que usted abrió.' });
      return;
    }
    if (!Number.isFinite(Number(countedUsd)) || Number(countedUsd) < 0 || !Number.isFinite(Number(countedBs)) || Number(countedBs) < 0) {
      res.status(400).json({ error: 'Los montos de cierre deben ser números válidos y no negativos.' });
      return;
    }
    const result = withRollbackSnapshot(
      db,
      (snapshot) => { db = snapshot; },
      () => {
        const nowIso = new Date().toISOString();
        session.closedAt = nowIso;
        session.countedUsd = Number(countedUsd || 0);
        session.countedBs = Number(countedBs || 0);
        session.differenceUsd = roundOfficial(session.countedUsd - session.expectedUsd, 2);
        session.differenceBs = roundOfficial(session.countedBs - session.expectedBs, 2);
        session.status = 'CERRADA';
        session.notes = notes;
        reg.status = 'CERRADA';
        reg.currentSessionId = undefined;
        reg.currentCashierId = undefined;
        reg.currentCashierName = undefined;
        saveDatabase(db);
        return { register: reg, session };
      },
    );
    res.json(result);
  });

  // Cash Drawer Movement (Ingreso / Retiro Boveda / Gasto Caja Chica)
  app.post('/api/registers/:id/movement', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const reg = db.registers.find((r) => r.id === req.params.id);
    if (!reg) {
      res.status(404).json({ error: 'Caja no encontrada.' });
      return;
    }
    if (user.role === 'cashier' && (!user.assignedRegisterId || user.assignedRegisterId !== reg.id)) {
      res.status(403).json({ error: 'No tiene permisos para operar otra caja.' });
      return;
    }
    const { type, currency, amount, reason } = req.body as {
      type: 'INGRESO_EFECTIVO' | 'RETIRO_BOVEDA' | 'GASTO_CAJA_CHICA';
      currency: 'USD' | 'VES';
      amount: number;
      reason: string;
    };
    if (!['INGRESO_EFECTIVO', 'RETIRO_BOVEDA', 'GASTO_CAJA_CHICA'].includes(type) ||
        !['USD', 'VES'].includes(currency) || !Number.isFinite(amount) || amount <= 0 || amount > 100000000 ||
        (reason !== undefined && typeof reason !== 'string')) {
      res.status(400).json({ error: 'Tipo, moneda, monto o motivo del movimiento inválido.' });
      return;
    }
    if (user.role === 'cashier') {
      const session = reg.currentSessionId
        ? db.sessions.find((item) => item.id === reg.currentSessionId && item.registerId === reg.id && item.status === 'ABIERTA' && item.cashierId === user.id)
        : undefined;
      if (reg.status !== 'ABIERTA' || reg.currentCashierId !== user.id || !session) {
        res.status(409).json({ error: 'Debe tener abierta su sesión de caja para registrar movimientos.' });
        return;
      }
    }
    const activeSession = reg.currentSessionId
      ? db.sessions.find((item) => item.id === reg.currentSessionId && item.registerId === reg.id && item.status === 'ABIERTA')
      : undefined;
    if (activeSession && type !== 'INGRESO_EFECTIVO' &&
        amount > (currency === 'USD' ? activeSession.expectedUsd : activeSession.expectedBs)) {
      res.status(409).json({ error: 'El retiro o gasto supera el efectivo disponible en la sesión de caja.' });
      return;
    }
    const result = withRollbackSnapshot(
      db,
      (snapshot) => { db = snapshot; },
      () => {
        const amt = Number(amount);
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
        if (currency === 'USD') {
          session.expectedUsd = applyCashMovement(session.expectedUsd, amt, type === 'INGRESO_EFECTIVO' ? 'IN' : 'OUT');
        } else {
          session.expectedBs = applyCashMovement(session.expectedBs, amt, type === 'INGRESO_EFECTIVO' ? 'IN' : 'OUT');
        }
      }
    }
        saveDatabase(db);
        return { movement };
      },
    );
    res.json(result);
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
    const rate = db.rates.activeRateSource === 'BCV_EUR'
      ? db.rates.bcvEur
      : db.rates.activeRateSource === 'REFERENCIAL'
      ? db.rates.referentialUsd
      : db.rates.bcvUsd;
    // Convert each issued invoice with the exchange rate actually recorded on that invoice.
    const completedFiscalSales = fiscalSales.filter((sale) => sale.status === 'COMPLETADA');
    const exemptSalesBs = completedFiscalSales.reduce((acc, sale) =>
      acc + sale.exemptBaseUsd * sale.exchangeRateUsed, 0);
    const base16SalesBs = completedFiscalSales.reduce((acc, sale) =>
      acc + sale.taxableBase16Usd * sale.exchangeRateUsed, 0);
    const iva16SalesBs = completedFiscalSales.reduce((acc, sale) =>
      acc + sale.iva16Usd * sale.exchangeRateUsed, 0);
    const base8SalesBs = completedFiscalSales.reduce((acc, sale) =>
      acc + sale.taxableBase8Usd * sale.exchangeRateUsed, 0);
    const iva8SalesBs = completedFiscalSales.reduce((acc, sale) =>
      acc + sale.iva8Usd * sale.exchangeRateUsed, 0);
    const igtfSalesBs = completedFiscalSales.reduce((acc, sale) =>
      acc + sale.igtf3Usd * sale.exchangeRateUsed, 0);
    const totalSalesBs = completedFiscalSales.reduce((acc, sale) => acc + sale.totalVes, 0);
    const totalUsd = completedFiscalSales.reduce((acc, sale) => acc + sale.totalUsd, 0);
    const creditNotesCount = fiscalSales.filter((sale) => sale.status === 'ANULADA').length;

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
      exemptSalesBs: roundOfficial(exemptSalesBs, 2),
      taxableBase16Bs: roundOfficial(base16SalesBs, 2),
      iva16Bs: roundOfficial(iva16SalesBs, 2),
      taxableBase8Bs: roundOfficial(base8SalesBs, 2),
      iva8Bs: roundOfficial(iva8SalesBs, 2),
      igtf3Bs: roundOfficial(igtfSalesBs, 2),
      totalSalesBs: roundOfficial(totalSalesBs, 2),
      totalSalesUsd: roundOfficial(totalUsd, 2),
      exchangeRateUsed: rate,
    };

    db.zReports.unshift(zReport);
    saveDatabase(db);
    res.json({ zReport });
  });

  // Products CRUD (Admin only)
  app.post('/api/products', requireAdmin, (req, res) => {
    const input = req.body as Partial<Product>;
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      res.status(400).json({ error: 'Datos de producto inválidos.' });
      return;
    }
    const requiredText = ['sku', 'barcode', 'name', 'category', 'baseUnit', 'rubroId'] as const;
    if (requiredText.some((key) => typeof input[key] !== 'string' || !input[key]!.trim())) {
      res.status(400).json({ error: 'Complete los datos obligatorios del producto.' });
      return;
    }
    if (!Array.isArray(input.unitOptions) || !input.unitOptions.every((unit) =>
      unit && typeof unit.code === 'string' && typeof unit.label === 'string' &&
      Number.isFinite(unit.factor) && unit.factor > 0 && Number.isFinite(unit.priceUsd) && unit.priceUsd >= 0
    )) {
      res.status(400).json({ error: 'Las presentaciones o unidades del producto son inválidas.' });
      return;
    }
    const numericFields = ['costUsd', 'priceUsd', 'stockFiscal', 'stockNoFiscal', 'minStock'] as const;
    if (numericFields.some((key) => !Number.isFinite(input[key]) || input[key]! < 0)) {
      res.status(400).json({ error: 'Los precios y existencias deben ser números válidos no negativos.' });
      return;
    }
    if ((input.stockFiscal ?? 0) > 1000000000 || (input.stockNoFiscal ?? 0) > 1000000000) {
      res.status(400).json({ error: 'Las existencias iniciales no pueden superar el límite máximo permitido.' });
      return;
    }
    if (!['general_16', 'reduced_8', 'exempt_0'].includes(String(input.taxType))) {
      res.status(400).json({ error: 'Tipo de impuesto inválido.' });
      return;
    }
    if (input.packFactor !== undefined && (!Number.isFinite(input.packFactor) || input.packFactor <= 0)) {
      res.status(400).json({ error: 'Factor de empaque inválido.' });
      return;
    }
    if (input.customAttributes !== undefined && (!input.customAttributes || typeof input.customAttributes !== 'object' || Array.isArray(input.customAttributes))) {
      res.status(400).json({ error: 'Atributos adicionales inválidos.' });
      return;
    }

    let supplierAssociations: Product['supplierAssociations'];
    if (input.supplierAssociations !== undefined) {
      try {
        supplierAssociations = normalizeProductSupplierAssociations(input.supplierAssociations);
      } catch (error) {
        res.status(400).json({ error: error instanceof Error ? error.message : 'Asociaciones de proveedores inválidas.' });
        return;
      }
    }

    const nowIso = new Date().toISOString();
    const existingIdx = typeof input.id === 'string' ? db.products.findIndex((item) => item.id === input.id) : -1;
    const effectiveSupplierAssociations = supplierAssociations ??
      (existingIdx >= 0 ? db.products[existingIdx].supplierAssociations || [] : []);
    const duplicateSupplierCode = findDuplicateSupplierProductCode(
      db.products,
      existingIdx >= 0 ? db.products[existingIdx].id : undefined,
      effectiveSupplierAssociations,
    );
    if (duplicateSupplierCode) {
      res.status(409).json({ error: 'El código ' + duplicateSupplierCode + ' ya está asociado a otro producto para este proveedor.' });
      return;
    }
    const duplicateSupplierBarcode = findDuplicateSupplierBarcode(
      db.products,
      existingIdx >= 0 ? db.products[existingIdx].id : undefined,
      effectiveSupplierAssociations,
    );
    if (duplicateSupplierBarcode) {
      res.status(409).json({ error: 'El código de barras ' + duplicateSupplierBarcode + ' ya está asociado a otro producto para este proveedor.' });
      return;
    }
    if (existingIdx >= 0) {
      const current = db.products[existingIdx];
      const duplicate = db.products.some((product, index) =>
        index !== existingIdx &&
        (product.sku === input.sku!.trim() || product.barcode === input.barcode!.trim())
      );
      if (duplicate) {
        res.status(409).json({ error: 'Ya existe otro producto con ese SKU o código de barras.' });
        return;
      }
      const updated: Product = {
        ...current,
        sku: input.sku!.trim(), barcode: input.barcode!.trim(), name: input.name!.trim(),
        category: input.category!.trim(), baseUnit: input.baseUnit!.trim(),
        packUnitLabel: input.packUnitLabel, packFactor: input.packFactor,
        unitOptions: input.unitOptions, costUsd: input.costUsd!, priceUsd: input.priceUsd!,
        taxType: input.taxType!, minStock: input.minStock!, rubroId: input.rubroId!.trim(),
        customAttributes: input.customAttributes || {},
        supplierAssociations: supplierAssociations ?? current.supplierAssociations ?? [], updatedAt: nowIso,
      };
      persistDatabaseMutation(() => {
        db.products[existingIdx] = updated;
        return updated;
      });
      res.json({ product: updated });
      return;
    }
    const created: Product = {
      id: typeof input.id === 'string' && input.id.trim() ? input.id : `prod-${Date.now()}`,
      sku: input.sku!.trim(), barcode: input.barcode!.trim(), name: input.name!.trim(),
      category: input.category!.trim(), baseUnit: input.baseUnit!.trim(),
      packUnitLabel: input.packUnitLabel, packFactor: input.packFactor,
      unitOptions: input.unitOptions, costUsd: input.costUsd!, priceUsd: input.priceUsd!,
      taxType: input.taxType!, stockFiscal: input.stockFiscal!, stockNoFiscal: input.stockNoFiscal!,
      minStock: input.minStock!, rubroId: input.rubroId!.trim(),
      customAttributes: input.customAttributes || {}, supplierAssociations: supplierAssociations ?? [], active: true, updatedAt: nowIso,
    };
    if (db.products.some((product) => product.id === created.id || product.sku === created.sku || product.barcode === created.barcode)) {
      res.status(409).json({ error: 'Ya existe un producto con ese identificador, SKU o código de barras.' });
      return;
    }
    persistDatabaseMutation(() => {
      db.products.unshift(created);
      return created;
    });
    res.json({ product: created });
  });

  app.delete('/api/products/:id', requireAdmin, (req, res) => {
    const prod = db.products.find((p) => p.id === req.params.id);
    if (!prod) {
      res.status(404).json({ error: 'Producto no encontrado.' });
      return;
    }
    persistDatabaseMutation(() => {
      prod.active = false;
      return true;
    });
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
    if (!areInventoryBalancesValid(prod.stockFiscal, prod.stockNoFiscal)) {
      res.status(409).json({ error: 'No se puede mover inventario: las existencias actuales contienen un saldo inválido. Corrija el inventario antes de continuar.' });
      return;
    }

    const allowedMovementTypes = ['AJUSTE_ENTRADA', 'AJUSTE_SALIDA', 'TRASLADO_A_FISCAL', 'TRASLADO_A_NO_FISCAL', 'AUTOCONSUMO', 'RETIRO'];
    if (!allowedMovementTypes.includes(movementType) || !['fiscal', 'no_fiscal'].includes(inventoryBucket)) {
      res.status(400).json({ error: 'Tipo de movimiento o inventario inválido.' });
      return;
    }
    const qty = Number(quantity);
    if (!Number.isFinite(qty) || qty <= 0 || qty > 100000000) {
      res.status(400).json({ error: 'La cantidad debe ser un número positivo y válido.' });
      return;
    }
    const sourceStock = movementType === 'TRASLADO_A_FISCAL'
      ? prod.stockNoFiscal
      : movementType === 'TRASLADO_A_NO_FISCAL'
        ? prod.stockFiscal
        : inventoryBucket === 'fiscal' ? prod.stockFiscal : prod.stockNoFiscal;
    if (movementType !== 'AJUSTE_ENTRADA' && sourceStock < qty) {
      res.status(409).json({ error: 'Inventario insuficiente para completar el movimiento.' });
      return;
    }
    const projectedFiscal = movementType === 'TRASLADO_A_FISCAL'
      ? prod.stockFiscal + qty
      : movementType === 'TRASLADO_A_NO_FISCAL'
        ? prod.stockFiscal - qty
        : inventoryBucket === 'fiscal'
          ? movementType === 'AJUSTE_ENTRADA' ? prod.stockFiscal + qty : prod.stockFiscal - qty
          : prod.stockFiscal;
    const projectedNoFiscal = movementType === 'TRASLADO_A_FISCAL'
      ? prod.stockNoFiscal - qty
      : movementType === 'TRASLADO_A_NO_FISCAL'
        ? prod.stockNoFiscal + qty
        : inventoryBucket === 'no_fiscal'
          ? movementType === 'AJUSTE_ENTRADA' ? prod.stockNoFiscal + qty : prod.stockNoFiscal - qty
          : prod.stockNoFiscal;
    if (![projectedFiscal, projectedNoFiscal].every((balance) =>
      Number.isFinite(balance) && balance >= 0 && balance <= 1000000000
    )) {
      res.status(409).json({ error: 'El movimiento excede el límite permitido o produciría un saldo de inventario inválido.' });
      return;
    }
    const result = withRollbackSnapshot(
      db,
      (snapshot) => { db = snapshot; },
      () => {
        const nowIso = new Date().toISOString();

        if (movementType === 'TRASLADO_A_FISCAL') {
      const prevNoFiscal = prod.stockNoFiscal;
      const prevFiscal = prod.stockFiscal;
      const actualMove = qty;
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
      const actualMove = qty;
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
          : Number((prev - qty).toFixed(4));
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
        return { product: prod, kardex: db.kardex.slice(0, 120) };
      },
    );
    res.json(result);
  });

  // Purchases (Libro de Compras + Stock & Kardex entry) - Admin only
  app.post('/api/purchases', requireAdmin, (req, res) => {
    const user = getRequestUser(req)!;
    const input = req.body as Partial<PurchaseRecord>;
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        typeof input.isFiscal !== 'boolean' || !Array.isArray(input.items) ||
        input.items.length === 0 || input.items.length > 500) {
      res.status(400).json({ error: 'Datos de compra inválidos o sin artículos.' });
      return;
    }
    const requiredText = ['invoiceNumber', 'controlNumber', 'supplierRif', 'supplierName'] as const;
    if (requiredText.some((key) => typeof input[key] !== 'string' || !input[key]!.trim())) {
      res.status(400).json({ error: 'Complete los datos del proveedor y del documento de compra.' });
      return;
    }
    const numericFields = ['exchangeRateUsed', 'exemptUsd', 'taxableBase16Usd', 'iva16Usd', 'ivaWithheldUsd', 'totalUsd', 'totalVes'] as const;
    if (numericFields.some((key) => !Number.isFinite(input[key]) || input[key]! < 0) ||
        !Number.isFinite(input.exchangeRateUsed) || input.exchangeRateUsed! <= 0) {
      res.status(400).json({ error: 'Los montos de la compra y la tasa deben ser válidos.' });
      return;
    }
    if (input.date !== undefined && (typeof input.date !== 'string' || !Number.isFinite(Date.parse(input.date)))) {
      res.status(400).json({ error: 'Fecha de compra inválida.' });
      return;
    }
    if (findDuplicatePurchaseDocument(db.purchases, {
      supplierRif: input.supplierRif!,
      invoiceNumber: input.invoiceNumber!,
      controlNumber: input.controlNumber!,
      isFiscal: input.isFiscal,
    })) {
      res.status(409).json({ error: 'Esta factura de compra ya fue registrada para el mismo proveedor. Verifique el número de factura y el número de control.' });
      return;
    }

    // Validate every line and resolve all products before changing stock: no partial purchases.
    const resolvedItems: { item: PurchaseRecord['items'][number]; product: Product }[] = [];
    for (const rawItem of input.items) {
      if (!rawItem || typeof rawItem.productId !== 'string' || !rawItem.productId ||
          !Number.isFinite(rawItem.quantity) || rawItem.quantity <= 0 ||
          !Number.isFinite(rawItem.unitCostUsd) || rawItem.unitCostUsd < 0 ||
          !['general_16', 'reduced_8', 'exempt_0'].includes(String(rawItem.taxType))) {
        res.status(400).json({ error: 'Uno de los artículos contiene datos inválidos.' });
        return;
      }
      const product = db.products.find((p) => p.id === rawItem.productId && p.active);
      if (!product) {
        res.status(400).json({ error: 'Uno de los productos no existe o está inactivo: ' + rawItem.productId });
        return;
      }
      if (rawItem.supplierProductCode !== undefined || rawItem.supplierAssociationId !== undefined) {
        if (typeof rawItem.supplierProductCode !== 'string' || !rawItem.supplierProductCode.trim() ||
            typeof rawItem.supplierAssociationId !== 'string' || !rawItem.supplierAssociationId.trim()) {
          res.status(400).json({ error: 'La referencia del proveedor debe incluir su asociación y código.' });
          return;
        }
        const association = (product.supplierAssociations || []).find((item) =>
          item.id === rawItem.supplierAssociationId && item.active
        );
        const supplierMatches = association && (
          association.supplierRif
            ? association.supplierRif.trim().toUpperCase() === String(input.supplierRif).trim().toUpperCase()
            : association.supplierName.trim().toLowerCase() === String(input.supplierName).trim().toLowerCase()
        );
        if (!association || !supplierMatches || association.supplierProductCode !== rawItem.supplierProductCode.trim()) {
          res.status(409).json({ error: 'La referencia seleccionada no corresponde al proveedor asociado a este producto.' });
          return;
        }
      }
      if (!areInventoryBalancesValid(product.stockFiscal, product.stockNoFiscal)) {
        res.status(409).json({ error: 'No se puede registrar la compra: las existencias actuales del producto contienen un saldo inválido. Corrija el inventario antes de continuar.' });
        return;
      }
      const projected = (input.isFiscal ? product.stockFiscal : product.stockNoFiscal) +
        resolvedItems.filter((entry) => entry.product.id === product.id).reduce((sum, entry) => sum + entry.item.quantity, 0) +
        rawItem.quantity;
      if (!Number.isFinite(projected) || projected < 0 || projected > 1000000000) {
        res.status(400).json({ error: 'La cantidad acumulada supera el límite permitido para ' + product.name + '.' });
        return;
      }
      resolvedItems.push({ item: rawItem, product });
    }

    const nowIso = new Date().toISOString();
    const purchase: PurchaseRecord = {
      ...(input as Omit<PurchaseRecord, 'id' | 'createdBy'>),
      id: `pur-${Date.now()}`,
      createdBy: user.name,
      items: resolvedItems.map(({ item, product }) => ({
        productId: product.id, sku: product.sku, name: product.name,
        quantity: item.quantity, unitCostUsd: item.unitCostUsd, taxType: item.taxType,
        supplierProductCode: item.supplierProductCode, supplierAssociationId: item.supplierAssociationId,
      })),
    };
    const result = withRollbackSnapshot(
      db,
      (snapshot) => { db = snapshot; },
      () => {
        const kardexEntries: KardexMovement[] = [];
        for (const { item, product } of resolvedItems) {
      const prevBal = input.isFiscal ? product.stockFiscal : product.stockNoFiscal;
      const newBal = Number((prevBal + item.quantity).toFixed(4));
      if (input.isFiscal) product.stockFiscal = newBal;
      else product.stockNoFiscal = newBal;
      product.costUsd = item.unitCostUsd;
      if (item.supplierAssociationId) {
        const supplierAssociation = (product.supplierAssociations || []).find((association) =>
          association.id === item.supplierAssociationId
        );
        if (supplierAssociation) {
          supplierAssociation.lastPurchaseCostUsd = item.unitCostUsd;
          supplierAssociation.lastUpdatedAt = nowIso;
        }
      }
      product.updatedAt = nowIso;
      kardexEntries.push({
        id: `kdx-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        date: purchase.date || nowIso, productId: product.id, productSku: product.sku,
        productName: product.name, inventoryBucket: input.isFiscal ? 'fiscal' : 'no_fiscal',
        type: input.isFiscal ? 'COMPRA_FISCAL' : 'COMPRA_NO_FISCAL',
        referenceDoc: `FAC-COMP ${purchase.invoiceNumber}`, qtyIn: item.quantity, qtyOut: 0,
        previousBalance: prevBal, newBalance: newBal, unitCostUsd: item.unitCostUsd,
        userId: user.id, userName: user.name, notes: purchase.supplierName,
      });
    }
        db.kardex.unshift(...kardexEntries);
        db.purchases.unshift(purchase);
        saveDatabase(db);
        return { purchase };
      },
    );
    res.json(result);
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
    if ([bcvUsd, bcvEur, referentialUsd].some((rate) =>
      typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0 || rate > 1000000000
    ) || !['BCV_USD', 'BCV_EUR', 'REFERENCIAL'].includes(activeRateSource)) {
      res.status(400).json({ error: 'Las tasas deben ser números positivos válidos y la fuente seleccionada debe ser reconocida.' });
      return;
    }
    const nowIso = new Date().toISOString();
    const roundedUsd = roundOfficial(bcvUsd, 2);
    const roundedEur = roundOfficial(bcvEur, 2);
    const roundedRef = roundOfficial(referentialUsd, 2);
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
      activeRateSource: db.rates.activeRateSource,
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
        activeRateSource: db.rates.activeRateSource,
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
    if (settings) {
      const percentageFields = ['ivaGeneralPercent', 'ivaReducedPercent', 'igtfPercent'] as const;
      for (const field of percentageFields) {
        const value = settings[field];
        if (value !== undefined &&
            (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100)) {
          res.status(400).json({ error: 'Los porcentajes de IVA e IGTF deben estar entre 0 y 100.' });
          return;
        }
      }
    }
    if (rubros !== undefined && !Array.isArray(rubros)) {
      res.status(400).json({ error: 'La configuración de rubros debe ser una lista válida.' });
      return;
    }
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

    const user = getRequestUser(req)!;
    const configuredPrinter = db.printers.find((printer) =>
      printer.connectionType === 'RED_IP' &&
      printer.portOrIp === rawHost &&
      Number(printer.tcpPort || 9100) === portNum
    );
    if (!configuredPrinter) {
      res.status(403).json({ ok: false, message: 'La impresión directa solo está permitida hacia impresoras de red registradas en el sistema.' });
      return;
    }
    if (user.role === 'cashier') {
      const assignedRegister = db.registers.find((register) =>
        register.id === user.assignedRegisterId &&
        register.printerId === configuredPrinter.id
      );
      if (!assignedRegister) {
        res.status(403).json({ ok: false, message: 'No tiene autorización para imprimir en esta impresora.' });
        return;
      }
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
    if (!u || typeof u.username !== 'string' || !u.username.trim() || typeof u.name !== 'string' || !u.name.trim()) { res.status(400).json({ error: 'Nombre y usuario son obligatorios.' }); return; }
    const idx = db.users.findIndex((x) => x.id === u.id);
    const existing = idx >= 0 ? db.users[idx] : undefined;
    const suppliedPin = typeof u.pin === 'string' ? u.pin.trim() : '';
    let securePin = existing?.pin || '';
    if (suppliedPin && !suppliedPin.startsWith('scrypt$')) {
      if (suppliedPin.length > 128) { res.status(400).json({ error: 'El PIN excede la longitud permitida.' }); return; }
      const salt = randomBytes(16).toString('hex');
      securePin = 'scrypt$' + salt + '$' + scryptSync(suppliedPin, salt, 64).toString('hex');
    }
    if (!securePin) { res.status(400).json({ error: 'Debe establecer un PIN para el usuario.' }); return; }
    if (existing) db.users[idx] = { ...existing, ...u, pin: securePin };
    else db.users.push({ ...u, pin: securePin, id: u.id || 'usr-' + Date.now(), createdAt: new Date().toISOString(), active: true });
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
    const distPath = path.resolve(process.env.ZENTALY_WEB_DIST_DIR || path.resolve(__dirname, 'dist'));
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  const PORT = Number(process.env.ZENTALY_PORT || 3000);
  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`ZENTALY POS server running on http://0.0.0.0:${PORT} (SQLite: ${SQLITE_DB_PATH})`);
  });
  const lanDiscovery = process.env.ZENTALY_DISABLE_LAN_DISCOVERY === 'true'
    ? null
    : startLanDiscovery({ port: PORT });

  stopServerHandler = () => new Promise((resolve) => {
    lanDiscovery?.close();
    server.close(() => {
      closeSqliteDatabase();
      resolve();
    });
  });

  const shutdown = () => {
    const forceExit = setTimeout(() => {
      closeSqliteDatabase();
      process.exit(0);
    }, 5000);
    forceExit.unref();
    void stopServer().finally(() => {
      clearTimeout(forceExit);
      process.exit(0);
    });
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
 + scryptSync(pin, salt, 64).toString('hex');
    const created: UserAccount = {
      id: 'usr-admin-' + randomBytes(12).toString('hex'),
      name,
      username,
      pin: securePin,
      role: 'admin',
      assignedRegisterId: '',
      active: true,
      createdAt: new Date().toISOString(),
    };
    try {
      persistDatabaseMutation(() => {
        db.users.push(created);
        return created;
      });
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : 'No se pudo guardar el administrador inicial.' });
      return;
    }
    const now = Date.now();
    const token = randomBytes(32).toString('base64url');
    activeSessions.set(token, { userId: created.id, expiresAt: now + SESSION_TTL_MS });
    const { pin: _pin, ...safeUser } = created;
    res.status(201).json({ user: safeUser, token, expiresIn: SESSION_TTL_MS });
  });

  app.post('/api/auth/login', (req, res) => {
    const { username, pin } = req.body as { username?: string; pin?: string };
    const cleanUsername = String(username || '').trim().toLowerCase();
    const cleanPin = String(pin || '').trim();
    if (!cleanUsername || !cleanPin || cleanPin.length > 128) { res.status(400).json({ error: 'Ingrese usuario y PIN válidos.' }); return; }
    const key = String(req.ip || req.socket.remoteAddress || 'unknown');
    const now = Date.now();
    let attempt = loginAttempts.get(key);
    if (!attempt || now - attempt.windowStartedAt >= LOGIN_WINDOW_MS) {
      attempt = { count: 0, windowStartedAt: now };
      loginAttempts.set(key, attempt);
    }
    if (attempt.blockedUntil && attempt.blockedUntil > now) {
      res.setHeader('Retry-After', String(Math.ceil((attempt.blockedUntil - now) / 1000)));
      res.status(429).json({ error: 'Demasiados intentos. Espere 15 minutos antes de volver a intentar.' });
      return;
    }
    const found = db.users.find((u) => u.active && u.username.toLowerCase() === cleanUsername);
    if (!found || !verifyAndUpgradePin(found, cleanPin)) {
      attempt.count += 1;
      if (attempt.count >= LOGIN_MAX_ATTEMPTS) attempt.blockedUntil = now + LOGIN_WINDOW_MS;
      res.status(attempt.count >= LOGIN_MAX_ATTEMPTS ? 429 : 401).json({ error: attempt.count >= LOGIN_MAX_ATTEMPTS ? 'Demasiados intentos. Espere 15 minutos antes de volver a intentar.' : 'Usuario o PIN incorrecto.' });
      return;
    }
    loginAttempts.delete(key);
    const token = randomBytes(32).toString('base64url');
    activeSessions.set(token, { userId: found.id, expiresAt: now + SESSION_TTL_MS });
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
        products: db.products.filter((p) => p.active).map((product) => ({
          ...product,
          supplierAssociations: undefined,
          supplierSearchCodes: (product.supplierAssociations || [])
            .filter((association) => association.active)
            .flatMap((association) => [
              association.supplierProductCode,
              association.supplierBarcode,
              association.catalogReference,
            ].filter((value): value is string => Boolean(value && value.trim()))),
        })),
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
      const saved = withRollbackSnapshot(
        db,
        (snapshot) => { db = snapshot; },
        () => {
          const sale = applySaleToDb(payload, user);
          saveDatabase(db);
          return sale;
        },
      );
      res.json({ sale: saved });
    } catch (err) {
      const error = err as Error & { statusCode?: number };
      res.status(error.statusCode || 400).json({ error: error.message || 'No se pudo registrar la venta.' });
    }
  });

  // Sync offline sales batch
  app.post('/api/sales/sync-offline', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const sales = req.body && typeof req.body === 'object'
      ? (req.body as { sales?: (Omit<SaleRecord, 'id'> & { id: string })[] }).sales
      : undefined;
    if (!Array.isArray(sales) || sales.length === 0 || sales.length > 100) {
      res.status(400).json({ error: 'La cola offline debe contener entre 1 y 100 ventas.' });
      return;
    }
    const snapshot = structuredClone(db);
    const synced: SaleRecord[] = [];
    try {
      for (const sale of sales) {
        if (!sale || typeof sale.id !== 'string' || !sale.id.startsWith('off-')) throw Object.assign(new Error('Identificador de venta offline inválido.'), { statusCode: 400 });
        const existing = db.sales.find((item) => item.id === sale.id);
        if (existing) {
          // Idempotent retries may only reveal a document to its original cashier.
          if (user.role === 'cashier' &&
              (existing.cashierId !== user.id || existing.registerId !== user.assignedRegisterId)) {
            throw Object.assign(new Error('No tiene permiso para consultar esta venta sincronizada.'), { statusCode: 403 });
          }
          synced.push(existing);
          continue;
        }
        synced.push(applySaleToDb({ ...sale, offlineCreated: true }, user));
      }
      saveDatabase(db);
      res.json({ synced });
    } catch (err) {
      db = snapshot;
      const error = err as Error & { statusCode?: number };
      res.status(error.statusCode || 400).json({ error: error.message || 'No se pudo sincronizar la cola offline.' });
    }
  });

  // Void sale / Nota de Crédito
  app.post('/api/sales/:id/void', requireAdmin, (req, res) => {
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
    if (sale.isFiscal && sale.zReportNumber) {
      res.status(409).json({ error: 'La factura fiscal ya fue incluida en un reporte Z. No puede anularse desde este módulo; debe tramitarse la nota de crédito fiscal por el procedimiento correspondiente.' });
      return;
    }
    const isQuote = sale.documentKind === 'COTIZACION';
    // Validate cumulative restoration per product before changing sale, stock, client, or Kardex.
    if (!isQuote && sale.status === 'COMPLETADA') {
      const restoreQuantities = new Map<string, number[]>();
      for (const item of sale.items) {
        const quantities = restoreQuantities.get(item.productId) || [];
        quantities.push(item.baseQuantity);
        restoreQuantities.set(item.productId, quantities);
      }
      for (const [productId, quantities] of restoreQuantities) {
        const product = db.products.find((candidate) => candidate.id === productId);
        const balance = product && (sale.isFiscal ? product.stockFiscal : product.stockNoFiscal);
        if (!product || getRestoredInventoryBalance(balance as number, quantities) === undefined) {
          throw Object.assign(new Error('No se puede anular: la restitución acumulada dejaría las existencias fuera del rango permitido. Revise el inventario antes de continuar.'), { statusCode: 409 });
        }
      }
    }
    // Only completed sales deducted stock. Suspended documents and quotations must never restore it.
    const productsToRestore = isQuote || sale.status !== 'COMPLETADA' ? [] : sale.items.map((item) => {
      const product = db.products.find((candidate) => candidate.id === item.productId);
      if (!product || !Number.isFinite(item.baseQuantity) || item.baseQuantity <= 0) {
        throw Object.assign(new Error('No se puede anular: falta un producto o una cantidad válida para restituir el inventario.'), { statusCode: 409 });
      }
      const balance = sale.isFiscal ? product.stockFiscal : product.stockNoFiscal;
      if (!Number.isFinite(balance) || !Number.isFinite(balance + item.baseQuantity)) {
        throw Object.assign(new Error('No se puede restituir el inventario por un saldo inválido.'), { statusCode: 409 });
      }
      return { item, product };
    });
    const client = sale.status === 'COMPLETADA' && sale.paymentBreakdown.creditoUsd > 0
      ? db.clients.find((candidate) => candidate.id === sale.clientId)
      : undefined;
    if (sale.status === 'COMPLETADA' && sale.paymentBreakdown.creditoUsd > 0 && !client) {
      res.status(409).json({ error: 'No se puede anular: no se encontró el cliente asociado al saldo a crédito.' });
      return;
    }
    if (sale.status === 'COMPLETADA' && sale.paymentBreakdown.creditoUsd > 0 &&
        (!Number.isFinite(client?.balanceUsd) || client!.balanceUsd + 0.01 < sale.paymentBreakdown.creditoUsd)) {
      res.status(409).json({ error: 'No se puede anular automáticamente: el cliente ya abonó parte del crédito de esta venta o su saldo actual no permite revertirlo sin generar un saldo incorrecto. Requiere conciliación manual del crédito.' });
      return;
    }
    const savedSale = withRollbackSnapshot(
      db,
      (snapshot) => { db = snapshot; },
      () => {
        const nowIso = new Date().toISOString();
        const amountAlreadyPaidUsd = roundOfficial(sale.totalUsd - (sale.paymentBreakdown.creditoUsd || 0), 2);
        sale.refundStatus = sale.status === 'COMPLETADA' && amountAlreadyPaidUsd > 0.02 ? 'PENDIENTE' : 'NO_APLICA';
        sale.status = 'ANULADA';
        sale.voidedAt = nowIso;
        sale.voidedBy = user.id;
        sale.voidedByName = user.name;
        for (const { item, product } of productsToRestore) {
          const prevBal = sale.isFiscal ? product.stockFiscal : product.stockNoFiscal;
          const newBal = Number((prevBal + item.baseQuantity).toFixed(4));
          if (sale.isFiscal) product.stockFiscal = newBal;
          else product.stockNoFiscal = newBal;
          product.updatedAt = nowIso;
          db.kardex.unshift({
            id: `kdx-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            date: nowIso,
            productId: product.id,
            productSku: product.sku,
            productName: product.name,
            inventoryBucket: sale.isFiscal ? 'fiscal' : 'no_fiscal',
            type: 'DEVOLUCION',
            referenceDoc: `NC-${sale.invoiceNumber}`,
            qtyIn: item.baseQuantity,
            qtyOut: 0,
            previousBalance: prevBal,
            newBalance: newBal,
            unitCostUsd: product.costUsd,
            userId: user.id,
            userName: user.name,
            registerId: sale.registerId,
            notes: 'Anulación / Nota de Crédito',
          });
        }
        if (client) {
          client.balanceUsd = roundOfficial(client.balanceUsd - sale.paymentBreakdown.creditoUsd, 2);
          client.balanceVes = roundOfficial(client.balanceUsd * db.rates.bcvUsd, 2);
        }
        saveDatabase(db);
        return sale;
      },
    );
    res.json({ sale: savedSale });
  });

  // Register a refund only after the administrator confirms the money was actually returned.
  app.post('/api/sales/:id/refund', requireAdmin, (req, res) => {
    const user = getRequestUser(req)!;
    const sale = db.sales.find((item) => item.id === req.params.id);
    if (!sale) { res.status(404).json({ error: 'Venta no encontrada.' }); return; }
    if (sale.status !== 'ANULADA') { res.status(409).json({ error: 'Primero debe realizar la anulación administrativa de la venta.' }); return; }
    if (sale.refundStatus !== 'PENDIENTE') {
      res.status(409).json({ error: 'La venta no tiene un reembolso pendiente o ya fue reembolsada.' });
      return;
    }
    const original = sale.paymentBreakdown;
    const raw = req.body?.refundBreakdown as Partial<PaymentBreakdown> | undefined;
    if (!raw || typeof raw !== 'object') { res.status(400).json({ error: 'Indique el desglose real del reembolso.' }); return; }
    const refund: PaymentBreakdown = {
      efectivoUsd: raw.efectivoUsd ?? 0,
      efectivoBs: raw.efectivoBs ?? 0,
      puntoDebitoBs: raw.puntoDebitoBs ?? 0,
      biopagoBs: raw.biopagoBs ?? 0,
      transferenciaBs: raw.transferenciaBs ?? 0,
      pagoMovilBs: raw.pagoMovilBs ?? 0,
      zelleUsd: raw.zelleUsd ?? 0,
      casheaUsd: raw.casheaUsd ?? 0,
      creditoUsd: 0,
    };
    if (Object.values(refund).some((amount) => typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0)) {
      res.status(400).json({ error: 'Los importes del reembolso deben ser números válidos y no negativos.' }); return;
    }
    if (!refundDoesNotExceedOriginal(refund, original)) {
      res.status(409).json({ error: 'No puede reembolsar por un medio más de lo originalmente cobrado.' });
      return;
    }
    if (!refundMatchesPaidAmount(refund, sale.totalUsd, original.creditoUsd || 0, sale.exchangeRateUsed)) {
      res.status(409).json({ error: 'El desglose del reembolso debe cubrir exactamente el importe efectivamente pagado. El crédito del cliente ya se revierte por separado.' });
      return;
    }
    const register = db.registers.find((item) => item.id === sale.registerId);
    const activeSession = register?.currentSessionId
      ? db.sessions.find((item) => item.id === register.currentSessionId && item.registerId === sale.registerId && item.status === 'ABIERTA')
      : undefined;
    if (activeSession && (
      refund.efectivoUsd > activeSession.expectedUsd + 0.001 ||
      refund.efectivoBs > activeSession.expectedBs + 0.001
    )) {
      res.status(409).json({ error: 'El efectivo disponible en la caja abierta no alcanza para entregar este reembolso. Registre la devolución desde una caja con fondos suficientes.' });
      return;
    }
    const result = withRollbackSnapshot(
      db,
      (snapshot) => { db = snapshot; },
      () => {
        const now = new Date().toISOString();
        const movements: CashMovement[] = [];
        const addCashRefund = (currency: 'USD' | 'VES', amount: number) => {
          if (amount <= 0) return;
          movements.push({
            id: 'cm-refund-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
            registerId: sale.registerId,
            registerCode: register?.code || sale.registerName,
            sessionId: activeSession?.id,
            saleId: sale.id,
            date: now,
            type: 'DEVOLUCION_CLIENTE',
            currency,
            amount: roundOfficial(amount, 2),
            reason: 'Reembolso de venta anulada ' + sale.invoiceNumber,
            userId: user.id,
            userName: user.name,
          });
        };
        addCashRefund('USD', refund.efectivoUsd);
        addCashRefund('VES', refund.efectivoBs);
        if (!db.cashMovements) db.cashMovements = [];
        db.cashMovements.unshift(...movements);
        if (activeSession) {
          activeSession.expectedUsd = applyCashMovement(activeSession.expectedUsd, refund.efectivoUsd, 'OUT');
          activeSession.expectedBs = applyCashMovement(activeSession.expectedBs, refund.efectivoBs, 'OUT');
        }
        sale.refundBreakdown = refund;
        sale.refundStatus = 'COMPLETADO';
        sale.refundedAt = now;
        sale.refundedBy = user.id;
        sale.refundedByName = user.name;
        saveDatabase(db);
        return { sale, movements };
      },
    );
    res.json(result);
  });

  // Clients (Cashier & Admin can register/update clients for billing)
  app.post('/api/clients', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const clientData = req.body as Omit<ClientPayload, 'id'> & { id?: string };
    if (!clientData || typeof clientData.name !== 'string' || !clientData.name.trim()) {
      res.status(400).json({ error: 'El nombre del cliente es obligatorio.' });
      return;
    }
    const nowIso = new Date().toISOString();
    const allowedTiers: AppBootstrapData['clients'][number]['tier'][] = ['Detal', 'Contratista', 'Mayorista', 'VIP'];
    if (clientData.tier !== undefined && !allowedTiers.includes(clientData.tier)) {
      res.status(400).json({ error: 'Categoría de cliente inválida.' });
      return;
    }
    if (clientData.discountPercent !== undefined &&
        (typeof clientData.discountPercent !== 'number' || !Number.isFinite(clientData.discountPercent) ||
         clientData.discountPercent < 0 || clientData.discountPercent > 100)) {
      res.status(400).json({ error: 'El descuento del cliente debe estar entre 0 y 100%.' });
      return;
    }
    if (user.role === 'admin') {
      for (const [field, value] of [
        ['creditLimitUsd', clientData.creditLimitUsd],
        ['balanceUsd', clientData.balanceUsd],
        ['balanceVes', clientData.balanceVes],
      ] as const) {
        if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) ||
            (field === 'creditLimitUsd' && value < 0))) {
          res.status(400).json({ error: 'El límite y los saldos del cliente deben ser importes válidos.' });
          return;
        }
      }
    }
    if (clientData.id) {
      const idx = db.clients.findIndex((c) => c.id === clientData.id);
      if (idx < 0) { res.status(404).json({ error: 'Cliente no encontrado.' }); return; }
      const current = db.clients[idx];
      const safeChanges = {
        rifOrCedula: clientData.rifOrCedula ?? current.rifOrCedula,
        name: clientData.name.trim(),
        tier: clientData.tier ?? current.tier,
        discountPercent: clientData.discountPercent ?? current.discountPercent,
        phone: clientData.phone ?? current.phone,
        address: clientData.address ?? current.address,
        email: clientData.email ?? current.email,
      };
      if (user.role === 'admin') {
        db.clients[idx] = { ...current, ...safeChanges,
          creditLimitUsd: clientData.creditLimitUsd ?? current.creditLimitUsd,
          balanceUsd: clientData.balanceUsd ?? current.balanceUsd,
          balanceVes: clientData.balanceVes ?? current.balanceVes,
        };
      } else {
        db.clients[idx] = { ...current, ...safeChanges };
      }
      saveDatabase(db);
      res.json({ client: db.clients[idx] });
      return;
    }
    const creditLimitUsd = user.role === 'admin' ? (clientData.creditLimitUsd ?? 0) : 0;
    const newClient = {
      id: `cli-${Date.now()}`,
      rifOrCedula: clientData.rifOrCedula || 'V-00.000.000',
      name: clientData.name.trim(),
      tier: clientData.tier || 'Detal',
      discountPercent: clientData.discountPercent ?? 0,
      phone: clientData.phone || '',
      address: clientData.address || '',
      email: clientData.email || '',
      creditLimitUsd,
      balanceUsd: 0,
      balanceVes: 0,
      createdAt: nowIso,
    };
    db.clients.push(newClient);
    saveDatabase(db);
    res.json({ client: newClient });
  });

  app.post('/api/clients/:id/abono', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    let cashierRegister: AppBootstrapData['registers'][number] | undefined;
    let cashierSession: AppBootstrapData['sessions'][number] | undefined;
    if (user.role === 'cashier') {
      cashierRegister = db.registers.find((item) => item.id === user.assignedRegisterId);
      cashierSession = cashierRegister?.currentSessionId
        ? db.sessions.find((item) => item.id === cashierRegister!.currentSessionId &&
          item.registerId === cashierRegister!.id && item.status === 'ABIERTA' &&
          item.cashierId === user.id)
        : undefined;
      if (!cashierRegister || cashierRegister.status !== 'ABIERTA' ||
          cashierRegister.currentCashierId !== user.id || !cashierSession) {
        res.status(403).json({ error: 'Debe tener abierta su caja asignada para registrar abonos.' });
        return;
      }
    }
    const cli = db.clients.find((c) => c.id === req.params.id);
    if (!cli) {
      res.status(404).json({ error: 'Cliente no encontrado.' });
      return;
    }
    const amountUsd = req.body?.amountUsd;
    if (typeof amountUsd !== 'number' || !Number.isFinite(amountUsd) ||
        amountUsd <= 0 || amountUsd > cli.balanceUsd) {
      res.status(400).json({ error: 'El abono debe ser positivo y no puede superar el saldo pendiente.' });
      return;
    }
    const nextBalance = roundOfficial(cli.balanceUsd - amountUsd, 2);
    if (nextBalance < 0) {
      res.status(400).json({ error: 'El abono supera el saldo pendiente.' });
      return;
    }
    const result = withRollbackSnapshot(
      db,
      (snapshot) => { db = snapshot; },
      () => {
        const nowIso = new Date().toISOString();
        // A cashier's customer payment is cash received: reflect it in the same open session
        // and its cash-movement audit trail, not only in the customer's outstanding balance.
        if (cashierRegister && cashierSession) {
          cashierSession.expectedUsd = applyCashMovement(cashierSession.expectedUsd, amountUsd, 'IN');
          if (!db.cashMovements) db.cashMovements = [];
          db.cashMovements.unshift({
            id: `cm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            registerId: cashierRegister.id,
            registerCode: cashierRegister.code,
            sessionId: cashierSession.id,
            date: nowIso,
            type: 'INGRESO_EFECTIVO',
            currency: 'USD',
            amount: amountUsd,
            reason: `Abono de cliente: ${cli.name}`,
            userId: user.id,
            userName: user.name,
          });
        }
        if (!Array.isArray(cli.paymentHistory)) cli.paymentHistory = [];
        cli.paymentHistory.unshift({
          id: `client-payment-${Date.now()}-${randomBytes(5).toString('hex')}`,
          date: nowIso,
          amountUsd: roundOfficial(amountUsd, 2),
          userId: user.id,
          userName: user.name,
          role: user.role === 'cashier' ? 'cashier' : 'admin',
          origin: cashierRegister && cashierSession ? 'CAJA_EFECTIVO' : 'REGISTRO_ADMINISTRATIVO',
          ...(cashierRegister && cashierSession ? { registerId: cashierRegister.id, sessionId: cashierSession.id } : {}),
        });
        cli.balanceUsd = nextBalance;
        cli.balanceVes = roundOfficial(nextBalance * db.rates.bcvUsd, 2);
        saveDatabase(db);
        return { client: cli };
      },
    );
    res.json(result);
  });

  // Cash Register Open & Close (Authorized Cashier for own register or Admin for any)
  app.post('/api/registers/:id/open', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const reg = db.registers.find((r) => r.id === req.params.id);
    if (!reg) {
      res.status(404).json({ error: 'Caja no encontrada.' });
      return;
    }
    if (user.role === 'cashier' && (!user.assignedRegisterId || user.assignedRegisterId !== reg.id)) {
      res.status(403).json({ error: 'No tiene permisos para abrir una caja no asignada.' });
      return;
    }
    if (reg.status === 'ABIERTA' || reg.currentSessionId) {
      res.status(409).json({ error: 'La caja ya tiene una sesión abierta.' });
      return;
    }
    const { openingUsd, openingBs } = req.body as { openingUsd: number; openingBs: number };
    if (!Number.isFinite(Number(openingUsd)) || Number(openingUsd) < 0 || !Number.isFinite(Number(openingBs)) || Number(openingBs) < 0) {
      res.status(400).json({ error: 'Los montos de apertura deben ser números válidos y no negativos.' });
      return;
    }
    const result = withRollbackSnapshot(
      db,
      (snapshot) => { db = snapshot; },
      () => {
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
        biopagoBs: 0,
        transferenciaBs: 0,
        pagoMovilBs: 0,
        zelleUsd: 0,
        casheaUsd: 0,
        creditoUsd: 0,
      },
      status: 'ABIERTA' as const,
    };
        db.sessions.unshift(session);
        saveDatabase(db);
        return { register: reg, session };
      },
    );
    res.json(result);
  });

  app.post('/api/registers/:id/close', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const reg = db.registers.find((r) => r.id === req.params.id);
    if (!reg) {
      res.status(404).json({ error: 'Caja no encontrada.' });
      return;
    }
    if (user.role === 'cashier' && (!user.assignedRegisterId || user.assignedRegisterId !== reg.id)) {
      res.status(403).json({ error: 'No tiene permisos para cerrar una caja no asignada.' });
      return;
    }
    const { countedUsd, countedBs, notes } = req.body as { countedUsd: number; countedBs: number; notes?: string };
    const session = db.sessions.find((s) => s.id === reg.currentSessionId && s.status === 'ABIERTA');
    if (!session) { res.status(409).json({ error: 'La caja no tiene una sesión abierta para cerrar.' }); return; }
    if (user.role === 'cashier' && session.cashierId !== user.id) {
      res.status(403).json({ error: 'Solo puede cerrar la sesión que usted abrió.' });
      return;
    }
    if (!Number.isFinite(Number(countedUsd)) || Number(countedUsd) < 0 || !Number.isFinite(Number(countedBs)) || Number(countedBs) < 0) {
      res.status(400).json({ error: 'Los montos de cierre deben ser números válidos y no negativos.' });
      return;
    }
    const result = withRollbackSnapshot(
      db,
      (snapshot) => { db = snapshot; },
      () => {
        const nowIso = new Date().toISOString();
        session.closedAt = nowIso;
        session.countedUsd = Number(countedUsd || 0);
        session.countedBs = Number(countedBs || 0);
        session.differenceUsd = roundOfficial(session.countedUsd - session.expectedUsd, 2);
        session.differenceBs = roundOfficial(session.countedBs - session.expectedBs, 2);
        session.status = 'CERRADA';
        session.notes = notes;
        reg.status = 'CERRADA';
        reg.currentSessionId = undefined;
        reg.currentCashierId = undefined;
        reg.currentCashierName = undefined;
        saveDatabase(db);
        return { register: reg, session };
      },
    );
    res.json(result);
  });

  // Cash Drawer Movement (Ingreso / Retiro Boveda / Gasto Caja Chica)
  app.post('/api/registers/:id/movement', requireAuth, (req, res) => {
    const user = getRequestUser(req)!;
    const reg = db.registers.find((r) => r.id === req.params.id);
    if (!reg) {
      res.status(404).json({ error: 'Caja no encontrada.' });
      return;
    }
    if (user.role === 'cashier' && (!user.assignedRegisterId || user.assignedRegisterId !== reg.id)) {
      res.status(403).json({ error: 'No tiene permisos para operar otra caja.' });
      return;
    }
    const { type, currency, amount, reason } = req.body as {
      type: 'INGRESO_EFECTIVO' | 'RETIRO_BOVEDA' | 'GASTO_CAJA_CHICA';
      currency: 'USD' | 'VES';
      amount: number;
      reason: string;
    };
    if (!['INGRESO_EFECTIVO', 'RETIRO_BOVEDA', 'GASTO_CAJA_CHICA'].includes(type) ||
        !['USD', 'VES'].includes(currency) || !Number.isFinite(amount) || amount <= 0 || amount > 100000000 ||
        (reason !== undefined && typeof reason !== 'string')) {
      res.status(400).json({ error: 'Tipo, moneda, monto o motivo del movimiento inválido.' });
      return;
    }
    if (user.role === 'cashier') {
      const session = reg.currentSessionId
        ? db.sessions.find((item) => item.id === reg.currentSessionId && item.registerId === reg.id && item.status === 'ABIERTA' && item.cashierId === user.id)
        : undefined;
      if (reg.status !== 'ABIERTA' || reg.currentCashierId !== user.id || !session) {
        res.status(409).json({ error: 'Debe tener abierta su sesión de caja para registrar movimientos.' });
        return;
      }
    }
    const activeSession = reg.currentSessionId
      ? db.sessions.find((item) => item.id === reg.currentSessionId && item.registerId === reg.id && item.status === 'ABIERTA')
      : undefined;
    if (activeSession && type !== 'INGRESO_EFECTIVO' &&
        amount > (currency === 'USD' ? activeSession.expectedUsd : activeSession.expectedBs)) {
      res.status(409).json({ error: 'El retiro o gasto supera el efectivo disponible en la sesión de caja.' });
      return;
    }
    const result = withRollbackSnapshot(
      db,
      (snapshot) => { db = snapshot; },
      () => {
        const amt = Number(amount);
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
        if (currency === 'USD') {
          session.expectedUsd = applyCashMovement(session.expectedUsd, amt, type === 'INGRESO_EFECTIVO' ? 'IN' : 'OUT');
        } else {
          session.expectedBs = applyCashMovement(session.expectedBs, amt, type === 'INGRESO_EFECTIVO' ? 'IN' : 'OUT');
        }
      }
    }
        saveDatabase(db);
        return { movement };
      },
    );
    res.json(result);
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
    const rate = db.rates.activeRateSource === 'BCV_EUR'
      ? db.rates.bcvEur
      : db.rates.activeRateSource === 'REFERENCIAL'
      ? db.rates.referentialUsd
      : db.rates.bcvUsd;
    // Convert each issued invoice with the exchange rate actually recorded on that invoice.
    const completedFiscalSales = fiscalSales.filter((sale) => sale.status === 'COMPLETADA');
    const exemptSalesBs = completedFiscalSales.reduce((acc, sale) =>
      acc + sale.exemptBaseUsd * sale.exchangeRateUsed, 0);
    const base16SalesBs = completedFiscalSales.reduce((acc, sale) =>
      acc + sale.taxableBase16Usd * sale.exchangeRateUsed, 0);
    const iva16SalesBs = completedFiscalSales.reduce((acc, sale) =>
      acc + sale.iva16Usd * sale.exchangeRateUsed, 0);
    const base8SalesBs = completedFiscalSales.reduce((acc, sale) =>
      acc + sale.taxableBase8Usd * sale.exchangeRateUsed, 0);
    const iva8SalesBs = completedFiscalSales.reduce((acc, sale) =>
      acc + sale.iva8Usd * sale.exchangeRateUsed, 0);
    const igtfSalesBs = completedFiscalSales.reduce((acc, sale) =>
      acc + sale.igtf3Usd * sale.exchangeRateUsed, 0);
    const totalSalesBs = completedFiscalSales.reduce((acc, sale) => acc + sale.totalVes, 0);
    const totalUsd = completedFiscalSales.reduce((acc, sale) => acc + sale.totalUsd, 0);
    const creditNotesCount = fiscalSales.filter((sale) => sale.status === 'ANULADA').length;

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
      exemptSalesBs: roundOfficial(exemptSalesBs, 2),
      taxableBase16Bs: roundOfficial(base16SalesBs, 2),
      iva16Bs: roundOfficial(iva16SalesBs, 2),
      taxableBase8Bs: roundOfficial(base8SalesBs, 2),
      iva8Bs: roundOfficial(iva8SalesBs, 2),
      igtf3Bs: roundOfficial(igtfSalesBs, 2),
      totalSalesBs: roundOfficial(totalSalesBs, 2),
      totalSalesUsd: roundOfficial(totalUsd, 2),
      exchangeRateUsed: rate,
    };

    db.zReports.unshift(zReport);
    saveDatabase(db);
    res.json({ zReport });
  });

  // Products CRUD (Admin only)
  app.post('/api/products', requireAdmin, (req, res) => {
    const input = req.body as Partial<Product>;
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      res.status(400).json({ error: 'Datos de producto inválidos.' });
      return;
    }
    const requiredText = ['sku', 'barcode', 'name', 'category', 'baseUnit', 'rubroId'] as const;
    if (requiredText.some((key) => typeof input[key] !== 'string' || !input[key]!.trim())) {
      res.status(400).json({ error: 'Complete los datos obligatorios del producto.' });
      return;
    }
    if (!Array.isArray(input.unitOptions) || !input.unitOptions.every((unit) =>
      unit && typeof unit.code === 'string' && typeof unit.label === 'string' &&
      Number.isFinite(unit.factor) && unit.factor > 0 && Number.isFinite(unit.priceUsd) && unit.priceUsd >= 0
    )) {
      res.status(400).json({ error: 'Las presentaciones o unidades del producto son inválidas.' });
      return;
    }
    const numericFields = ['costUsd', 'priceUsd', 'stockFiscal', 'stockNoFiscal', 'minStock'] as const;
    if (numericFields.some((key) => !Number.isFinite(input[key]) || input[key]! < 0)) {
      res.status(400).json({ error: 'Los precios y existencias deben ser números válidos no negativos.' });
      return;
    }
    if ((input.stockFiscal ?? 0) > 1000000000 || (input.stockNoFiscal ?? 0) > 1000000000) {
      res.status(400).json({ error: 'Las existencias iniciales no pueden superar el límite máximo permitido.' });
      return;
    }
    if (!['general_16', 'reduced_8', 'exempt_0'].includes(String(input.taxType))) {
      res.status(400).json({ error: 'Tipo de impuesto inválido.' });
      return;
    }
    if (input.packFactor !== undefined && (!Number.isFinite(input.packFactor) || input.packFactor <= 0)) {
      res.status(400).json({ error: 'Factor de empaque inválido.' });
      return;
    }
    if (input.customAttributes !== undefined && (!input.customAttributes || typeof input.customAttributes !== 'object' || Array.isArray(input.customAttributes))) {
      res.status(400).json({ error: 'Atributos adicionales inválidos.' });
      return;
    }

    let supplierAssociations: Product['supplierAssociations'];
    if (input.supplierAssociations !== undefined) {
      try {
        supplierAssociations = normalizeProductSupplierAssociations(input.supplierAssociations);
      } catch (error) {
        res.status(400).json({ error: error instanceof Error ? error.message : 'Asociaciones de proveedores inválidas.' });
        return;
      }
    }

    const nowIso = new Date().toISOString();
    const existingIdx = typeof input.id === 'string' ? db.products.findIndex((item) => item.id === input.id) : -1;
    const effectiveSupplierAssociations = supplierAssociations ??
      (existingIdx >= 0 ? db.products[existingIdx].supplierAssociations || [] : []);
    const duplicateSupplierCode = findDuplicateSupplierProductCode(
      db.products,
      existingIdx >= 0 ? db.products[existingIdx].id : undefined,
      effectiveSupplierAssociations,
    );
    if (duplicateSupplierCode) {
      res.status(409).json({ error: 'El código ' + duplicateSupplierCode + ' ya está asociado a otro producto para este proveedor.' });
      return;
    }
    const duplicateSupplierBarcode = findDuplicateSupplierBarcode(
      db.products,
      existingIdx >= 0 ? db.products[existingIdx].id : undefined,
      effectiveSupplierAssociations,
    );
    if (duplicateSupplierBarcode) {
      res.status(409).json({ error: 'El código de barras ' + duplicateSupplierBarcode + ' ya está asociado a otro producto para este proveedor.' });
      return;
    }
    if (existingIdx >= 0) {
      const current = db.products[existingIdx];
      const duplicate = db.products.some((product, index) =>
        index !== existingIdx &&
        (product.sku === input.sku!.trim() || product.barcode === input.barcode!.trim())
      );
      if (duplicate) {
        res.status(409).json({ error: 'Ya existe otro producto con ese SKU o código de barras.' });
        return;
      }
      const updated: Product = {
        ...current,
        sku: input.sku!.trim(), barcode: input.barcode!.trim(), name: input.name!.trim(),
        category: input.category!.trim(), baseUnit: input.baseUnit!.trim(),
        packUnitLabel: input.packUnitLabel, packFactor: input.packFactor,
        unitOptions: input.unitOptions, costUsd: input.costUsd!, priceUsd: input.priceUsd!,
        taxType: input.taxType!, minStock: input.minStock!, rubroId: input.rubroId!.trim(),
        customAttributes: input.customAttributes || {},
        supplierAssociations: supplierAssociations ?? current.supplierAssociations ?? [], updatedAt: nowIso,
      };
      persistDatabaseMutation(() => {
        db.products[existingIdx] = updated;
        return updated;
      });
      res.json({ product: updated });
      return;
    }
    const created: Product = {
      id: typeof input.id === 'string' && input.id.trim() ? input.id : `prod-${Date.now()}`,
      sku: input.sku!.trim(), barcode: input.barcode!.trim(), name: input.name!.trim(),
      category: input.category!.trim(), baseUnit: input.baseUnit!.trim(),
      packUnitLabel: input.packUnitLabel, packFactor: input.packFactor,
      unitOptions: input.unitOptions, costUsd: input.costUsd!, priceUsd: input.priceUsd!,
      taxType: input.taxType!, stockFiscal: input.stockFiscal!, stockNoFiscal: input.stockNoFiscal!,
      minStock: input.minStock!, rubroId: input.rubroId!.trim(),
      customAttributes: input.customAttributes || {}, supplierAssociations: supplierAssociations ?? [], active: true, updatedAt: nowIso,
    };
    if (db.products.some((product) => product.id === created.id || product.sku === created.sku || product.barcode === created.barcode)) {
      res.status(409).json({ error: 'Ya existe un producto con ese identificador, SKU o código de barras.' });
      return;
    }
    persistDatabaseMutation(() => {
      db.products.unshift(created);
      return created;
    });
    res.json({ product: created });
  });

  app.delete('/api/products/:id', requireAdmin, (req, res) => {
    const prod = db.products.find((p) => p.id === req.params.id);
    if (!prod) {
      res.status(404).json({ error: 'Producto no encontrado.' });
      return;
    }
    persistDatabaseMutation(() => {
      prod.active = false;
      return true;
    });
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
    if (!areInventoryBalancesValid(prod.stockFiscal, prod.stockNoFiscal)) {
      res.status(409).json({ error: 'No se puede mover inventario: las existencias actuales contienen un saldo inválido. Corrija el inventario antes de continuar.' });
      return;
    }

    const allowedMovementTypes = ['AJUSTE_ENTRADA', 'AJUSTE_SALIDA', 'TRASLADO_A_FISCAL', 'TRASLADO_A_NO_FISCAL', 'AUTOCONSUMO', 'RETIRO'];
    if (!allowedMovementTypes.includes(movementType) || !['fiscal', 'no_fiscal'].includes(inventoryBucket)) {
      res.status(400).json({ error: 'Tipo de movimiento o inventario inválido.' });
      return;
    }
    const qty = Number(quantity);
    if (!Number.isFinite(qty) || qty <= 0 || qty > 100000000) {
      res.status(400).json({ error: 'La cantidad debe ser un número positivo y válido.' });
      return;
    }
    const sourceStock = movementType === 'TRASLADO_A_FISCAL'
      ? prod.stockNoFiscal
      : movementType === 'TRASLADO_A_NO_FISCAL'
        ? prod.stockFiscal
        : inventoryBucket === 'fiscal' ? prod.stockFiscal : prod.stockNoFiscal;
    if (movementType !== 'AJUSTE_ENTRADA' && sourceStock < qty) {
      res.status(409).json({ error: 'Inventario insuficiente para completar el movimiento.' });
      return;
    }
    const projectedFiscal = movementType === 'TRASLADO_A_FISCAL'
      ? prod.stockFiscal + qty
      : movementType === 'TRASLADO_A_NO_FISCAL'
        ? prod.stockFiscal - qty
        : inventoryBucket === 'fiscal'
          ? movementType === 'AJUSTE_ENTRADA' ? prod.stockFiscal + qty : prod.stockFiscal - qty
          : prod.stockFiscal;
    const projectedNoFiscal = movementType === 'TRASLADO_A_FISCAL'
      ? prod.stockNoFiscal - qty
      : movementType === 'TRASLADO_A_NO_FISCAL'
        ? prod.stockNoFiscal + qty
        : inventoryBucket === 'no_fiscal'
          ? movementType === 'AJUSTE_ENTRADA' ? prod.stockNoFiscal + qty : prod.stockNoFiscal - qty
          : prod.stockNoFiscal;
    if (![projectedFiscal, projectedNoFiscal].every((balance) =>
      Number.isFinite(balance) && balance >= 0 && balance <= 1000000000
    )) {
      res.status(409).json({ error: 'El movimiento excede el límite permitido o produciría un saldo de inventario inválido.' });
      return;
    }
    const result = withRollbackSnapshot(
      db,
      (snapshot) => { db = snapshot; },
      () => {
        const nowIso = new Date().toISOString();

        if (movementType === 'TRASLADO_A_FISCAL') {
      const prevNoFiscal = prod.stockNoFiscal;
      const prevFiscal = prod.stockFiscal;
      const actualMove = qty;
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
      const actualMove = qty;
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
          : Number((prev - qty).toFixed(4));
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
        return { product: prod, kardex: db.kardex.slice(0, 120) };
      },
    );
    res.json(result);
  });

  // Purchases (Libro de Compras + Stock & Kardex entry) - Admin only
  app.post('/api/purchases', requireAdmin, (req, res) => {
    const user = getRequestUser(req)!;
    const input = req.body as Partial<PurchaseRecord>;
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        typeof input.isFiscal !== 'boolean' || !Array.isArray(input.items) ||
        input.items.length === 0 || input.items.length > 500) {
      res.status(400).json({ error: 'Datos de compra inválidos o sin artículos.' });
      return;
    }
    const requiredText = ['invoiceNumber', 'controlNumber', 'supplierRif', 'supplierName'] as const;
    if (requiredText.some((key) => typeof input[key] !== 'string' || !input[key]!.trim())) {
      res.status(400).json({ error: 'Complete los datos del proveedor y del documento de compra.' });
      return;
    }
    const numericFields = ['exchangeRateUsed', 'exemptUsd', 'taxableBase16Usd', 'iva16Usd', 'ivaWithheldUsd', 'totalUsd', 'totalVes'] as const;
    if (numericFields.some((key) => !Number.isFinite(input[key]) || input[key]! < 0) ||
        !Number.isFinite(input.exchangeRateUsed) || input.exchangeRateUsed! <= 0) {
      res.status(400).json({ error: 'Los montos de la compra y la tasa deben ser válidos.' });
      return;
    }
    if (input.date !== undefined && (typeof input.date !== 'string' || !Number.isFinite(Date.parse(input.date)))) {
      res.status(400).json({ error: 'Fecha de compra inválida.' });
      return;
    }
    if (findDuplicatePurchaseDocument(db.purchases, {
      supplierRif: input.supplierRif!,
      invoiceNumber: input.invoiceNumber!,
      controlNumber: input.controlNumber!,
      isFiscal: input.isFiscal,
    })) {
      res.status(409).json({ error: 'Esta factura de compra ya fue registrada para el mismo proveedor. Verifique el número de factura y el número de control.' });
      return;
    }

    // Validate every line and resolve all products before changing stock: no partial purchases.
    const resolvedItems: { item: PurchaseRecord['items'][number]; product: Product }[] = [];
    for (const rawItem of input.items) {
      if (!rawItem || typeof rawItem.productId !== 'string' || !rawItem.productId ||
          !Number.isFinite(rawItem.quantity) || rawItem.quantity <= 0 ||
          !Number.isFinite(rawItem.unitCostUsd) || rawItem.unitCostUsd < 0 ||
          !['general_16', 'reduced_8', 'exempt_0'].includes(String(rawItem.taxType))) {
        res.status(400).json({ error: 'Uno de los artículos contiene datos inválidos.' });
        return;
      }
      const product = db.products.find((p) => p.id === rawItem.productId && p.active);
      if (!product) {
        res.status(400).json({ error: 'Uno de los productos no existe o está inactivo: ' + rawItem.productId });
        return;
      }
      if (rawItem.supplierProductCode !== undefined || rawItem.supplierAssociationId !== undefined) {
        if (typeof rawItem.supplierProductCode !== 'string' || !rawItem.supplierProductCode.trim() ||
            typeof rawItem.supplierAssociationId !== 'string' || !rawItem.supplierAssociationId.trim()) {
          res.status(400).json({ error: 'La referencia del proveedor debe incluir su asociación y código.' });
          return;
        }
        const association = (product.supplierAssociations || []).find((item) =>
          item.id === rawItem.supplierAssociationId && item.active
        );
        const supplierMatches = association && (
          association.supplierRif
            ? association.supplierRif.trim().toUpperCase() === String(input.supplierRif).trim().toUpperCase()
            : association.supplierName.trim().toLowerCase() === String(input.supplierName).trim().toLowerCase()
        );
        if (!association || !supplierMatches || association.supplierProductCode !== rawItem.supplierProductCode.trim()) {
          res.status(409).json({ error: 'La referencia seleccionada no corresponde al proveedor asociado a este producto.' });
          return;
        }
      }
      if (!areInventoryBalancesValid(product.stockFiscal, product.stockNoFiscal)) {
        res.status(409).json({ error: 'No se puede registrar la compra: las existencias actuales del producto contienen un saldo inválido. Corrija el inventario antes de continuar.' });
        return;
      }
      const projected = (input.isFiscal ? product.stockFiscal : product.stockNoFiscal) +
        resolvedItems.filter((entry) => entry.product.id === product.id).reduce((sum, entry) => sum + entry.item.quantity, 0) +
        rawItem.quantity;
      if (!Number.isFinite(projected) || projected < 0 || projected > 1000000000) {
        res.status(400).json({ error: 'La cantidad acumulada supera el límite permitido para ' + product.name + '.' });
        return;
      }
      resolvedItems.push({ item: rawItem, product });
    }

    const nowIso = new Date().toISOString();
    const purchase: PurchaseRecord = {
      ...(input as Omit<PurchaseRecord, 'id' | 'createdBy'>),
      id: `pur-${Date.now()}`,
      createdBy: user.name,
      items: resolvedItems.map(({ item, product }) => ({
        productId: product.id, sku: product.sku, name: product.name,
        quantity: item.quantity, unitCostUsd: item.unitCostUsd, taxType: item.taxType,
        supplierProductCode: item.supplierProductCode, supplierAssociationId: item.supplierAssociationId,
      })),
    };
    const result = withRollbackSnapshot(
      db,
      (snapshot) => { db = snapshot; },
      () => {
        const kardexEntries: KardexMovement[] = [];
        for (const { item, product } of resolvedItems) {
      const prevBal = input.isFiscal ? product.stockFiscal : product.stockNoFiscal;
      const newBal = Number((prevBal + item.quantity).toFixed(4));
      if (input.isFiscal) product.stockFiscal = newBal;
      else product.stockNoFiscal = newBal;
      product.costUsd = item.unitCostUsd;
      if (item.supplierAssociationId) {
        const supplierAssociation = (product.supplierAssociations || []).find((association) =>
          association.id === item.supplierAssociationId
        );
        if (supplierAssociation) {
          supplierAssociation.lastPurchaseCostUsd = item.unitCostUsd;
          supplierAssociation.lastUpdatedAt = nowIso;
        }
      }
      product.updatedAt = nowIso;
      kardexEntries.push({
        id: `kdx-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        date: purchase.date || nowIso, productId: product.id, productSku: product.sku,
        productName: product.name, inventoryBucket: input.isFiscal ? 'fiscal' : 'no_fiscal',
        type: input.isFiscal ? 'COMPRA_FISCAL' : 'COMPRA_NO_FISCAL',
        referenceDoc: `FAC-COMP ${purchase.invoiceNumber}`, qtyIn: item.quantity, qtyOut: 0,
        previousBalance: prevBal, newBalance: newBal, unitCostUsd: item.unitCostUsd,
        userId: user.id, userName: user.name, notes: purchase.supplierName,
      });
    }
        db.kardex.unshift(...kardexEntries);
        db.purchases.unshift(purchase);
        saveDatabase(db);
        return { purchase };
      },
    );
    res.json(result);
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
    if ([bcvUsd, bcvEur, referentialUsd].some((rate) =>
      typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0 || rate > 1000000000
    ) || !['BCV_USD', 'BCV_EUR', 'REFERENCIAL'].includes(activeRateSource)) {
      res.status(400).json({ error: 'Las tasas deben ser números positivos válidos y la fuente seleccionada debe ser reconocida.' });
      return;
    }
    const nowIso = new Date().toISOString();
    const roundedUsd = roundOfficial(bcvUsd, 2);
    const roundedEur = roundOfficial(bcvEur, 2);
    const roundedRef = roundOfficial(referentialUsd, 2);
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
      activeRateSource: db.rates.activeRateSource,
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
        activeRateSource: db.rates.activeRateSource,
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
    if (settings) {
      const percentageFields = ['ivaGeneralPercent', 'ivaReducedPercent', 'igtfPercent'] as const;
      for (const field of percentageFields) {
        const value = settings[field];
        if (value !== undefined &&
            (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100)) {
          res.status(400).json({ error: 'Los porcentajes de IVA e IGTF deben estar entre 0 y 100.' });
          return;
        }
      }
    }
    if (rubros !== undefined && !Array.isArray(rubros)) {
      res.status(400).json({ error: 'La configuración de rubros debe ser una lista válida.' });
      return;
    }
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

    const user = getRequestUser(req)!;
    const configuredPrinter = db.printers.find((printer) =>
      printer.connectionType === 'RED_IP' &&
      printer.portOrIp === rawHost &&
      Number(printer.tcpPort || 9100) === portNum
    );
    if (!configuredPrinter) {
      res.status(403).json({ ok: false, message: 'La impresión directa solo está permitida hacia impresoras de red registradas en el sistema.' });
      return;
    }
    if (user.role === 'cashier') {
      const assignedRegister = db.registers.find((register) =>
        register.id === user.assignedRegisterId &&
        register.printerId === configuredPrinter.id
      );
      if (!assignedRegister) {
        res.status(403).json({ ok: false, message: 'No tiene autorización para imprimir en esta impresora.' });
        return;
      }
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
    if (!u || typeof u.username !== 'string' || !u.username.trim() || typeof u.name !== 'string' || !u.name.trim()) { res.status(400).json({ error: 'Nombre y usuario son obligatorios.' }); return; }
    const idx = db.users.findIndex((x) => x.id === u.id);
    const existing = idx >= 0 ? db.users[idx] : undefined;
    const suppliedPin = typeof u.pin === 'string' ? u.pin.trim() : '';
    let securePin = existing?.pin || '';
    if (suppliedPin && !suppliedPin.startsWith('scrypt$')) {
      if (suppliedPin.length > 128) { res.status(400).json({ error: 'El PIN excede la longitud permitida.' }); return; }
      const salt = randomBytes(16).toString('hex');
      securePin = 'scrypt$' + salt + '$' + scryptSync(suppliedPin, salt, 64).toString('hex');
    }
    if (!securePin) { res.status(400).json({ error: 'Debe establecer un PIN para el usuario.' }); return; }
    if (existing) db.users[idx] = { ...existing, ...u, pin: securePin };
    else db.users.push({ ...u, pin: securePin, id: u.id || 'usr-' + Date.now(), createdAt: new Date().toISOString(), active: true });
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
    const distPath = path.resolve(process.env.ZENTALY_WEB_DIST_DIR || path.resolve(__dirname, 'dist'));
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  const PORT = Number(process.env.ZENTALY_PORT || 3000);
  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`ZENTALY POS server running on http://0.0.0.0:${PORT} (SQLite: ${SQLITE_DB_PATH})`);
  });
  const lanDiscovery = process.env.ZENTALY_DISABLE_LAN_DISCOVERY === 'true'
    ? null
    : startLanDiscovery({ port: PORT });

  stopServerHandler = () => new Promise((resolve) => {
    lanDiscovery?.close();
    server.close(() => {
      closeSqliteDatabase();
      resolve();
    });
  });

  const shutdown = () => {
    const forceExit = setTimeout(() => {
      closeSqliteDatabase();
      process.exit(0);
    }, 5000);
    forceExit.unref();
    void stopServer().finally(() => {
      clearTimeout(forceExit);
      process.exit(0);
    });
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
