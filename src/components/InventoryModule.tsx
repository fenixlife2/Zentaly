import { useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  Calculator,
  Download,
  History,
  Package,
  Plus,
  Printer,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ExchangeRatesState,
  KardexMovement,
  Product,
  ProductSupplierAssociation,
  RubroTemplate,
  TaxRateType,
} from '../types.ts';
import { exportCsvForAccountant, formatBs, formatDateTime, formatUsd } from '../utils/formatters.ts';
import { BarcodeSvg } from './BarcodeSvg.tsx';
import { ProductCalculatorPanel } from './ProductCalculatorPanel.tsx';

interface InventoryModuleProps {
  products: Product[];
  kardex: KardexMovement[];
  activeRubro: RubroTemplate;
  rates: ExchangeRatesState;
  onSaveProduct: (product: Partial<Product>) => Promise<Product>;
  onDeleteProduct: (productId: string) => Promise<void>;
  onMoveInventory: (payload: {
    productId: string;
    movementType: 'AJUSTE_ENTRADA' | 'AJUSTE_SALIDA' | 'TRASLADO_A_FISCAL' | 'TRASLADO_A_NO_FISCAL' | 'AUTOCONSUMO' | 'RETIRO';
    inventoryBucket: 'fiscal' | 'no_fiscal';
    quantity: number;
    referenceDoc: string;
    notes?: string;
  }) => Promise<void>;
}

