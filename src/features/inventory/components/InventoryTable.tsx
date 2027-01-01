"use client";

import {
  AlertTriangle,
  ArrowDownUp,
  Barcode,
  Clock,
  History,
  Lock,
  Pencil,
  Scale,
  Tag,
  Trash2,
} from "lucide-react";
import type { StoreFeatureFlags } from "@/config/verticals";
import {
  calculateSurchargeOverGrossCost,
  formatCLP,
  formatSurchargeLabel,
} from "@/lib/currency";
import type { LocalProduct } from "@/lib/offline/db";
import type { InventoryDataState } from "../hooks/useInventoryData";

interface InventoryTableProps {
  data: InventoryDataState;
  features: StoreFeatureFlags;
  onEditProduct: (product: LocalProduct) => void;
}

export function InventoryTable({
  data,
  features,
  onEditProduct,
}: InventoryTableProps) {
  const {
    products,
    outboxSnapshot,
    filteredProducts,
    visibleProducts,
    setVisibleLimit,
    selectedIds,
    selectedProducts,
    allFilteredSelected,
    toggleSelectProduct,
    toggleSelectAllFiltered,
    clearSelection,
    togglingBulkId,
    handleToggleBulkMode,
    isOnline,
    isEffectivelyOffline,
    openStockModal,
    openKardexModal,
    openDeleteModal,
    setStandardizeModalOpen,
    setBulkPriceModalOpen,
  } = data;

  return (
    <>
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b-2 border-slate-200 bg-slate-100 text-xs font-extrabold uppercase tracking-wide text-slate-600">
                <th className="w-10 px-3 py-3 text-center">
                  <input
                    type="checkbox"
                    checked={allFilteredSelected}
                    onChange={toggleSelectAllFiltered}
                    aria-label="Seleccionar todos los productos visibles"
                    className="h-4 w-4 cursor-pointer rounded accent-emerald-600"
                  />
                </th>
                <th className="px-4 py-3">Código</th>
                <th className="px-4 py-3">Producto</th>
                <th className="px-4 py-3 text-right">Costo</th>
                <th className="px-4 py-3 text-right">Venta</th>
                <th className="px-4 py-3 text-right">Margen</th>
                <th className="px-4 py-3 text-center">Stock</th>
                <th className="px-4 py-3 text-right">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {products === undefined ? (
                <tr>
                  <td
                    colSpan={8}
                    className="px-4 py-10 text-center text-slate-500"
                  >
                    Cargando inventario local...
                  </td>
                </tr>
              ) : filteredProducts.length === 0 ? (
                <tr>
                  <td
                    colSpan={8}
                    className="px-4 py-10 text-center text-slate-500"
                  >
                    No hay productos que coincidan con el filtro actual.
                  </td>
                </tr>
              ) : (
                visibleProducts.map((product) => {
                  const isSelected = selectedIds.has(product.id);
                  const pricingMode = product.pricingMode ?? "margin";
                  const margin = calculateSurchargeOverGrossCost(
                    product.costNet,
                    product.salePriceGross
                  );
                  const pendingQty =
                    outboxSnapshot?.reservedByProduct.get(product.id) ?? 0;

                  let stockBadgeClass = "bg-emerald-100 text-emerald-800";
                  if (product.stock === 0) {
                    stockBadgeClass = "bg-red-100 text-red-700";
                  } else if (product.stock <= product.minStock) {
                    stockBadgeClass = "bg-amber-100 text-amber-900";
                  }

                  return (
                    <tr
                      key={product.id}
                      className={`hover:bg-slate-50/80 ${
                        isSelected
                          ? "bg-emerald-50/60"
                          : !product.isActive
                            ? "bg-slate-50 opacity-60"
                            : ""
                      }`}
                    >
                      <td className="px-3 py-3 text-center">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleSelectProduct(product.id)}
                          aria-label={`Seleccionar ${product.name}`}
                          className="h-4 w-4 cursor-pointer rounded accent-emerald-600"
                        />
                      </td>

                      <td className="px-4 py-3 font-mono text-xs text-slate-600">
                        {product.barcode ? (
                          <span className="inline-flex items-center gap-1">
                            <Barcode className="h-3.5 w-3.5 text-slate-400" />
                            {product.barcode}
                          </span>
                        ) : (
                          <span className="text-slate-400 italic">Granel</span>
                        )}
                      </td>

                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-1.5 font-bold text-slate-900">
                          <span>{product.name}</span>
                          {(product.id < 0 ||
                            product.isPendingSync ||
                            outboxSnapshot?.pendingInventoryProductIds.has(
                              product.id
                            )) && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-extrabold text-amber-900">
                              <Clock className="h-2.5 w-2.5" />
                              Pendiente sync
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                          {features.bulkWeight ? (
                            <button
                              type="button"
                              disabled={togglingBulkId === product.id}
                              onClick={() => void handleToggleBulkMode(product)}
                              title={
                                product.isBulk
                                  ? "Cambiar a Por Unidad"
                                  : "Cambiar a Por Kilo (kg)"
                              }
                              className={`inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-bold transition-colors disabled:opacity-50 ${
                                product.isBulk
                                  ? "bg-emerald-100 text-emerald-900 hover:bg-emerald-200"
                                  : "bg-slate-100 text-slate-600 hover:bg-slate-200 hover:text-slate-900"
                              }`}
                            >
                              {product.isBulk ? (
                                <>
                                  <Scale className="h-2.5 w-2.5" />
                                  Por Kilo
                                </>
                              ) : (
                                <>Unidad</>
                              )}
                            </button>
                          ) : product.isBulk ? (
                            <span className="inline-flex items-center gap-1 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-900">
                              <Scale className="h-2.5 w-2.5" />
                              Por Kilo
                            </span>
                          ) : null}
                          {pricingMode === "fixed_suggested" && (
                            <span className="inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                              <Lock className="h-2.5 w-2.5" />
                              Fijo
                            </span>
                          )}
                          {product.department && (
                            <span className="inline-flex items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                              {product.department}
                            </span>
                          )}
                          {!product.isActive && (
                            <span className="inline-block rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-bold uppercase text-slate-600">
                              Inactivo
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="px-4 py-3 text-right font-semibold text-slate-700 tabular-nums">
                        {formatCLP(product.costNet)}
                      </td>

                      <td className="px-4 py-3 text-right font-extrabold text-slate-950 tabular-nums">
                        {formatCLP(product.salePriceGross)}
                        {product.isBulk && (
                          <span className="ml-0.5 text-[11px] font-bold text-emerald-700">
                            /kg
                          </span>
                        )}
                      </td>

                      <td className="px-4 py-3 text-right tabular-nums">
                        <span
                          className={`inline-block rounded-lg px-2.5 py-1 text-xs font-extrabold ${
                            !margin.hasValidCost
                              ? "bg-amber-100 text-amber-900"
                              : margin.profit < 0
                                ? "bg-red-100 text-red-800"
                                : margin.surchargePercent < 15
                                  ? "bg-amber-100 text-amber-900"
                                  : "bg-emerald-100 text-emerald-900"
                          }`}
                        >
                          {formatSurchargeLabel(
                            product.costNet,
                            product.salePriceGross
                          )}
                        </span>
                      </td>

                      <td className="px-4 py-3 text-center">
                        {product.unlimitedStock ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-blue-100 px-3 py-0.5 text-xs font-black text-blue-800">
                            ∞ Ilimitado
                          </span>
                        ) : (
                          <div className="flex flex-col items-center gap-0.5">
                            <span
                              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-extrabold tabular-nums ${stockBadgeClass}`}
                            >
                              {product.stock <= product.minStock && (
                                <AlertTriangle className="h-3 w-3" />
                              )}
                              {product.stock}
                            </span>
                            {pendingQty > 0 && (
                              <span className="rounded bg-orange-100 px-1.5 py-0.5 text-[10px] font-bold text-orange-800">
                                -{pendingQty} offline
                              </span>
                            )}
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {!product.unlimitedStock && (
                            <button
                              type="button"
                              onClick={() => openStockModal(product)}
                              title={
                                isEffectivelyOffline
                                  ? "Ingresar o ajustar stock offline (se sincronizará al volver internet)"
                                  : "Ingresar mercadería o ajustar stock"
                              }
                              className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-emerald-50 px-2.5 py-1.5 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
                            >
                              <ArrowDownUp className="h-3.5 w-3.5" />
                              Stock
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => onEditProduct(product)}
                            title={
                              isEffectivelyOffline
                                ? "Editar producto offline (se sincronizará al volver internet)"
                                : "Editar ficha del producto"
                            }
                            className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            Editar
                          </button>

                          <button
                            type="button"
                            onClick={() => void openKardexModal(product)}
                            title="Ver historial de movimientos (Kardex)"
                            className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-100"
                          >
                            <History className="h-3.5 w-3.5" />
                          </button>

                          <button
                            type="button"
                            disabled={product.id > 0 && isEffectivelyOffline}
                            onClick={() => openDeleteModal([product])}
                            title={
                              product.id > 0 && isEffectivelyOffline
                                ? "Requiere conexión a internet para eliminar"
                                : "Eliminar producto (con doble confirmación)"
                            }
                            aria-label={`Eliminar ${product.name}`}
                            className="inline-flex cursor-pointer items-center justify-center rounded-lg border border-rose-200 bg-white px-2 py-1.5 text-xs font-semibold text-rose-600 hover:border-rose-300 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        {visibleProducts.length < filteredProducts.length && (
          <div className="flex flex-wrap items-center justify-center gap-3 border-t border-slate-200 bg-slate-50 px-4 py-3.5">
            <span className="text-xs font-semibold text-slate-600 tabular-nums">
              Mostrando {visibleProducts.length.toLocaleString("es-CL")} de{" "}
              {filteredProducts.length.toLocaleString("es-CL")} productos
            </span>
            <button
              type="button"
              onClick={() => setVisibleLimit((n) => n + 200)}
              className="cursor-pointer rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-extrabold text-slate-800 hover:bg-slate-100"
            >
              Cargar 200 más
            </button>
            <button
              type="button"
              onClick={() => setVisibleLimit(filteredProducts.length)}
              className="cursor-pointer rounded-xl bg-slate-900 px-4 py-2 text-xs font-extrabold text-white hover:bg-slate-800"
            >
              Mostrar todos ({filteredProducts.length.toLocaleString("es-CL")})
            </button>
          </div>
        )}
      </div>

      {/* Barra flotante inferior de Edición Masiva de Precios */}
      {selectedProducts.length > 0 && (
        <div className="fixed right-4 bottom-5 left-4 z-40 mx-auto flex max-w-2xl flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-700 bg-slate-950 px-5 py-3.5 text-white shadow-2xl">
          <div className="flex items-center gap-3">
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-emerald-500 text-sm font-black text-slate-950 tabular-nums">
              {selectedProducts.length}
            </span>
            <div className="text-sm">
              <div className="font-extrabold">
                {selectedProducts.length}{" "}
                {selectedProducts.length === 1
                  ? "producto seleccionado"
                  : "productos seleccionados"}
              </div>
              <button
                type="button"
                onClick={clearSelection}
                className="cursor-pointer text-xs text-slate-400 hover:text-white hover:underline"
              >
                Limpiar selección
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {features.aiCatalogTools && (
              <button
                type="button"
                disabled={!isOnline}
                onClick={() => setStandardizeModalOpen(true)}
                title={
                  isOnline
                    ? "Estandarizar los nombres de los productos seleccionados con Gemini 4 Hydrogen"
                    : "Requiere conexión a internet"
                }
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-indigo-400/50 bg-indigo-500/20 px-4 py-2.5 text-sm font-extrabold text-indigo-200 hover:bg-indigo-500/30 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span aria-hidden="true">✨</span>
                <span>Ordenar Nombres</span>
              </button>
            )}

            <button
              type="button"
              disabled={!isOnline}
              onClick={() => setBulkPriceModalOpen(true)}
              title={
                isOnline
                  ? "Cambiar precio de todos los productos seleccionados en una transacción"
                  : "Requiere conexión a internet"
              }
              className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-emerald-500 px-5 py-2.5 text-sm font-black text-slate-950 shadow-sm hover:bg-emerald-400 disabled:cursor-not-allowed disabled:bg-slate-700 disabled:text-slate-400"
            >
              <Tag className="h-4 w-4" />
              Cambiar Precio en Lote
            </button>

            <button
              type="button"
              disabled={
                selectedProducts.some((p) => p.id > 0) && isEffectivelyOffline
              }
              onClick={() => openDeleteModal(selectedProducts)}
              title="Eliminar todos los productos seleccionados (con doble confirmación)"
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-rose-400/50 bg-rose-600 px-4 py-2.5 text-sm font-black text-white shadow-sm hover:bg-rose-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Trash2 className="h-4 w-4" />
              Eliminar seleccionados
            </button>
          </div>
        </div>
      )}
    </>
  );
}
