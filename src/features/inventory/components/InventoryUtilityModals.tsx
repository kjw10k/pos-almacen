"use client";

import { AlertTriangle, Loader2, Trash2, X } from "lucide-react";
import { formatCLP, formatDateTimeCL } from "@/lib/currency";
import type { InventoryDataState } from "../hooks/useInventoryData";
import { MOVEMENT_TYPE_LABELS } from "../types";

interface InventoryUtilityModalsProps {
  data: InventoryDataState;
}

export function InventoryUtilityModals({ data }: InventoryUtilityModalsProps) {
  const {
    isOnline,
    kpis,
    stockModalProduct,
    stockMode,
    setStockMode,
    stockQty,
    setStockQty,
    stockNewCostNet,
    setStockNewCostNet,
    stockNote,
    setStockNote,
    stockError,
    stockSaving,
    previewQty,
    previewStockAfter,
    closeStockModal,
    handleStockSubmit,
    kardexProduct,
    kardexMovements,
    kardexLoading,
    kardexError,
    closeKardexModal,
    deleteTargets,
    deleteCheckboxChecked,
    setDeleteCheckboxChecked,
    deletingProducts,
    deleteError,
    closeDeleteModal,
    handleConfirmDelete,
    clearModalOpen,
    clearCheckboxChecked,
    setClearCheckboxChecked,
    clearWordInput,
    setClearWordInput,
    clearingInventory,
    clearError,
    closeClearInventoryModal,
    handleConfirmClearInventory,
  } = data;

  return (
    <>
      {/* MODAL 2: Entrada / Ajuste Transaccional de Stock */}
      {stockModalProduct && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[1px]">
          <div className="w-full max-w-md rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <h2 className="text-base font-extrabold text-slate-900">
                  Entrada / Ajuste de Stock
                </h2>
                <p className="text-xs font-medium text-slate-500">
                  {stockModalProduct.name}
                </p>
              </div>
              <button
                type="button"
                onClick={closeStockModal}
                className="cursor-pointer rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleStockSubmit} className="space-y-4 p-5">
              {stockError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">
                  {stockError}
                </div>
              )}

              {/* Selector Entrada (+) vs Merma/Ajuste (-) */}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setStockMode("entry")}
                  className={`cursor-pointer rounded-xl border-2 py-2.5 text-xs font-extrabold transition-colors ${
                    stockMode === "entry"
                      ? "border-emerald-600 bg-emerald-50 text-emerald-800"
                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  + Ingresar Mercadería
                </button>
                <button
                  type="button"
                  onClick={() => setStockMode("decrease")}
                  className={`cursor-pointer rounded-xl border-2 py-2.5 text-xs font-extrabold transition-colors ${
                    stockMode === "decrease"
                      ? "border-amber-600 bg-amber-50 text-amber-900"
                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  − Ajuste / Merma
                </button>
              </div>

              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">
                  Cantidad de Unidades *
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  required
                  value={stockQty}
                  onChange={(e) =>
                    setStockQty(e.target.value.replace(/[^\d]/g, ""))
                  }
                  className="w-full rounded-lg border-2 border-slate-300 px-3 py-2.5 text-right text-lg font-black tabular-nums focus:border-emerald-600 focus:outline-none"
                />
              </div>

              {/* Resumen del cambio de stock */}
              <div
                className={`flex items-center justify-between rounded-xl border px-3.5 py-2.5 text-xs font-bold ${
                  previewStockAfter < 0
                    ? "border-red-300 bg-red-50 text-red-700"
                    : "border-slate-200 bg-slate-50 text-slate-800"
                }`}
              >
                <span>Stock actual: {stockModalProduct.stock} un.</span>
                <span className="text-sm font-black tabular-nums">
                  Nuevo stock: {previewStockAfter} un.
                </span>
              </div>

              {stockMode === "entry" && (
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Costo Unitario Neto CLP (opcional, actualiza costo del
                    producto)
                  </label>
                  <div className="relative">
                    <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-xs font-bold text-slate-400">
                      $
                    </span>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={stockNewCostNet}
                      onChange={(e) =>
                        setStockNewCostNet(e.target.value.replace(/[^\d]/g, ""))
                      }
                      className="w-full rounded-lg border border-slate-300 py-2 pr-3 pl-7 text-right text-sm font-bold tabular-nums focus:border-emerald-600 focus:outline-none"
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">
                  Observación / Referencia (Kardex)
                </label>
                <input
                  type="text"
                  value={stockNote}
                  onChange={(e) => setStockNote(e.target.value)}
                  placeholder={
                    stockMode === "entry"
                      ? "Ej. Compra distribuidora / reposición"
                      : "Ej. Producto vencido o dañado"
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-600 focus:outline-none"
                />
              </div>

              <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={closeStockModal}
                  className="cursor-pointer rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={
                    stockSaving ||
                    !isOnline ||
                    previewQty <= 0 ||
                    previewStockAfter < 0
                  }
                  className={`cursor-pointer rounded-xl px-5 py-2 text-sm font-extrabold text-white disabled:opacity-50 ${
                    stockMode === "entry"
                      ? "bg-emerald-600 hover:bg-emerald-700"
                      : "bg-amber-600 hover:bg-amber-700"
                  }`}
                >
                  {stockSaving
                    ? "Aplicando en Neon..."
                    : stockMode === "entry"
                      ? "Confirmar Entrada"
                      : "Confirmar Ajuste"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 3: Kardex / Movimientos de Stock */}
      {kardexProduct && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[1px]">
          <div className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <h2 className="text-base font-extrabold text-slate-900">
                  Kardex — {kardexProduct.name}
                </h2>
                <p className="text-xs text-slate-500">
                  Últimos 30 movimientos auditables en Neon Postgres
                </p>
              </div>
              <button
                type="button"
                onClick={closeKardexModal}
                className="cursor-pointer rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5">
              {kardexLoading ? (
                <div className="py-10 text-center text-sm text-slate-500">
                  Consultando Kardex en Neon...
                </div>
              ) : kardexError ? (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                  {kardexError}
                </div>
              ) : kardexMovements.length === 0 ? (
                <div className="py-10 text-center text-sm text-slate-500">
                  Sin movimientos registrados para este producto.
                </div>
              ) : (
                <div className="space-y-2">
                  {kardexMovements.map((m) => {
                    const meta = MOVEMENT_TYPE_LABELS[m.movementType] ?? {
                      label: m.movementType,
                      badgeClass: "bg-slate-100 text-slate-700",
                    };
                    return (
                      <div
                        key={m.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 px-3.5 py-2.5 text-xs"
                      >
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-2">
                            <span
                              className={`rounded-full px-2 py-0.5 font-bold ${meta.badgeClass}`}
                            >
                              {meta.label}
                            </span>
                            <span className="text-slate-500">
                              {formatDateTimeCL(m.createdAt)}
                            </span>
                          </div>
                          {m.note && (
                            <div className="text-slate-700">{m.note}</div>
                          )}
                        </div>

                        <div className="text-right tabular-nums">
                          <div
                            className={`text-sm font-black ${
                              m.quantityDelta > 0
                                ? "text-emerald-700"
                                : "text-rose-700"
                            }`}
                          >
                            {m.quantityDelta > 0
                              ? `+${m.quantityDelta}`
                              : m.quantityDelta}{" "}
                            un.
                          </div>
                          <div className="text-slate-500">
                            Saldo: <strong>{m.stockAfter}</strong>
                            {m.unitCostNet !== null
                              ? ` • Costo ${formatCLP(m.unitCostNet)}`
                              : ""}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* MODAL 10: Doble-Check de Eliminación (Individual o en Lote) */}
      {deleteTargets && deleteTargets.length > 0 && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-[2px]">
          <div className="w-full max-w-lg overflow-hidden rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-rose-200 bg-rose-600 px-5 py-4 text-white">
              <div className="flex items-center gap-2.5">
                <Trash2 className="h-5 w-5" />
                <h2 className="text-base font-black">
                  {deleteTargets.length === 1
                    ? "Confirmar Eliminación de Producto"
                    : `Confirmar Eliminación (${deleteTargets.length} productos)`}
                </h2>
              </div>
              <button
                type="button"
                disabled={deletingProducts}
                onClick={closeDeleteModal}
                className="cursor-pointer rounded-lg p-1 text-rose-100 hover:bg-rose-700 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-4 p-5">
              {deleteError && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-bold text-red-800">
                  {deleteError}
                </div>
              )}

              {deleteTargets.length === 1 ? (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                  <div className="text-xs font-bold uppercase tracking-wide text-slate-500">
                    Producto a eliminar
                  </div>
                  <div className="mt-1 text-base font-black text-slate-950">
                    {deleteTargets[0].name}
                  </div>
                  <div className="mt-0.5 text-xs text-slate-600 tabular-nums">
                    Stock actual: {deleteTargets[0].stock} un. • Venta:{" "}
                    {formatCLP(deleteTargets[0].salePriceGross)}
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                  <div className="text-xs font-extrabold uppercase tracking-wide text-slate-600">
                    Se eliminarán {deleteTargets.length} productos
                    seleccionados:
                  </div>
                  <ul className="mt-2 max-h-36 space-y-1 overflow-y-auto text-xs font-semibold text-slate-800">
                    {deleteTargets.slice(0, 12).map((p) => (
                      <li key={p.id} className="truncate">
                        • {p.name}
                      </li>
                    ))}
                    {deleteTargets.length > 12 && (
                      <li className="font-bold text-slate-500">
                        ... y {deleteTargets.length - 12} productos más
                      </li>
                    )}
                  </ul>
                </div>
              )}

              <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950">
                <strong>Protección contable:</strong> Si un producto ya tiene
                ventas, facturas o movimientos de stock, se marcará como{" "}
                <strong>inactivo</strong> para desaparecer de Caja e Inventario
                sin dañar tu historial de <strong>/ventas</strong>. Si nunca tuvo
                movimientos, se borrará definitivamente.
              </div>

              <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border-2 border-rose-200 bg-rose-50/60 p-3 text-sm font-bold text-rose-950">
                <input
                  type="checkbox"
                  checked={deleteCheckboxChecked}
                  onChange={(e) => setDeleteCheckboxChecked(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-rose-600"
                />
                <span>
                  {deleteTargets.length === 1
                    ? "Sí, confirmo que deseo eliminar este producto"
                    : `Sí, confirmo que deseo eliminar estos ${deleteTargets.length} productos`}
                </span>
              </label>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={deletingProducts}
                  onClick={closeDeleteModal}
                  className="cursor-pointer rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={!deleteCheckboxChecked || deletingProducts}
                  onClick={() => void handleConfirmDelete()}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-rose-600 px-5 py-2.5 text-xs font-black text-white shadow-sm hover:bg-rose-700 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-500"
                >
                  {deletingProducts && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  )}
                  Confirmar Eliminación
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 11: Doble-Check Reforzado para Vaciar Inventario Completo */}
      {clearModalOpen && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-[2px]">
          <div className="w-full max-w-lg overflow-hidden rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-red-200 bg-red-700 px-5 py-4 text-white">
              <div className="flex items-center gap-2.5">
                <AlertTriangle className="h-5 w-5" />
                <h2 className="text-base font-black">
                  Vaciar Inventario Completo
                </h2>
              </div>
              <button
                type="button"
                disabled={clearingInventory}
                onClick={closeClearInventoryModal}
                className="cursor-pointer rounded-lg p-1 text-red-100 hover:bg-red-800 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-4 p-5">
              {clearError && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-bold text-red-800">
                  {clearError}
                </div>
              )}

              <div className="rounded-xl border-2 border-red-200 bg-red-50 p-3.5 text-sm text-red-950">
                <div className="font-black">
                  Vas a vaciar {kpis.activeCount}{" "}
                  {kpis.activeCount === 1
                    ? "producto activo"
                    : "productos activos"}{" "}
                  de esta tienda.
                </div>
                <p className="mt-1 text-xs text-red-900">
                  Los productos con ventas o movimientos previos quedarán
                  inactivos (ocultos en Caja e Inventario, preservando tu
                  historial de <strong>/ventas</strong>). Los productos sin
                  historial se borrarán definitivamente de Neon y Dexie.js.
                </p>
              </div>

              <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border-2 border-slate-200 bg-slate-50 p-3 text-sm font-bold text-slate-900">
                <input
                  type="checkbox"
                  checked={clearCheckboxChecked}
                  onChange={(e) => setClearCheckboxChecked(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-red-600"
                />
                <span>
                  Entiendo que se ocultarán/eliminarán todos los productos de
                  esta tienda
                </span>
              </label>

              <div>
                <label className="mb-1.5 block text-xs font-extrabold text-slate-700">
                  Paso 2: Escribe la palabra exacta{" "}
                  <code className="rounded bg-red-100 px-1.5 py-0.5 font-mono text-red-800">
                    VACIAR
                  </code>{" "}
                  para habilitar el botón
                </label>
                <input
                  type="text"
                  autoComplete="off"
                  value={clearWordInput}
                  onChange={(e) => setClearWordInput(e.target.value)}
                  placeholder="Escribe VACIAR"
                  className="w-full rounded-xl border-2 border-slate-300 px-3.5 py-2.5 font-mono text-sm font-black uppercase text-slate-900 focus:border-red-600 focus:outline-none"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={clearingInventory}
                  onClick={closeClearInventoryModal}
                  className="cursor-pointer rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={
                    !clearCheckboxChecked ||
                    clearWordInput.trim() !== "VACIAR" ||
                    clearingInventory
                  }
                  onClick={() => void handleConfirmClearInventory()}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-red-700 px-5 py-2.5 text-xs font-black text-white shadow-sm hover:bg-red-800 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-500"
                >
                  {clearingInventory && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  )}
                  Confirmar Vaciar Inventario
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