export function InventoryModule({
  products,
  kardex,
  activeRubro,
  rates,
  onSaveProduct,
  onDeleteProduct,
  onMoveInventory,
}: InventoryModuleProps) {
  const [subTab, setSubTab] = useState<'CATALOG' | 'KARDEX'>('CATALOG');
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [kardexProductId, setKardexProductId] = useState<string>('ALL');
  const [kardexBucketFilter, setKardexBucketFilter] = useState<'ALL' | 'fiscal' | 'no_fiscal'>('ALL');
  const [kardexTypeFilter, setKardexTypeFilter] = useState<string>('ALL');
  const [barcodeLabelProduct, setBarcodeLabelProduct] = useState<Product | null>(null);

  // Product Form Modal (Dynamic by activeRubro)
  const [showProductForm, setShowProductForm] = useState(false);
  const [showCalculator, setShowCalculator] = useState(true);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [sku, setSku] = useState('');
  const [barcode, setBarcode] = useState('');
  const [name, setName] = useState('');
  const [category, setCategory] = useState(activeRubro.categories[0] || 'General');
  const [baseUnit, setBaseUnit] = useState(activeRubro.defaultUnitCode || 'UND');
  const [packUnitLabel, setPackUnitLabel] = useState('');
  const [packFactor, setPackFactor] = useState('1');
  const [packPriceUsd, setPackPriceUsd] = useState('');
  const [costUsd, setCostUsd] = useState('');
  const [priceUsd, setPriceUsd] = useState('');
  const [taxType, setTaxType] = useState<TaxRateType>('general_16');
  const [stockFiscal, setStockFiscal] = useState('0');
  const [stockNoFiscal, setStockNoFiscal] = useState('0');
  const [minStock, setMinStock] = useState('10');
  const [customAttrs, setCustomAttrs] = useState<Record<string, string | number | boolean>>({});
  const [formTab, setFormTab] = useState<'GENERAL' | 'PROVEEDORES'>('GENERAL');
  const [supplierAssociations, setSupplierAssociations] = useState<ProductSupplierAssociation[]>([]);

  // Movement / Transfer Modal
  const [moveProduct, setMoveProduct] = useState<Product | null>(null);
  const [moveType, setMoveType] = useState<'AJUSTE_ENTRADA' | 'AJUSTE_SALIDA' | 'TRASLADO_A_FISCAL' | 'TRASLADO_A_NO_FISCAL' | 'AUTOCONSUMO' | 'RETIRO'>('TRASLADO_A_FISCAL');
  const [moveBucket, setMoveBucket] = useState<'fiscal' | 'no_fiscal'>('fiscal');
  const [moveQty, setMoveQty] = useState('10');
  const [moveRef, setMoveRef] = useState('MOV-INT-01');
  const [moveNotes, setMoveNotes] = useState('');

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (categoryFilter !== 'ALL' && p.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        p.sku.toLowerCase().includes(q) ||
        p.barcode.toLowerCase().includes(q) ||
        p.name.toLowerCase().includes(q) ||
      (p.supplierAssociations || []).some((a) => (a.supplierName + ' ' + (a.supplierRif || '') + ' ' + a.supplierProductCode + ' ' + (a.supplierBarcode || '')).toLowerCase().includes(q))
      );
    });
  }, [products, search, categoryFilter]);

  const filteredKardex = useMemo(() => {
    return kardex.filter((k) => {
      if (kardexProductId !== 'ALL' && k.productId !== kardexProductId) return false;
      if (kardexBucketFilter !== 'ALL' && k.inventoryBucket !== kardexBucketFilter) return false;
      if (kardexTypeFilter !== 'ALL' && !k.type.includes(kardexTypeFilter)) return false;
      return true;
    });
  }, [kardex, kardexProductId, kardexBucketFilter, kardexTypeFilter]);

  const inventoryTotals = useMemo(() => {
    let fiscalValueUsd = 0;
    let noFiscalValueUsd = 0;
    for (const p of products) {
      fiscalValueUsd += p.stockFiscal * p.costUsd;
      noFiscalValueUsd += p.stockNoFiscal * p.costUsd;
    }
    return { fiscalValueUsd, noFiscalValueUsd, totalUsd: fiscalValueUsd + noFiscalValueUsd };
  }, [products]);

  const openNewProductForm = () => {
    setEditingId(null);
    const randSku = String(Math.floor(100000 + Math.random() * 899999));
    setSku(randSku);
    setBarcode(`759${randSku}0018`);
    setName('');
    setCategory(activeRubro.categories[0] || 'General');
    setBaseUnit(activeRubro.defaultUnitCode || 'UND');
    setPackUnitLabel('');
    setPackFactor('1');
    setPackPriceUsd('');
    setCostUsd('');
    setPriceUsd('');
    setTaxType('general_16');
    setStockFiscal('0');
    setStockNoFiscal('0');
    setMinStock('10');
    setCustomAttrs({});
    setSupplierAssociations([]);
    setFormTab('GENERAL');
    setShowProductForm(true);
  };

  const openEditProductForm = (p: Product) => {
    setEditingId(p.id);
    setSku(p.sku);
    setBarcode(p.barcode);
    setName(p.name);
    setCategory(p.category);
    setBaseUnit(p.baseUnit);
    setPackUnitLabel(p.packUnitLabel || '');
    setPackFactor(String(p.packFactor || 1));
    setPackPriceUsd(p.unitOptions[1] ? String(p.unitOptions[1].priceUsd) : '');
    setCostUsd(String(p.costUsd));
    setPriceUsd(String(p.priceUsd));
    setTaxType(p.taxType);
    setStockFiscal(String(p.stockFiscal));
    setStockNoFiscal(String(p.stockNoFiscal));
    setMinStock(String(p.minStock));
    setCustomAttrs(p.customAttributes || {});
    setSupplierAssociations(p.supplierAssociations || []);
    setFormTab('GENERAL');
    setShowProductForm(true);
  };

  const handleSaveProductForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sku.trim() || !barcode.trim() || !name.trim() || !category.trim() || !baseUnit.trim() ||
        costUsd.trim() === '' || priceUsd.trim() === '' ||
        !Number.isFinite(Number(costUsd)) || Number(costUsd) < 0 ||
        !Number.isFinite(Number(priceUsd)) || Number(priceUsd) < 0 ||
        !Number.isFinite(Number(minStock)) || Number(minStock) < 0 ||
        !Number.isFinite(Number(stockFiscal)) || Number(stockFiscal) < 0 || Number(stockFiscal) > 1000000000 ||
        !Number.isFinite(Number(stockNoFiscal)) || Number(stockNoFiscal) < 0 || Number(stockNoFiscal) > 1000000000 ||
        !Number.isFinite(Number(packFactor)) || Number(packFactor) <= 0) {
      window.alert('Complete los datos generales obligatorios y verifique costo y precio.');
      setFormTab('GENERAL');
      return;
    }
    const missingDynamic = activeRubro.fields
      .filter((field) => (!field.categories || field.categories.includes(category)) && field.required)
      .some((field) => customAttrs[field.key] === undefined || customAttrs[field.key] === null || customAttrs[field.key] === '');
    if (missingDynamic) {
      window.alert('Complete los campos obligatorios correspondientes a la categoría seleccionada.');
      setFormTab('GENERAL');
      return;
    }
    if (supplierAssociations.some((a) => !a.supplierName.trim() || !a.supplierProductCode.trim())) {
      window.alert('Complete el nombre del proveedor y su código de producto en cada asociación, o elimine la fila incompleta.');
      setFormTab('PROVEEDORES');
      return;
    }
    const supplierKeys = supplierAssociations.map((a) => (a.supplierRif || a.supplierName).trim().toLowerCase());
    if (new Set(supplierKeys).size !== supplierKeys.length) {
      window.alert('Cada proveedor debe aparecer una sola vez por producto.');
      setFormTab('PROVEEDORES');
      return;
    }
    const pUsd = Number(priceUsd || 0);
    const factorNum = Number(packFactor || 1);
    const unitOptions: Product['unitOptions'] = [
      { code: baseUnit.toUpperCase(), label: baseUnit.toUpperCase(), factor: 1, priceUsd: pUsd },
    ];
    if (packUnitLabel.trim() && factorNum > 1) {
      unitOptions.push({
        code: packUnitLabel.split(' ')[0].toUpperCase(),
        label: packUnitLabel.trim(),
        factor: factorNum,
        priceUsd: Number(packPriceUsd || pUsd * factorNum),
      });
    }

    await onSaveProduct({
      id: editingId || undefined,
      sku: sku.trim(),
      barcode: barcode.trim(),
      name: name.trim(),
      category,
      baseUnit: baseUnit.toUpperCase(),
      packUnitLabel: packUnitLabel.trim() || undefined,
      packFactor: factorNum > 1 ? factorNum : undefined,
      unitOptions,
      costUsd: Number(costUsd || 0),
      priceUsd: pUsd,
      taxType,
      stockFiscal: Number(stockFiscal || 0),
      stockNoFiscal: Number(stockNoFiscal || 0),
      minStock: Number(minStock || 0),
      rubroId: activeRubro.id,
      customAttributes: customAttrs,
      supplierAssociations,
      active: true,
    });
    setShowProductForm(false);
  };

  const handleSubmitMovement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!moveProduct) return;
    await onMoveInventory({
      productId: moveProduct.id,
      movementType: moveType,
      inventoryBucket: moveBucket,
      quantity: Number(moveQty || 0),
      referenceDoc: moveRef.trim(),
      notes: moveNotes.trim(),
    });
    setMoveProduct(null);
  };

  const handleExportKardexCsv = () => {
    exportCsvForAccountant(
      `kardex_movimientos_${new Date().toISOString().slice(0, 10)}.csv`,
      ['Fecha', 'SKU', 'Producto', 'Inventario', 'Tipo Movimiento', 'Documento', 'Entrada', 'Salida', 'Saldo Ant.', 'Saldo Nuevo', 'Costo USD', 'Usuario'],
      filteredKardex.map((k) => [
        formatDateTime(k.date),
        k.productSku,
        k.productName,
        k.inventoryBucket === 'fiscal' ? 'FISCAL' : 'NO FISCAL',
        k.type,
        k.referenceDoc,
        k.qtyIn,
        k.qtyOut,
        k.previousBalance,
        k.newBalance,
        k.unitCostUsd.toFixed(2),
        k.userName,
      ]),
    );
  };

  return (
    <div className="w-full p-3 sm:p-4 lg:p-5 2xl:p-6 max-w-[2400px] mx-auto space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">
            Maestro de Productos, Inventario Dual y Kardex
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Rubro activo: <strong className="text-slate-800">{activeRubro.name}</strong> · Control separado de Stock Fiscal y Stock No Fiscal.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center bg-slate-200/70 p-0.5 rounded-lg border border-slate-300">
            <button
              type="button"
              onClick={() => setSubTab('CATALOG')}
              className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors flex items-center gap-1.5 whitespace-nowrap ${
                subTab === 'CATALOG' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              <Package className="w-3.5 h-3.5" />
              <span>Productos e Inventario Dual</span>
            </button>
            <button
              type="button"
              onClick={() => setSubTab('KARDEX')}
              className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors flex items-center gap-1.5 whitespace-nowrap ${
                subTab === 'KARDEX' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              <History className="w-3.5 h-3.5" />
              <span>Kardex y Movimientos</span>
            </button>
          </div>

          <button
            type="button"
            onClick={openNewProductForm}
            className="px-4 py-2 bg-[#EA580C] hover:bg-[#C2410C] text-white text-xs font-semibold rounded-lg flex items-center gap-1.5 whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>Nuevo Producto ({activeRubro.name.split(' ')[0]})</span>
          </button>
        </div>
      </div>

      {/* Dual Inventory Valuation Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Valor Costo Stock Fiscal</div>
          <div className="font-mono-num text-xl font-bold text-slate-900 mt-1">{formatUsd(inventoryTotals.fiscalValueUsd)}</div>
          <div className="font-mono-num text-xs text-slate-500">{formatBs(inventoryTotals.fiscalValueUsd * rates.bcvUsd)}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Valor Costo Stock No Fiscal</div>
          <div className="font-mono-num text-xl font-bold text-[#EA580C] mt-1">{formatUsd(inventoryTotals.noFiscalValueUsd)}</div>
          <div className="font-mono-num text-xs text-slate-500">{formatBs(inventoryTotals.noFiscalValueUsd * rates.bcvUsd)}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Valor Total Inventario Dual</div>
          <div className="font-mono-num text-xl font-bold text-[#1E293B] mt-1">{formatUsd(inventoryTotals.totalUsd)}</div>
          <div className="text-xs text-slate-500">{products.length} SKUs activos</div>
        </div>
      </div>

      {subTab === 'CATALOG' ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="relative flex-1 min-w-[260px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar por SKU, código de barras o descripción..."
                className="w-full pl-9 pr-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
            </div>

            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="px-3 py-2 text-xs border border-slate-300 rounded-lg font-medium"
            >
              <option value="ALL">Todas las Categorías</option>
              {Array.from(new Set(products.map((p) => p.category))).map((cat) => (
                <option key={cat} value={cat}>{cat}</option>
              ))}
            </select>

            <button
              type="button"
              onClick={() =>
                exportCsvForAccountant(
                  `catalogo_inventario_${new Date().toISOString().slice(0, 10)}.csv`,
                  ['SKU', 'Código Barras', 'Producto', 'Categoría', 'Unidad', 'Costo USD', 'PVP USD', 'PVP Bs', 'Stock Fiscal', 'Stock No Fiscal'],
                  filteredProducts.map((p) => [
                    p.sku,
                    p.barcode,
                    p.name,
                    p.category,
                    p.baseUnit,
                    p.costUsd.toFixed(2),
                    p.priceUsd.toFixed(2),
                    (p.priceUsd * rates.bcvUsd).toFixed(2),
                    p.stockFiscal,
                    p.stockNoFiscal,
                  ]),
                )
              }
              className="px-3 py-2 bg-[#1E293B] text-white text-xs font-semibold rounded-lg flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Exportar Catálogo</span>
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-500 uppercase">
                  <th className="py-3 px-4">SKU / Código Barras</th>
                  <th className="py-3 px-3">Producto y Atributos ({activeRubro.name.split(' ')[0]})</th>
                  <th className="py-3 px-3 text-right">Costo / PVP ($)</th>
                  <th className="py-3 px-3 text-right">Stock Fiscal</th>
                  <th className="py-3 px-3 text-right">Stock No Fiscal</th>
                  <th className="py-3 px-4 text-right">Operaciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredProducts.map((p) => {
                  const totalStock = p.stockFiscal + p.stockNoFiscal;
                  const isLow = totalStock <= p.minStock;
                  return (
                    <tr key={p.id} className="hover:bg-slate-50">
                      <td className="py-3 px-4 align-middle">
                        <div className="font-mono-num font-bold text-slate-900 mb-1">{p.sku}</div>
                        <BarcodeSvg code={p.barcode} height={24} />
                      </td>
                      <td className="py-3 px-3 align-middle">
                        <div className="font-semibold text-slate-900 text-sm">{p.name}</div>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          {p.category} · Unidad: {p.baseUnit} {p.packUnitLabel ? `/ ${p.packUnitLabel}` : ''} ·{' '}
                          {p.taxType === 'exempt_0' ? 'Exento IVA' : p.taxType === 'reduced_8' ? 'IVA 8%' : 'IVA 16%'}
                        </div>
                        {Object.keys(p.customAttributes || {}).length > 0 && (
                          <div className="text-[11px] text-slate-600 mt-1">
                            {Object.entries(p.customAttributes)
                              .filter(([, val]) => val !== '' && val !== false)
                              .map(([k, val]) => `${k}: ${String(val)}`)
                              .join(' · ')}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right align-middle font-mono-num">
                        <div className="text-slate-500 text-[11px]">C: {formatUsd(p.costUsd)}</div>
                        <div className="font-bold text-slate-900 text-sm">{formatUsd(p.priceUsd)}</div>
                        <div className="text-[10px] text-slate-500">{formatBs(p.priceUsd * rates.bcvUsd)}</div>
                      </td>
                      <td className="py-3 px-3 text-right align-middle font-mono-num">
                        <span className={`font-bold text-sm ${isLow ? 'text-amber-700' : 'text-slate-900'}`}>
                          {p.stockFiscal}
                        </span>
                        <span className="text-[11px] text-slate-500 block">{p.baseUnit}</span>
                      </td>
                      <td className="py-3 px-3 text-right align-middle font-mono-num">
                        <span className="font-bold text-sm text-[#EA580C]">{p.stockNoFiscal}</span>
                        <span className="text-[11px] text-slate-500 block">{p.baseUnit}</span>
                      </td>
                      <td className="py-3 px-4 text-right align-middle whitespace-nowrap space-x-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setMoveProduct(p);
                            setMoveType('TRASLADO_A_FISCAL');
                            setMoveQty('5');
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 rounded-lg hover:bg-slate-100 text-slate-700 font-medium"
                        >
                          <ArrowLeftRight className="w-3 h-3" />
                          <span>Mover / Traslado</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setKardexProductId(p.id);
                            setSubTab('KARDEX');
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 rounded-lg hover:bg-slate-100 text-slate-700 font-medium"
                        >
                          <History className="w-3 h-3" />
                          <span>Kardex</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setBarcodeLabelProduct(p)}
                          className="inline-flex items-center gap-1 px-2 py-1.5 border border-slate-300 rounded-lg hover:bg-slate-100 text-slate-700 font-medium"
                          title="Imprimir etiqueta con código de barras"
                        >
                          <Printer className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditProductForm(p)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-slate-900 text-white rounded-lg hover:bg-slate-800 font-medium"
                        >
                          <SlidersHorizontal className="w-3 h-3" />
                          <span>Editar</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteProduct(p.id)}
                          className="inline-flex items-center gap-1 px-2 py-1.5 border border-red-200 text-red-700 rounded-lg hover:bg-red-50"
                          title="Desactivar producto"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={kardexProductId}
                onChange={(e) => setKardexProductId(e.target.value)}
                className="px-3 py-2 text-xs border border-slate-300 rounded-lg font-medium max-w-xs"
              >
                <option value="ALL">Kardex General (Todos los Productos)</option>
                {products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.sku} — {p.name}
                  </option>
                ))}
              </select>
              <select
                value={kardexBucketFilter}
                onChange={(e) => setKardexBucketFilter(e.target.value as 'ALL' | 'fiscal' | 'no_fiscal')}
                className="px-3 py-2 text-xs border border-slate-300 rounded-lg font-medium"
              >
                <option value="ALL">Ambos Inventarios</option>
                <option value="fiscal">Solo Inventario Fiscal</option>
                <option value="no_fiscal">Solo Inventario No Fiscal</option>
              </select>
              <select
                value={kardexTypeFilter}
                onChange={(e) => setKardexTypeFilter(e.target.value)}
                className="px-3 py-2 text-xs border border-slate-300 rounded-lg font-medium"
              >
                <option value="ALL">Todos los Movimientos</option>
                <option value="COMPRA">Compras / Entradas</option>
                <option value="VENTA">Ventas / Salidas</option>
                <option value="TRASLADO">Traslados Fiscal ↔ No Fiscal</option>
                <option value="AJUSTE">Ajustes Manuales</option>
                <option value="DEVOLUCION">Devoluciones / NC</option>
              </select>
            </div>
            <button
              type="button"
              onClick={handleExportKardexCsv}
              className="px-3.5 py-2 bg-[#1E293B] text-white text-xs font-semibold rounded-lg flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Exportar Kardex CSV</span>
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-500 uppercase">
                  <th className="py-3 px-4">Fecha / Hora</th>
                  <th className="py-3 px-3">Producto</th>
                  <th className="py-3 px-3">Almacén</th>
                  <th className="py-3 px-3">Movimiento / Doc.</th>
                  <th className="py-3 px-3 text-right">Entrada</th>
                  <th className="py-3 px-3 text-right">Salida</th>
                  <th className="py-3 px-3 text-right">Saldo Ant.</th>
                  <th className="py-3 px-3 text-right">Saldo Nuevo</th>
                  <th className="py-3 px-4">Usuario</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredKardex.map((k) => (
                  <tr key={k.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4 font-mono-num text-[11px] text-slate-600 whitespace-nowrap">
                      {formatDateTime(k.date)}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-medium text-slate-900">{k.productName}</div>
                      <div className="font-mono-num text-[10px] text-slate-500">SKU: {k.productSku}</div>
                    </td>
                    <td className="py-2.5 px-3">
                      <span className={`font-semibold ${k.inventoryBucket === 'fiscal' ? 'text-slate-900' : 'text-[#EA580C]'}`}>
                        {k.inventoryBucket === 'fiscal' ? 'Fiscal' : 'No Fiscal'}
                      </span>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-slate-800">{k.type.replace(/_/g, ' ')}</div>
                      <div className="font-mono-num text-[11px] text-slate-500">{k.referenceDoc}</div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono-num font-semibold text-emerald-700">
                      {k.qtyIn > 0 ? `+${k.qtyIn}` : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono-num font-semibold text-red-700">
                      {k.qtyOut > 0 ? `-${k.qtyOut}` : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono-num text-slate-500">{k.previousBalance}</td>
                    <td className="py-2.5 px-3 text-right font-mono-num font-bold text-slate-900">{k.newBalance}</td>
                    <td className="py-2.5 px-4 text-slate-600">{k.userName}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Dynamic Product Form Modal with Integrated Calculator */}
      {showProductForm && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-2 sm:p-4">
          <form
            noValidate
            onSubmit={handleSaveProductForm}
            className={`bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-h-[94vh] flex flex-col overflow-hidden transition-all ${
              showCalculator ? 'max-w-6xl' : 'max-w-3xl'
            }`}
          >
            <div className="px-4 sm:px-5 py-3 bg-[#1E293B] text-white flex flex-wrap items-center justify-between gap-2 shrink-0">
              <h3 className="text-sm font-semibold">
                {editingId ? 'Editar Producto' : 'Registrar Nuevo Producto'} — Formulario Dinámico ({activeRubro.name})
              </h3>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowCalculator((v) => !v)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                    showCalculator
                      ? 'bg-[#EA580C] text-white hover:bg-[#C2410C]'
                      : 'bg-slate-700 text-slate-100 hover:bg-slate-600'
                  }`}
                >
                  <Calculator className="w-3.5 h-3.5" />
                  <span>{showCalculator ? 'Ocultar Calculadora' : 'Abrir Calculadora'}</span>
                </button>
                <button type="button" onClick={() => setShowProductForm(false)} className="p-1 text-slate-300 hover:text-white">
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="overflow-y-auto flex-1 p-4 sm:p-5">
              <div className="flex flex-wrap gap-2 mb-4 border-b border-slate-200 pb-3">
                <button type="button" onClick={() => setFormTab('GENERAL')} className={"px-3 py-2 rounded-lg text-xs font-semibold " + (formTab === 'GENERAL' ? 'bg-slate-800 text-white' : 'bg-slate-100 text-slate-700')}>Datos del producto</button>
                <button type="button" onClick={() => setFormTab('PROVEEDORES')} className={"px-3 py-2 rounded-lg text-xs font-semibold " + (formTab === 'PROVEEDORES' ? 'bg-slate-800 text-white' : 'bg-slate-100 text-slate-700')}>Proveedores Asociados al producto ({supplierAssociations.length})</button>
              </div>
              <div hidden={formTab !== 'GENERAL'} className={`grid grid-cols-1 gap-5 ${showCalculator ? 'lg:grid-cols-12' : ''}`}>
                <div className={`space-y-5 text-xs ${showCalculator ? 'lg:col-span-8' : ''}`}>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Código Interno / SKU *</label>
                      <input type="text" required value={sku} onChange={(e) => setSku(e.target.value)} className="w-full px-3 py-2 font-mono-num border border-slate-300 rounded-lg" />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Código de Barras (EAN/UPC) *</label>
                      <input type="text" required value={barcode} onChange={(e) => setBarcode(e.target.value)} className="w-full px-3 py-2 font-mono-num border border-slate-300 rounded-lg" />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Categoría *</label>
                      <select value={category} onChange={(e) => setCategory(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-lg">
                        {activeRubro.categories.map((c) => (
                          <option key={c} value={c}>{c}</option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Descripción Comercial del Producto *</label>
                    <input
                      type="text"
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Ej: Acetaminofén 500mg Caja x 20 / Taladro Percutor 1/2"
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                    />
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4">
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="font-semibold text-slate-700">Costo Unit. (USD)</label>
                        <button
                          type="button"
                          onClick={() => setShowCalculator(true)}
                          className="text-[10px] font-bold text-[#EA580C] hover:underline flex items-center gap-0.5"
                          title="Usar calculadora de costos y margen"
                        >
                          <Calculator className="w-3 h-3" />
                          <span>Calc.</span>
                        </button>
                      </div>
                      <input type="number" step="0.01" required value={costUsd} onChange={(e) => setCostUsd(e.target.value)} className="w-full px-3 py-2 font-mono-num border border-slate-300 rounded-lg" />
                    </div>
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="font-semibold text-slate-700">Precio PVP (USD)</label>
                        {costUsd && priceUsd && Number(costUsd) > 0 && (
                          <span className="text-[10px] font-mono-num font-bold text-emerald-700">
                            +{(((Number(priceUsd) - Number(costUsd)) / Number(costUsd)) * 100).toFixed(0)}%
                          </span>
                        )}
                      </div>
                      <input type="number" step="0.01" required value={priceUsd} onChange={(e) => setPriceUsd(e.target.value)} className="w-full px-3 py-2 font-mono-num border border-slate-300 rounded-lg" />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Alícuota IVA SENIAT</label>
                      <select value={taxType} onChange={(e) => setTaxType(e.target.value as TaxRateType)} className="w-full px-3 py-2 border border-slate-300 rounded-lg">
                        <option value="general_16">General (16%)</option>
                        <option value="reduced_8">Reducida (8%)</option>
                        <option value="exempt_0">Exento (0%)</option>
                      </select>
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Stock Mínimo</label>
                      <input type="number" step="any" value={minStock} onChange={(e) => setMinStock(e.target.value)} className="w-full px-3 py-2 font-mono-num border border-slate-300 rounded-lg" />
                    </div>
                  </div>

                  {/* Dual Inventory & Unit Conversion */}
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 bg-slate-50 p-3.5 rounded-lg border border-slate-200">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Unidad Base</label>
                      <input type="text" value={baseUnit} onChange={(e) => setBaseUnit(e.target.value)} placeholder="UND, MTR, KG" className="w-full px-2.5 py-1.5 font-mono-num border border-slate-300 rounded bg-white" />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Empaque / Formato</label>
                      <input type="text" value={packUnitLabel} onChange={(e) => setPackUnitLabel(e.target.value)} placeholder="CAJA (25u)" className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white" />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Factor</label>
                      <input type="number" step="any" value={packFactor} onChange={(e) => setPackFactor(e.target.value)} className="w-full px-2.5 py-1.5 font-mono-num border border-slate-300 rounded bg-white" />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Precio Empaque ($)</label>
                      <input type="number" step="0.01" value={packPriceUsd} onChange={(e) => setPackPriceUsd(e.target.value)} placeholder="Auto" className="w-full px-2.5 py-1.5 font-mono-num border border-slate-300 rounded bg-white" />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-900 mb-1">Stock Fiscal</label>
                      <input type="number" step="any" value={stockFiscal} onChange={(e) => setStockFiscal(e.target.value)} className="w-full px-2.5 py-1.5 font-mono-num border border-slate-300 rounded bg-white" />
                    </div>
                    <div>
                      <label className="block font-semibold text-[#EA580C] mb-1">Stock No Fiscal</label>
                      <input type="number" step="any" value={stockNoFiscal} onChange={(e) => setStockNoFiscal(e.target.value)} className="w-full px-2.5 py-1.5 font-mono-num border border-slate-300 rounded bg-white" />
                    </div>
                  </div>

              {/* Dynamic Rubro-Specific Fields */}
              <div className="border-t border-slate-200 pt-4">
                <h4 className="font-bold text-slate-800 uppercase tracking-wide mb-3">
                  Campos Dinámicos del Rubro: {activeRubro.name}
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {activeRubro.fields.filter((field) => !field.categories || field.categories.includes(category)).map((field) => {
                    const val = customAttrs[field.key];
                    return (
                      <div key={field.key}>
                        <label className="block font-semibold text-slate-700 mb-1">
                          {field.label} {field.required && '*'}
                        </label>
                        {field.type === 'select' ? (
                          <select
                            required={field.required}
                            value={String(val ?? '')}
                            onChange={(e) => setCustomAttrs({ ...customAttrs, [field.key]: e.target.value })}
                            className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                          >
                            <option value="">Seleccione...</option>
                            {(field.options || []).map((opt) => (
                              <option key={opt} value={opt}>{opt}</option>
                            ))}
                          </select>
                        ) : field.type === 'boolean' ? (
                          <label className="inline-flex items-center gap-2 py-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={Boolean(val)}
                              onChange={(e) => setCustomAttrs({ ...customAttrs, [field.key]: e.target.checked })}
                            />
                            <span className="text-slate-700">Sí / Aplica</span>
                          </label>
                        ) : (
                          <input
                            type={field.type}
                            required={field.required}
                            value={String(val || '')}
                            placeholder={field.placeholder}
                            onChange={(e) => setCustomAttrs({ ...customAttrs, [field.key]: e.target.value })}
                            className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
                </div>

                {showCalculator && (
                  <div className="lg:col-span-4 lg:border-l lg:border-slate-200 lg:pl-4">
                    <ProductCalculatorPanel
                      exchangeRate={rates.bcvUsd}
                      taxType={taxType}
                      currentCostUsd={costUsd}
                      currentPriceUsd={priceUsd}
                      packFactor={Number(packFactor || 1)}
                      onApplyCost={(v) => setCostUsd(v)}
                      onApplyPrice={(v) => setPriceUsd(v)}
                      onApplyPackPrice={(v) => setPackPriceUsd(v)}
                      onApplyStock={(v) => setStockFiscal(v)}
                      onClose={() => setShowCalculator(false)}
                    />
                  </div>
                )}
              </div>
            </div>

              <div hidden={formTab !== "PROVEEDORES"} className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div><h4 className="font-bold text-slate-800">Proveedores Asociados al producto</h4><p className="text-xs text-slate-500 mt-1">Un mismo producto interno puede tener referencias, códigos y costos distintos según cada proveedor.</p></div>
                  <button type="button" onClick={() => setSupplierAssociations((prev) => [...prev, { id: "sup-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7), supplierName: "", supplierProductCode: "", currency: "USD", active: true, preferred: prev.length === 0 }])} className="px-3 py-2 rounded-lg bg-[#EA580C] text-white text-xs font-semibold">+ Asociar proveedor</button>
                </div>
                {supplierAssociations.length === 0 ? <div className="border border-dashed border-slate-300 rounded-lg p-8 text-center text-sm text-slate-500">Este producto todavía no tiene proveedores asociados.</div> : supplierAssociations.map((association, index) => (
                  <section key={association.id} className="border border-slate-200 rounded-xl p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2"><strong className="text-sm text-slate-800">Proveedor {index + 1}</strong><button type="button" onClick={() => setSupplierAssociations((prev) => prev.filter((a) => a.id !== association.id))} className="text-xs text-red-600 hover:underline">Eliminar asociación</button></div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                      {([["supplierName","Nombre del proveedor"],["supplierRif","RIF / Identificación"],["supplierProductCode","Código del producto según proveedor"],["supplierBarcode","Código de barras del proveedor"],["catalogReference","Referencia de catálogo"],["brand","Marca suministrada"],["purchaseUnit","Unidad / presentación de compra"],["minimumPurchaseQuantity","Cantidad mínima de compra"],["leadTimeDays","Tiempo de entrega (días)"],["referenceCost","Costo de referencia"],["lastPurchaseCostUsd","Último costo de compra (USD)"]] as const).map(([key,label]) => (
                        <label key={key} className="block text-xs font-semibold text-slate-700">{label}<input type={["minimumPurchaseQuantity","leadTimeDays","referenceCost","lastPurchaseCostUsd"].includes(key) ? "number" : "text"} min={["minimumPurchaseQuantity","leadTimeDays","referenceCost","lastPurchaseCostUsd"].includes(key) ? "0" : undefined} step="any" value={String(association[key] ?? "")} onChange={(e) => setSupplierAssociations((prev) => prev.map((a) => a.id === association.id ? { ...a, [key]: ["minimumPurchaseQuantity","leadTimeDays","costUsd","lastPurchaseCostUsd"].includes(key) ? (e.target.value === "" ? undefined : Number(e.target.value)) : e.target.value } : a))} className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-lg font-normal" /></label>
                      ))}
                      <label className="block text-xs font-semibold text-slate-700">Moneda del costo<select value={association.currency || "USD"} onChange={(e) => setSupplierAssociations((prev) => prev.map((a) => a.id === association.id ? { ...a, currency: e.target.value as ProductSupplierAssociation["currency"] } : a))} className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-lg font-normal"><option value="USD">USD</option><option value="VES">Bolívares</option><option value="EUR">EUR</option></select></label>
                      <label className="block text-xs font-semibold text-slate-700 sm:col-span-2">Observaciones<input type="text" value={association.notes || ""} onChange={(e) => setSupplierAssociations((prev) => prev.map((a) => a.id === association.id ? { ...a, notes: e.target.value } : a))} className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-lg font-normal" /></label>
                    </div>
                    <div className="flex flex-wrap gap-5 text-xs"><label className="flex items-center gap-2"><input type="checkbox" checked={Boolean(association.preferred)} disabled={!association.active} onChange={(e) => setSupplierAssociations((prev) => prev.map((a) => ({ ...a, preferred: a.id === association.id ? e.target.checked : (e.target.checked ? false : a.preferred) })))} /> Proveedor preferido</label><label className="flex items-center gap-2"><input type="checkbox" checked={association.active} onChange={(e) => setSupplierAssociations((prev) => prev.map((a) => a.id === association.id ? { ...a, active: e.target.checked, preferred: e.target.checked ? a.preferred : false } : a))} /> Asociación activa</label></div>
                  </section>
                ))}
              </div>
            <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex justify-end gap-2 shrink-0">
              <button type="button" onClick={() => setShowProductForm(false)} className="px-4 py-2 text-xs font-medium text-slate-600 border border-slate-300 rounded-lg">
                Cancelar
              </button>
              <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-lg">
                Guardar Producto
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Inventory Movement / Dual Transfer Modal */}
      {moveProduct && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <form onSubmit={handleSubmitMovement} className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-md p-5 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">Movimiento de Inventario Dual</h3>
              <button type="button" onClick={() => setMoveProduct(null)}><X className="w-4 h-4 text-slate-400" /></button>
            </div>
            <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
              <div className="font-bold text-slate-900">{moveProduct.name}</div>
              <div className="font-mono-num text-slate-600 mt-1">
                Stock Fiscal: <strong>{moveProduct.stockFiscal}</strong> · Stock No Fiscal: <strong>{moveProduct.stockNoFiscal}</strong>
              </div>
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">Tipo de Operación</label>
              <select
                value={moveType}
                onChange={(e) => setMoveType(e.target.value as typeof moveType)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              >
                <option value="TRASLADO_A_FISCAL">Traslado: No Fiscal → Fiscal</option>
                <option value="TRASLADO_A_NO_FISCAL">Traslado: Fiscal → No Fiscal</option>
                <option value="AJUSTE_ENTRADA">Ajuste Entrada (+)</option>
                <option value="AJUSTE_SALIDA">Ajuste Salida (-)</option>
                <option value="AUTOCONSUMO">Autoconsumo Art. 177 (-)</option>
                <option value="RETIRO">Retiro de Inventario Art. 177 (-)</option>
              </select>
            </div>

            {(moveType === 'AJUSTE_ENTRADA' ||
              moveType === 'AJUSTE_SALIDA' ||
              moveType === 'AUTOCONSUMO' ||
              moveType === 'RETIRO') && (
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Almacén Destino</label>
                <select
                  value={moveBucket}
                  onChange={(e) => setMoveBucket(e.target.value as 'fiscal' | 'no_fiscal')}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                >
                  <option value="fiscal">Inventario Fiscal</option>
                  <option value="no_fiscal">Inventario No Fiscal</option>
                </select>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Cantidad ({moveProduct.baseUnit})</label>
                <input type="number" step="any" min="0.01" required value={moveQty} onChange={(e) => setMoveQty(e.target.value)} className="w-full px-3 py-2 font-mono-num border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Documento Ref.</label>
                <input type="text" required value={moveRef} onChange={(e) => setMoveRef(e.target.value)} className="w-full px-3 py-2 font-mono-num border border-slate-300 rounded-lg" />
              </div>
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">Motivo / Nota</label>
              <input type="text" value={moveNotes} onChange={(e) => setMoveNotes(e.target.value)} placeholder="Ej: Conteo físico mensual" className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setMoveProduct(null)} className="px-4 py-2 border border-slate-300 rounded-lg">Cancelar</button>
              <button type="submit" className="px-4 py-2 bg-[#EA580C] text-white font-semibold rounded-lg">Registrar en Kardex</button>
            </div>
          </form>
        </div>
      )}

      {/* Printable Barcode Label Modal */}
      {barcodeLabelProduct && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-sm p-5 space-y-4">
            <div className="flex justify-between items-center border-b border-slate-200 pb-2">
              <h3 className="text-sm font-bold text-slate-900">Etiqueta Código de Barras</h3>
              <button type="button" onClick={() => setBarcodeLabelProduct(null)}><X className="w-4 h-4 text-slate-400" /></button>
            </div>
            <div id="printable-receipt" className="border border-dashed border-slate-400 rounded-lg p-4 text-center space-y-2 bg-white">
              <div className="text-xs font-bold text-slate-900 line-clamp-2">{barcodeLabelProduct.name}</div>
              <div className="flex justify-center">
                <BarcodeSvg code={barcodeLabelProduct.barcode} height={44} />
              </div>
              <div className="font-mono-num text-sm font-bold text-slate-900">
                {formatUsd(barcodeLabelProduct.priceUsd)} <span className="text-xs font-normal text-slate-600">({formatBs(barcodeLabelProduct.priceUsd * rates.bcvUsd)})</span>
              </div>
              <div className="font-mono-num text-[10px] text-slate-500">SKU: {barcodeLabelProduct.sku} · {barcodeLabelProduct.category}</div>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setBarcodeLabelProduct(null)} className="px-4 py-2 text-xs border border-slate-300 rounded-lg">Cerrar</button>
              <button type="button" onClick={() => window.print()} className="px-4 py-2 text-xs font-semibold bg-[#EA580C] text-white rounded-lg flex items-center gap-1.5">
                <Printer className="w-3.5 h-3.5" />
                <span>Imprimir Etiqueta</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
