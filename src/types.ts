export type UserRole = 'admin' | 'cashier';

export interface UserAccount {
  id: string;
  name: string;
  username: string;
  pin: string;
  role: UserRole;
  assignedRegisterId?: string;
  active: boolean;
  createdAt: string;
}

export interface ProductUnitOption {
  code: string;        // e.g. 'MTR', 'ROLLO', 'UND', 'CAJA', 'KG', 'GAL'
  label: string;       // e.g. 'Metro', 'Rollo (100m)'
  factor: number;      // multiplier relative to base unit (e.g. 1 for MTR, 100 for ROLLO)
  priceUsd: number;    // unit price in USD for this presentation
}

export type DynamicFieldType = 'text' | 'number' | 'select' | 'date' | 'boolean';

export interface RubroDynamicField {
  key: string;
  label: string;
  type: DynamicFieldType;
  required: boolean;
  placeholder?: string;
  options?: string[]; // for 'select'
  categories?: string[]; // when set, show the field only for these product categories
}

export interface RubroTemplate {
  id: string;
  name: string;
  description: string;
  categories: string[];
  defaultUnitCode: string;
  fields: RubroDynamicField[];
}

export type TaxRateType = 'general_16' | 'reduced_8' | 'exempt_0';

export interface ProductSupplierAssociation {
  id: string;
  supplierName: string;
  supplierRif?: string;
  supplierProductCode: string;
  supplierBarcode?: string;
  catalogReference?: string;
  brand?: string;
  referenceCost?: number;
  currency?: 'USD' | 'VES' | 'EUR';
  purchaseUnit?: string;
  minimumPurchaseQuantity?: number;
  leadTimeDays?: number;
  lastPurchaseCostUsd?: number;
  lastUpdatedAt?: string;
  preferred?: boolean;
  active: boolean;
  notes?: string;
}

export interface Product {
  id: string;
  sku: string;
  barcode: string;
  name: string;
  category: string;
  baseUnit: string;           // e.g. 'MTR', 'UND', 'KG', 'GAL'
  packUnitLabel?: string;     // e.g. 'ROLLO (100m)', 'TIRA (6m)'
  packFactor?: number;
  unitOptions: ProductUnitOption[];
  costUsd: number;
  priceUsd: number;
  taxType: TaxRateType;       // IVA 16%, 8%, or Exento
  stockFiscal: number;
  stockNoFiscal: number;
  minStock: number;
  rubroId: string;
  customAttributes: Record<string, string | number | boolean>;
  supplierAssociations?: ProductSupplierAssociation[];
  supplierSearchCodes?: string[]; // minimized lookup-only references exposed to cashier POS
  active: boolean;
  updatedAt: string;
}

export type KardexMovementType =
  | 'COMPRA_FISCAL'
  | 'COMPRA_NO_FISCAL'
  | 'VENTA_FISCAL'
  | 'VENTA_NO_FISCAL'
  | 'AJUSTE_ENTRADA'
  | 'AJUSTE_SALIDA'
  | 'TRASLADO_A_FISCAL'
  | 'TRASLADO_A_NO_FISCAL'
  | 'AUTOCONSUMO'
  | 'RETIRO'
  | 'DEVOLUCION';

export interface KardexMovement {
  id: string;
  date: string;
  productId: string;
  productSku: string;
  productName: string;
  inventoryBucket: 'fiscal' | 'no_fiscal';
  type: KardexMovementType;
  referenceDoc: string;
  qtyIn: number;
  qtyOut: number;
  previousBalance: number;
  newBalance: number;
  unitCostUsd: number;
  userId: string;
  userName: string;
  registerId?: string;
  notes?: string;
}

export type ClientTier = 'Detal' | 'Contratista' | 'Mayorista' | 'VIP';

export interface Client {
  id: string;
  rifOrCedula: string; // e.g. V-14.892.301 or J-40123456-7
  name: string;
  tier: ClientTier;
  discountPercent: number;
  phone: string;
  address: string;
  email?: string;
  creditLimitUsd: number;
  balanceUsd: number; // positive = receivable (debe), negative = credit in favor
  balanceVes: number;
  createdAt: string;
  paymentHistory?: ClientPaymentRecord[];
}

export interface ClientPaymentRecord {
  id: string;
  date: string;
  amountUsd: number;
  userId: string;
  userName: string;
  role: 'admin' | 'cashier';
  origin: 'CAJA_EFECTIVO' | 'REGISTRO_ADMINISTRATIVO';
  registerId?: string;
  sessionId?: string;
}

export type PaymentMethodCode =
  | 'EFECTIVO_USD'
  | 'EFECTIVO_BS'
  | 'PUNTO_DEBITO'
  | 'BIOPAGO'
  | 'TRANSFERENCIA_BS'
  | 'ZELLE_USD'
  | 'CASHEA_USD'
  | 'PAGO_MOVIL_TRANSF'
  | 'MIXTO'
  | 'CREDITO';

export interface PaymentBreakdown {
  efectivoUsd: number;
  efectivoBs: number;
  puntoDebitoBs: number;
  biopagoBs: number;
  transferenciaBs: number;
  pagoMovilBs: number;
  zelleUsd: number;
  casheaUsd: number;
  creditoUsd: number;
}

