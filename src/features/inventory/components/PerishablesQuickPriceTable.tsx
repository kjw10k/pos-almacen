"use client";

import { Loader2, Pencil, Save, Scale } from "lucide-react";
import { formatCLP } from "@/lib/currency";
import type { LocalProduct } from "@/lib/offline/db";
import type { InventoryDataState } from "../hooks/useInventoryData";
import { parseIntField } from "../utils/inventory-utils";

interface PerishablesQuickPriceTableProps {
  data: InventoryDataState;
  onEditProduct: (product: LocalProduct) => void;
}

export function PerishablesQuickPriceTable({
  data,
  onEditProduct,
}: PerishablesQuickPriceTableProps) {
  const {
    products,
    perishableProducts,
    quickPriceEdits,
    setQuickPriceEdits,
    quickBulkEdits,
    dirtyQuickPriceChanges,
    hasInvalidQuickPrice,
    savingQuickPrices,
    togglingBulkId,
    discardQuickPriceEdits,
    handleToggleBulkMode,
    handleSaveQuickPrices,
  } = data;

  return (
    <div className="overflow-hidden rounded-2xl border-2 border-emerald-200 bg-white shadow-2xs">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-emerald-200 bg-emerald-50/80 px-5 py-4">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-black text-emerald-950">
            <span aria-hidden="true">🥬</span>
            Lista Rápida de Precios — Granel y Perecibles
          </h2>
          <p className="mt-0.5 text-xs font-medium text-emerald-900/80">
            Edita los precios del día (feria, panadería, cecinas) en línea y
            guarda todos los cambios con un solo clic. Todos tienen Stock
            Ilimitado (∞).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {dirtyQuickPriceChanges.length > 0 && (
            <button
              type="button"
              disabled={savingQuickPrices}
              onClick={discardQuickPriceEdits}
              className="cursor-pointer rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-100"
            >
              Descartar ({dirtyQuickPriceChanges.length})
            </button>
          )}
          <button
            type="button"
            disabled={
              savingQuickPrices ||
              dirtyQuickPriceChanges.length === 0 ||
              hasInvalidQuickPrice
            }
            onClick={() => void handleSaveQuickPrices()}
            className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-black text-white shadow-sm hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600"
          >
            {savingQuickPrices ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Save className="h-4 w-4" />
            )}
            {savingQuickPrices
              ? "Guardando precios..."
              : dirtyQuickPriceChanges.length > 0
                ? `Guardar Todos los Cambios (${dirtyQuickPriceChanges.length})`
                : "Guardar Todos los Cambios"}
          </button>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-xs font-extrabold uppercase tracking-wide text-slate-600">
              <th className="px-4 py-3">Producto Perecible / Granel</th>
              <th className="px-4 py-3 text-center">Modalidad Venta</th>
              <th className="px-4 py-3 text-center">Stock</th>
              <th className="px-4 py-3 text-right">Precio Actual</th>
              <th className="w-52 px-4 py-3 text-right">
                Nuevo Precio Venta ($ CLP)
              </th>
              <th className="px-4 py-3 text-right">Ficha</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {products === undefined ? (
              <tr>
                <td
                  colSpan={6}
                  className="px-4 py-10 text-center text-slate-500"
                >
                  Cargando productos perecibles...
                </td>
              </tr>
            ) : perishableProducts.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-6 py-12 text-center">
                  <div className="mx-auto max-w-md space-y-2">
                    <p className="text-base font-extrabold text-slate-800">
                      Aún no tienes productos en modo Stock Ilimitado
                    </p>
                    <p className="text-xs text-slate-500">
                      Al importar tu CSV de eleventa, el pan, frutas, verduras,
                      carnes, quesos y huevos aparecerán aquí automáticamente.
                      También puedes crear uno con{" "}
                      <strong>Nuevo Producto</strong> o editar cualquier
                      producto y activar <strong>∞ Stock Ilimitado</strong>.
                    </p>
                  </div>
                </td>
              </tr>
            ) : (
              perishableProducts.map((product) => {
                const editedPriceStr =
                  quickPriceEdits[product.id] ?? String(product.salePriceGross);
                const editedPrice = parseIntField(editedPriceStr);
                const editedIsBulk =
                  quickBulkEdits[product.id] ?? Boolean(product.isBulk);
                const priceDiff = editedPrice - product.salePriceGross;
                const isDirty =
                  priceDiff !== 0 || editedIsBulk !== Boolean(product.isBulk);

                return (
                  <tr
                    key={product.id}
                    className={`transition-colors ${
                      isDirty ? "bg-emerald-50/70" : "hover:bg-slate-50/80"
                    }`}
                  >
                    <td className="px-4 py-3">
                      <div className="font-bold text-slate-900">
                        {product.name}
                      </div>
                      {product.barcode && (
                        <div className="font-mono text-[11px] text-slate-400">
                          {product.barcode}
                        </div>
                      )}
                    </td>

                    <td className="px-4 py-3 text-center">
                      <button
                        type="button"
                        disabled={togglingBulkId === product.id}
                        onClick={() => void handleToggleBulkMode(product)}
                        title="Haz clic para cambiar inmediatamente entre Por Kilo (kg) y Por Unidad"
                        className={`inline-flex cursor-pointer items-center gap-1 rounded-full px-3 py-1 text-xs font-extrabold transition-colors disabled:opacity-50 ${
                          Boolean(product.isBulk)
                            ? "bg-emerald-100 text-emerald-900 hover:bg-emerald-200"
                            : "bg-amber-100 text-amber-950 hover:bg-amber-200"
                        }`}
                      >
                        {togglingBulkId === product.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : Boolean(product.isBulk) ? (
                          <>
                            <Scale className="h-3.5 w-3.5" />
                            Por Kilo (kg)
                          </>
                        ) : (
                          <>1u Por Unidad</>
                        )}
                      </button>
                    </td>

                    <td className="px-4 py-3 text-center">
                      <span className="inline-flex items-center gap-1 rounded-full bg-blue-100 px-3 py-0.5 text-xs font-black text-blue-800">
                        ∞ Ilimitado
                      </span>
                    </td>

                    <td className="px-4 py-3 text-right font-semibold text-slate-600 tabular-nums">
                      {formatCLP(product.salePriceGross)}
                      <span className="ml-0.5 text-[11px] text-slate-400">
                        {editedIsBulk ? "/kg" : " c/u"}
                      </span>
                    </td>

                    <td className="px-4 py-2.5 text-right">
                      <div className="flex items-center justify-end gap-2">
                        {priceDiff !== 0 && (
                          <span
                            className={`rounded-md px-1.5 py-0.5 text-[11px] font-black tabular-nums ${
                              priceDiff > 0
                                ? "bg-emerald-100 text-emerald-800"
                                : "bg-rose-100 text-rose-800"
                            }`}
                          >
                            {priceDiff > 0
                              ? `+${formatCLP(priceDiff)}`
                              : `-${formatCLP(Math.abs(priceDiff))}`}
                          </span>
                        )}
                        <div className="relative w-32">
                          <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-xs font-bold text-slate-400">
                            $
                          </span>
                          <input
                            type="text"
                            inputMode="numeric"
                            aria-label={`Nuevo precio para ${product.name}`}
                            value={editedPriceStr}
                            onChange={(e) => {
                              const cleaned = e.target.value.replace(
                                /[^\d]/g,
                                ""
                              );
                              setQuickPriceEdits((prev) => ({
                                ...prev,
                                [product.id]: cleaned,
                              }));
                            }}
                            className={`w-full rounded-xl border-2 py-2 pr-3 pl-7 text-right text-base font-black tabular-nums focus:outline-none ${
                              editedPrice < 1
                                ? "border-red-400 bg-red-50 text-red-800"
                                : isDirty
                                  ? "border-emerald-500 bg-white text-emerald-950"
                                  : "border-slate-300 bg-white text-slate-900 focus:border-emerald-600"
                            }`}
                          />
                        </div>
                      </div>
                    </td>

                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => onEditProduct(product)}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        Editar
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {dirtyQuickPriceChanges.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-emerald-200 bg-emerald-50 px-5 py-3">
          <span className="text-xs font-extrabold text-emerald-950">
            Tienes {dirtyQuickPriceChanges.length}{" "}
            {dirtyQuickPriceChanges.length === 1
              ? "cambio pendiente"
              : "cambios pendientes"}{" "}
            por guardar.
          </span>
          <button
            type="button"
            disabled={savingQuickPrices || hasInvalidQuickPrice}
            onClick={() => void handleSaveQuickPrices()}
            className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-black text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50"
          >
            {savingQuickPrices ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Save className="h-4 w-4" />
            )}
            Guardar Todos los Cambios ({dirtyQuickPriceChanges.length})
          </button>
        </div>
      )}
    </div>
  );
}
