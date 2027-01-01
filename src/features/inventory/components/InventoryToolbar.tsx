"use client";

import {
  AlertTriangle,
  Clock,
  FileText,
  Layers,
  Package,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  WifiOff,
  X,
} from "lucide-react";
import type { StoreFeatureFlags } from "@/config/verticals";
import { formatCLP, formatDateTimeCL } from "@/lib/currency";
import { removeQueuedInvoice, type LocalQueuedInvoice } from "@/lib/offline/db";
import {
  pullCatalogDelta,
  retryAllConflictSales,
} from "@/lib/offline/sync-engine";
import type { InventoryDataState } from "../hooks/useInventoryData";

interface InventoryToolbarProps {
  data: InventoryDataState;
  features: StoreFeatureFlags;
  inventoryTitle: string;
  onOpenCreateProduct: () => void;
  onOpenInvoiceModal: (queuedInvoice: LocalQueuedInvoice | null) => void;
}

export function InventoryToolbar({
  data,
  features,
  inventoryTitle,
  onOpenCreateProduct,
  onOpenInvoiceModal,
}: InventoryToolbarProps) {
  const {
    syncState,
    isOnline,
    isEffectivelyOffline,
    search,
    setSearch,
    filterMode,
    setFilterMode,
    toast,
    setToast,
    products,
    queuedInvoices,
    pendingInventoryCount,
    familyMismatches,
    kpis,
    openClearInventoryModal,
    setImportModalOpen,
    setStandardizeModalOpen,
    setFamilyMismatchModalOpen,
  } = data;

  return (
    <>
      {/* Banner conciso de modo Offline */}
      {isEffectivelyOffline && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm font-semibold text-amber-950">
          <div className="flex items-center gap-2">
            <WifiOff className="h-4 w-4 shrink-0 text-amber-600" />
            <span>Sin internet — cambios guardados localmente</span>
          </div>
          {pendingInventoryCount > 0 && (
            <span className="rounded-full bg-amber-200 px-2.5 py-0.5 text-xs font-extrabold text-amber-950">
              {pendingInventoryCount} pendiente
              {pendingInventoryCount === 1 ? "" : "s"}
            </span>
          )}
        </div>
      )}

      {/* Toast de confirmación / reintento de conflictos */}
      {toast && (
        <div
          className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm font-semibold ${
            toast.type === "success"
              ? "border-emerald-300 bg-emerald-50 text-emerald-900"
              : "border-red-300 bg-red-50 text-red-800"
          }`}
        >
          <span>{toast.text}</span>
          <div className="flex items-center gap-2">
            {toast.showRetryConflicts && (
              <button
                type="button"
                onClick={() => void retryAllConflictSales()}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-red-700"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Reintentar ventas en conflicto
              </button>
            )}
            <button
              type="button"
              onClick={() => setToast(null)}
              className="cursor-pointer rounded p-1 hover:bg-black/5"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* Cabecera limpia */}
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <h1 className="flex items-center gap-2.5 text-3xl font-black tracking-tight text-slate-900">
          <Package className="h-7 w-7 text-emerald-600" />
          {inventoryTitle}
        </h1>

        <div className="flex flex-wrap items-center gap-2">
          {features.aiInvoiceScanner && (
            <button
              type="button"
              onClick={() => onOpenInvoiceModal(null)}
              className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-black text-white shadow-xs transition-colors hover:bg-slate-800"
            >
              <span aria-hidden="true">📸</span>
              <span>
                {isEffectivelyOffline ? "Encolar Factura" : "Factura IA"}
              </span>
              {queuedInvoices.length > 0 && (
                <span className="rounded-full bg-amber-400 px-2 py-0.5 text-xs font-black text-slate-950">
                  {queuedInvoices.length}
                </span>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={() => setImportModalOpen(true)}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-bold text-slate-800 hover:border-emerald-600 hover:bg-emerald-50"
          >
            <span aria-hidden="true">📥</span>
            <span>
              {isEffectivelyOffline
                ? "Importar CSV (Offline)"
                : "Importar Excel / CSV"}
            </span>
          </button>

          {features.aiCatalogTools && (
            <button
              type="button"
              disabled={!isOnline || (products?.length ?? 0) === 0}
              onClick={() => setStandardizeModalOpen(true)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2.5 text-sm font-bold text-indigo-900 hover:border-indigo-400 hover:bg-indigo-100 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span aria-hidden="true">✨</span>
              <span>Ordenar IA</span>
            </button>
          )}

          <button
            type="button"
            onClick={onOpenCreateProduct}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-extrabold text-white shadow-xs hover:bg-emerald-700"
          >
            <Plus className="h-4 w-4" />
            Nuevo Producto
          </button>

          <button
            type="button"
            disabled={!isOnline || syncState.isSyncing}
            onClick={() => void pullCatalogDelta()}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RefreshCw
              className={`h-4 w-4 ${syncState.isSyncing ? "animate-spin" : ""}`}
            />
            Actualizar
          </button>
        </div>
      </div>

      {/* Sección: Facturas en cola (esperando internet) */}
      {features.aiInvoiceScanner && queuedInvoices.length > 0 && (
        <section className="rounded-2xl border-2 border-sky-300 bg-sky-50/80 p-4 shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <Clock className="h-5 w-5 text-sky-700" />
              <div>
                <h2 className="text-sm font-black text-sky-950">
                  Facturas en cola ({queuedInvoices.length}){" "}
                  {isEffectivelyOffline
                    ? "— Esperando internet"
                    : "— ¡Listas para procesar con Gemini!"}
                </h2>
                <p className="text-xs text-sky-900/80">
                  Guardadas comprimidas localmente en este equipo.{" "}
                  {isEffectivelyOffline
                    ? "Apenas vuelva la conexión podrás leerlas con IA en 1 clic."
                    : "Presiona Procesar con Gemini en cada factura para revisar e ingresar su stock."}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onOpenInvoiceModal(null)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-sky-300 bg-white px-3 py-2 text-xs font-extrabold text-sky-900 hover:bg-sky-100"
            >
              <Plus className="h-3.5 w-3.5" />
              Agregar otra foto
            </button>
          </div>

          <div className="mt-3 grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-3">
            {queuedInvoices.map((qi) => (
              <div
                key={qi.id}
                className="flex items-center justify-between gap-3 rounded-xl border border-sky-200 bg-white p-3 shadow-2xs"
              >
                <div className="flex min-w-0 items-center gap-3">
                  {qi.previewDataUrl ? (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img
                      src={qi.previewDataUrl}
                      alt={qi.fileName}
                      className="h-12 w-12 shrink-0 rounded-lg border border-slate-200 object-cover"
                    />
                  ) : (
                    <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
                      <FileText className="h-6 w-6" />
                    </div>
                  )}
                  <div className="min-w-0">
                    <div className="truncate text-xs font-extrabold text-slate-900">
                      {qi.fileName}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {formatDateTimeCL(qi.createdAt)}
                    </div>
                    {qi.compressionLabel && (
                      <div className="truncate text-[10px] font-semibold text-emerald-700">
                        {qi.compressionLabel}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    disabled={isEffectivelyOffline}
                    onClick={() => onOpenInvoiceModal(qi)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-black text-white shadow-2xs hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {isEffectivelyOffline ? "Esperando red" : "Procesar"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void removeQueuedInvoice(qi.id)}
                    title="Eliminar de la cola"
                    className="cursor-pointer rounded-lg border border-slate-200 p-2 text-slate-400 hover:border-red-200 hover:bg-red-50 hover:text-red-600"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Banner de Alerta: Precios desfasados dentro de una misma Familia */}
      {features.familyPriceAlerts && familyMismatches.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border-2 border-amber-300 bg-amber-50 px-4 py-3.5 text-amber-950 shadow-2xs">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
            <div className="text-sm">
              <div className="font-black">
                ⚠️ Precios desfasados en familias detectados (
                {familyMismatches.length}{" "}
                {familyMismatches.length === 1 ? "familia" : "familias"})
              </div>
              <div className="mt-0.5 text-xs text-amber-900">
                Ej. <strong>{familyMismatches[0].familyName}</strong> tiene
                variantes entre{" "}
                <span className="font-bold tabular-nums">
                  {formatCLP(familyMismatches[0].minPrice)}
                </span>{" "}
                y{" "}
                <span className="font-bold tabular-nums">
                  {formatCLP(familyMismatches[0].maxPrice)}
                </span>
                . Nivela los precios de toda la familia con un clic.
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setFamilyMismatchModalOpen(true)}
            className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-black text-white shadow-xs hover:bg-slate-800"
          >
            <Layers className="h-4 w-4 text-amber-400" />
            Ver diferencias y nivelar
          </button>
        </div>
      )}

      {/* Tarjetas de resumen */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
          <div className="text-sm font-bold uppercase tracking-wide text-slate-600">
            Productos Activos
          </div>
          <div className="mt-1 text-3xl font-black text-slate-900 tabular-nums">
            {kpis.activeCount}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
          <div className="text-sm font-bold uppercase tracking-wide text-slate-600">
            Stock Bajo / Crítico
          </div>
          <div
            className={`mt-1 text-3xl font-black tabular-nums ${
              kpis.lowStockCount > 0 ? "text-amber-600" : "text-emerald-600"
            }`}
          >
            {kpis.lowStockCount}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
          <div className="text-sm font-bold uppercase tracking-wide text-slate-600">
            Valorización Inventario (Costo Neto)
          </div>
          <div className="mt-1 text-3xl font-black text-slate-900 tabular-nums">
            {formatCLP(kpis.totalInventoryCostNet)}
          </div>
        </div>
      </div>

      {/* Barra de búsqueda y filtros */}
      <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-3.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative max-w-md flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar por nombre o código de barras..."
            className="w-full rounded-xl border-2 border-slate-300 bg-slate-50 py-3 pr-3 pl-11 text-base font-medium text-slate-900 focus:border-emerald-600 focus:bg-white focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: "active", label: "Activos", visible: true },
              {
                id: "perishables",
                label: `🥬 Precios Granel / Perecibles (${kpis.unlimitedCount})`,
                visible: features.perishablesQuickList,
              },
              {
                id: "low_stock",
                label: `Stock bajo (${kpis.lowStockCount})`,
                visible: true,
              },
              { id: "all", label: "Todos", visible: true },
            ] as const
          )
            .filter((tab) => tab.visible)
            .map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilterMode(tab.id)}
              className={`cursor-pointer rounded-xl px-4 py-2.5 text-sm font-bold transition-colors ${
                filterMode === tab.id
                  ? tab.id === "perishables"
                    ? "bg-emerald-700 text-white shadow-xs"
                    : "bg-slate-900 text-white"
                  : tab.id === "perishables"
                    ? "border border-emerald-200 bg-emerald-50 text-emerald-900 hover:bg-emerald-100"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200"
              }`}
            >
              {tab.label}
            </button>
          ))}

          {kpis.activeCount > 0 && (
            <button
              type="button"
              disabled={!isOnline}
              onClick={openClearInventoryModal}
              title={
                isOnline
                  ? "Vaciar todo el inventario activo de esta tienda (requiere doble confirmación)"
                  : "Requiere conexión a internet para vaciar inventario"
              }
              className="ml-1 inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-rose-200 bg-white px-3 py-2.5 text-xs font-bold text-rose-700 transition-colors hover:border-rose-300 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Vaciar Inventario
            </button>
          )}
        </div>
      </div>
    </>
  );
}