export interface SaleLineItem {
  productId: string;
  sku: string;
  name: string;
  unitCode: string;
  unitLabel: string;
  packLabel?: string;
  factor: number;
  quantity: number;       // quantity in selected unit
  baseQuantity: number;   // quantity * factor deducted from stock
  unitPriceUsd: number;
  discountPercent: number;
  taxType: TaxRateType;
  subtotalUsd: number;
  taxUsd: number;
  totalUsd: number;
}

export type DocumentKind = 'FACTURA_FISCAL' | 'NOTA_ENTREGA_NO_FISCAL' | 'NOTA_CREDITO' | 'COTIZACION';

export interface SaleRecord {
  id: string;
  documentKind: DocumentKind;
  invoiceNumber: string;      // e.g. F-00001245 or NE-00000312
  controlNumber: string;      // SENIAT N° Control e.g. 00-00001245 (or N/A for non-fiscal)
  fiscalPrinterSerial?: string;
  zReportNumber?: string;
  date: string;
  registerId: string;
  sessionId?: string; // originating cash session; retained for offline sync and later refund audit
  registerName: string;
  cashierId: string;
  cashierName: string;
  clientId: string;
  clientRif: string;
  clientName: string;
  exchangeRateUsed: number;   // BCV Bs/$
  eurRateUsed?: number;
  items: SaleLineItem[];
  subtotalUsd: number;
  discountUsd: number;
  exemptBaseUsd: number;
  taxableBase16Usd: number;
  taxableBase8Usd: number;
  iva16Usd: number;
  iva8Usd: number;
  igtf3Usd: number;           // 3% IGTF on foreign currency cash payments
  totalUsd: number;
  totalVes: number;
  paymentMethod: PaymentMethodCode;
  paymentBreakdown: PaymentBreakdown;
  amountReceivedUsd: number;
  changeUsd: number;
  amountReceivedBs?: number;
  changeBs?: number;
  isFiscal: boolean;
  offlineCreated?: boolean;
  syncedAt?: string;
  status: 'COMPLETADA' | 'ANULADA' | 'SUSPENDIDA';
  voidedAt?: string;
  voidedBy?: string;
  voidedByName?: string;
  refundStatus?: 'PENDIENTE' | 'COMPLETADO' | 'NO_APLICA';
  refundBreakdown?: PaymentBreakdown;
  refundedAt?: string;
  refundedBy?: string;
  refundedByName?: string;
  notes?: string;
}

export type PurchasePaymentTerms = 'CONTADO' | 'CREDITO' | 'MIXTO';

export type PurchasePaymentMethod =
  | 'EFECTIVO_USD'
  | 'EFECTIVO_BS'
  | 'TRANSFERENCIA_BS'
  | 'PAGO_MOVIL_BS'
  | 'ZELLE_USD'
  | 'PUNTO_DEBITO_BS'
  | 'DIVISAS_EUR'
  | 'OTRO';

export interface PurchaseRecord {
  id: string;
  date: string;
  invoiceNumber: string;
  controlNumber: string;
  supplierRif: string;
  supplierName: string;
  isFiscal: boolean;
  exchangeRateUsed: number;
  exemptUsd: number;
  taxableBase16Usd: number;
  iva16Usd: number;
  ivaWithheldUsd: number; // Retención IVA 75% o 100%
  taxableBaseUsd?: number; // Base imponible general (0%, 8%, 16%, 31%)
  ivaRatePercent?: 0 | 8 | 16 | 31;
  ivaAmountUsd?: number;
  paymentTerms?: PurchasePaymentTerms;
  paymentMethod?: PurchasePaymentMethod;
  creditDays?: number;
  dueDate?: string;
  totalPaidUsd?: number;
  totalPaidVes?: number;
  accountsPayableUsd?: number; // Total CxP USD
  accountsPayableVes?: number; // Total CxP Bs.
  totalUsd: number;
  totalVes: number;
  items: {
    productId: string;
    sku: string;
    name: string;
    quantity: number;
    unitCostUsd: number;
    taxType: TaxRateType;
    supplierProductCode?: string;
    supplierAssociationId?: string;
  }[];
  createdBy: string;
}

export interface CashRegister {
  id: string;
  code: string;         // e.g. 'CAJA 01', 'CAJA 02', 'CAJA 03'
  name: string;
  printerId: string;
  status: 'ABIERTA' | 'CERRADA';
  currentCashierId?: string;
  currentCashierName?: string;
  openedAt?: string;
  openingUsd: number;
  openingBs: number;
  currentSessionId?: string;
}

export interface RegisterSession {
  id: string;
  registerId: string;
  registerCode: string;
  cashierId: string;
  cashierName: string;
  openedAt: string;
  closedAt?: string;
  openingUsd: number;
  openingBs: number;
  expectedUsd: number;
  expectedBs: number;
  countedUsd?: number;
  countedBs?: number;
  differenceUsd?: number;
  differenceBs?: number;
  salesCount: number;
  totalSalesUsd: number;
  totalFiscalUsd: number;
  totalNoFiscalUsd: number;
  byMethod: {
    efectivoUsd: number;
    efectivoBs: number;
    puntoDebitoBs: number;
    biopagoBs: number;
    transferenciaBs: number;
    pagoMovilBs: number;
    zelleUsd: number;
    casheaUsd: number;
    creditoUsd: number;
  };
  status: 'ABIERTA' | 'CERRADA';
  notes?: string;
}

export interface ZReport {
  id: string;
  zNumber: string;            // e.g. 'Z-0042'
  registerId: string;
  registerCode: string;
  printerModel: string;
  printerSerial: string;
  issuedAt: string;
  issuedBy: string;
  firstInvoice: string;
  lastInvoice: string;
  invoicesCount: number;
  creditNotesCount: number;
  exemptSalesBs: number;
  taxableBase16Bs: number;
  iva16Bs: number;
  taxableBase8Bs?: number;
  iva8Bs?: number;
  igtf3Bs: number;
  totalSalesBs: number;
  totalSalesUsd: number;
  exchangeRateUsed: number;
}

export interface ExchangeRatesState {
  bcvUsd: number;
  bcvEur: number;
  referentialUsd: number;
  activeRateSource: 'BCV_USD' | 'BCV_EUR' | 'REFERENCIAL';
  updatedAt: string;
  updatedBy: string;
  rawBcvUsd?: number;
  rawBcvEur?: number;
  effectiveDate?: string;
  apiSourceUrl?: string;
  history: {
    date: string;
    bcvUsd: number;
    bcvEur: number;
    referentialUsd: number;
    source: string;
    activeRateSource?: 'BCV_USD' | 'BCV_EUR' | 'REFERENCIAL';
  }[];
}

export type PrinterProtocol = 'TFHKA' | 'HASAR' | 'EPSON_FISCAL' | 'BEMATECH' | 'ESCPOS';

export type PrinterBrand =
  | 'BIXOLON_SRP812'
  | 'BIXOLON_SRP350'
  | 'THE_FACTORY_HKA80'
  | 'HASAR_250F'
  | 'BEMATECH_MP4000'
  | 'EPSON_TMU220F'
  | 'ACLAS_PP7F3'
  | 'PNP_PF220'
  | 'ROCCIA_RC8002'
  | 'XPRINTER_XP58IIH'
  | 'GENERICA_TERMICA_80MM'
  | 'GENERICA_TERMICA_58MM';

export interface PrinterConfig {
  id: string;
  name: string;
  brand: PrinterBrand;
  brandLabel: string;
  isFiscal: boolean;
  serialNumber: string;      // e.g. Z1B8014923 (for SENIAT fiscal printers)
  connectionType: 'USB_SERIAL' | 'RED_IP' | 'VIRTUAL_DRIVER';
  portOrIp: string;
  baudRate: number;
  parity?: 'none' | 'even' | 'odd';
  tcpPort?: number;
  protocol?: PrinterProtocol;
  paperWidthMm: 80 | 58;
  printableWidthMm?: number;
  columnsPerLine?: number;
  hasAutoCutter?: boolean;
  codepage?: 'WPC1252' | 'PC850' | 'ASCII';
  feedLinesAfter?: number;
  status: 'LISTA' | 'DESCONECTADA' | 'SIN_PAPEL';
  autoSerialDetected?: boolean;
  lastTestMessage?: string;
  lastTestedAt?: string;
}

export interface BusinessSettings {
  companyName: string;
  companyRif: string;
  companyAddress: string;
  companyPhone: string;
  activeRubroId: string;
  ivaGeneralPercent: number;
  ivaReducedPercent: number;
  igtfPercent: number;
  nextInvoiceSeq: number;
  nextControlSeq: number;
  nextNoFiscalSeq: number;
  nextZSeq: number;
  art177Checklist: {
    rifVisibleInStore: boolean;
    fiscalPrinterAuthorized: boolean;
    dailyZReportArchive: boolean;
    booksUpdatedMonthly: boolean;
    digitalBackup10Years: boolean;
    igtfPerceptionConfigured: boolean;
  };
}

export interface CashMovement {
  id: string;
  registerId: string;
  registerCode: string;
  sessionId?: string;
  saleId?: string;
  date: string;
  type: 'INGRESO_EFECTIVO' | 'RETIRO_BOVEDA' | 'GASTO_CAJA_CHICA' | 'DEVOLUCION_CLIENTE';
  currency: 'USD' | 'VES';
  amount: number;
  reason: string;
  userId: string;
  userName: string;
}

export interface AppBootstrapData {
  settings: BusinessSettings;
  rubros: RubroTemplate[];
  rates: ExchangeRatesState;
  printers: PrinterConfig[];
  registers: CashRegister[];
  sessions: RegisterSession[];
  users: UserAccount[];
  products: Product[];
  clients: Client[];
  sales: SaleRecord[];
  purchases: PurchaseRecord[];
  kardex: KardexMovement[];
  zReports: ZReport[];
  cashMovements: CashMovement[];
}
