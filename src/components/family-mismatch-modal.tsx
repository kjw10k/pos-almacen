"use client";

import {
  AlertTriangle,
  ArrowDownCircle,
  ArrowUpCircle,
  CheckCircle2,
  EyeOff,
  Layers,
  Loader2,
  X,
} from "lucide-react";
import { useState } from "react";
import {
  bulkUpdatePricesAction,
  setFamilyPriceAlertIgnoredAction,
} from "@/actions/inventory";
import { formatCLP } from "@/lib/currency";
import type { FamilyPriceMismatch } from "@/lib/family-pricing";
import { posDb, type LocalProduct } from "@/lib/offline/db";
import { pullCatalogDelta } from "@/lib/offline/sync-engine";

interface FamilyMismatchModalProps {
  open: boolean;
  mismatches: FamilyPriceMismatch<LocalProduct>[];
  isOnline: boolean;
  onClose: () => void;
  onLeveled: (summaryText: string) => void;
}

function parseIntOnly(val: string): number {
  const digits = val.replace(/[^\d]/g, "");
  return digits ? Number.parseInt(digits, 10) : 0;
}

function getLowestValidPrice(
  mismatch: FamilyPriceMismatch<LocalProduct>
): number {
  if (mismatch.minPrice > 0) return mismatch.minPrice;
  const positives = mismatch.items
    .map((item) => item.salePriceGross)
    .filter((price) => price > 0);
  return positives.length > 0 ? Math.min(...positives) : mismatch.maxPrice;
}

export function FamilyMismatchModal({
  open,
  mismatches,
  isOnline,
  onClose,
  onLeveled,
}: FamilyMismatchModalProps) {
  const [manualPrices, setManualPrices] = useState<Record<string, string>>({});
  const [busyFamilyKey, setBusyFamilyKey] = useState<string | null>(null);
  const [busyAll, setBusyAll] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  async function levelSingleFamily(
    mismatch: FamilyPriceMismatch<LocalProduct>,
    targetPrice: number
  ) {
    if (!isOnline) {
      setError("Requiere conexión a internet para nivelar precios en Neon.");
      return;
    }
    if (targetPrice <= 0) {
      setError("Ingresa un precio manual válido mayor a $0.");
      return;
    }

    setError(null);
    setBusyFamilyKey(mismatch.familyKey);
    try {
      const serverProductIds = mismatch.items
        .map((p) => p.id)
        .filter((id) => Number.isInteger(id) && id > 0);

      if (serverProductIds.length === 0) {
        setError("Los productos de esta familia aún no están sincronizados en Neon.");
        return;
      }

      const res = await bulkUpdatePricesAction({
        mode: "set_exact",
        productIds: serverProductIds,
        exactPriceGross: targetPrice,
      });

      if (!res.ok) {
        setError(res.error ?? "No se pudo nivelar la familia.");
        return;
      }

      // Actualizar Dexie.js al instante para refrescar /inventario y el modal sin esperar al sync lock
      const nowIso = new Date().toISOString();
      await posDb.products.bulkPut(
        mismatch.items.map((p) => ({
          ...p,
          salePriceGross: targetPrice,
          updatedAt: nowIso,
        }))
      );
      void pullCatalogDelta();

      onLeveled(
        `Familia "${mismatch.familyName}" nivelada a ${formatCLP(targetPrice)} (${mismatch.items.length} variantes).`
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "No se pudo nivelar el precio de esta familia."
      );
    } finally {
      setBusyFamilyKey(null);
    }
  }

  async function ignoreSingleFamily(
    mismatch: FamilyPriceMismatch<LocalProduct>
  ) {
    if (!isOnline) {
      setError("Requiere conexión a internet para guardar alertas ignoradas en Neon.");
      return;
    }

    setError(null);
    setBusyFamilyKey(mismatch.familyKey);
    try {
      const ids = mismatch.items.map((p) => p.id);
      const res = await setFamilyPriceAlertIgnoredAction({
        productIds: ids,
        ignore: true,
      });

      if (!res.ok) {
        setError(res.error ?? "No se pudo ignorar la alerta de esta familia.");
        return;
      }

      // Actualizar Dexie al instante y sincronizar
      await posDb.products.bulkPut(
        mismatch.items.map((p) => ({ ...p, ignorePriceAlert: true }))
      );
      void pullCatalogDelta();

      onLeveled(
        `Alerta ignorada para "${mismatch.familyName}" (la diferencia de precio se mantendrá sin avisos).`
      );
    } finally {
      setBusyFamilyKey(null);
    }
  }

  async function levelAllFamilies(target: "highest" | "lowest") {
    if (!isOnline || mismatches.length === 0) return;

    setError(null);
    setBusyAll(true);
    try {
      let totalProductsUpdated = 0;
      const updatedLocalRows: LocalProduct[] = [];
      const nowIso = new Date().toISOString();

      for (const mismatch of mismatches) {
        const price =
          target === "highest"
            ? mismatch.maxPrice
            : getLowestValidPrice(mismatch);
        const serverProductIds = mismatch.items
          .map((p) => p.id)
          .filter((id) => Number.isInteger(id) && id > 0);
        if (serverProductIds.length === 0 || price <= 0) continue;

        const res = await bulkUpdatePricesAction({
          mode: "set_exact",
          productIds: serverProductIds,
          exactPriceGross: price,
        });
        if (!res.ok) {
          setError(
            res.error ??
              `Error nivelando la familia "${mismatch.familyName}".`
          );
          return;
        }
        totalProductsUpdated += res.data?.updatedCount ?? serverProductIds.length;
        for (const p of mismatch.items) {
          updatedLocalRows.push({
            ...p,
            salePriceGross: price,
            updatedAt: nowIso,
          });
        }
      }

      if (updatedLocalRows.length > 0) {
        await posDb.products.bulkPut(updatedLocalRows);
      }
      void pullCatalogDelta();

      onLeveled(
        `${mismatches.length} ${mismatches.length === 1 ? "familia nivelada" : "familias niveladas"} al precio más ${target === "highest" ? "alto" : "bajo"} (${totalProductsUpdated} productos actualizados).`
      );
      onClose();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "No fue posible nivelar todas las familias."
      );
    } finally {
      setBusyAll(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[65] flex items-center justify-center bg-slate-950/70 p-3 sm:p-4 backdrop-blur-[2px]">
      <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
        {/* Cabecera */}
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-900 px-5 py-4 text-white">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-400 text-slate-950">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-black">
                Precios Desfasados por Familia ({mismatches.length})
              </h2>
              <p className="text-xs text-slate-300">
                Variantes de la misma marca y tamaño con precios distintos.
                Nivela toda la familia con 1 clic.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-lg p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white"
            aria-label="Cerrar"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {error && (
          <div className="border-b border-red-200 bg-red-50 px-5 py-2.5 text-xs font-semibold text-red-800">
            {error}
          </div>
        )}

        {/* Acción rápida global si hay más de 1 familia desfasada */}
        {mismatches.length > 1 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-amber-200 bg-amber-50 px-5 py-3">
            <span className="text-xs font-bold text-amber-950">
              Nivelación masiva para las {mismatches.length} familias desfasadas:
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!isOnline || busyAll || busyFamilyKey !== null}
                onClick={() => void levelAllFamilies("highest")}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-black text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {busyAll ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ArrowUpCircle className="h-3.5 w-3.5 text-emerald-400" />
                )}
                TODAS al más alto
              </button>
              <button
                type="button"
                disabled={!isOnline || busyAll || busyFamilyKey !== null}
                onClick={() => void levelAllFamilies("lowest")}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-sky-700 px-3.5 py-2 text-xs font-black text-white hover:bg-sky-800 disabled:opacity-50"
              >
                {busyAll ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ArrowDownCircle className="h-3.5 w-3.5 text-sky-200" />
                )}
                TODAS al más bajo
              </button>
            </div>
          </div>
        )}

        {/* Lista de familias desfasadas */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {mismatches.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-10 text-center">
              <CheckCircle2 className="h-12 w-12 text-emerald-600" />
              <h3 className="text-base font-black text-slate-900">
                ¡Todas tus familias están niveladas!
              </h3>
              <p className="text-sm text-slate-500">
                No quedan variantes con precios desfasados dentro de una misma
                familia.
              </p>
            </div>
          ) : (
            mismatches.map((mismatch) => {
              const isBusy = busyFamilyKey === mismatch.familyKey || busyAll;
              const lowestTargetPrice = getLowestValidPrice(mismatch);
              const manualValue =
                manualPrices[mismatch.familyKey] ?? String(mismatch.maxPrice);

              return (
                <div
                  key={mismatch.familyKey}
                  className="rounded-2xl border-2 border-amber-200 bg-white p-4 shadow-2xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                    <div className="flex items-center gap-2">
                      <Layers className="h-4 w-4 text-amber-600" />
                      <h3 className="text-sm font-black text-slate-900">
                        {mismatch.familyName}
                      </h3>
                      <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-bold text-amber-900 tabular-nums">
                        Diferencia: {formatCLP(mismatch.gap)} (
                        {formatCLP(mismatch.minPrice)} –{" "}
                        {formatCLP(mismatch.maxPrice)})
                      </span>
                    </div>

                    <button
                      type="button"
                      disabled={!isOnline || isBusy}
                      onClick={() => void ignoreSingleFamily(mismatch)}
                      title="Ocultar permanentemente esta alerta de diferencia de precio"
                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1 text-xs font-bold text-slate-600 hover:border-slate-400 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50"
                    >
                      <EyeOff className="h-3.5 w-3.5" />
                      Ignorar
                    </button>
                  </div>

                  {/* Variantes dentro de la familia */}
                  <div className="mt-2.5 divide-y divide-slate-100 rounded-xl border border-slate-200 bg-slate-50/70">
                    {mismatch.items.map((item) => {
                      const isLower = item.salePriceGross < mismatch.maxPrice;
                      return (
                        <div
                          key={item.id}
                          className="flex items-center justify-between gap-3 px-3.5 py-2 text-xs"
                        >
                          <div className="min-w-0 flex-1">
                            <span className="font-bold text-slate-900">
                              {item.name}
                            </span>
                            {item.barcode && (
                              <span className="ml-2 font-mono text-[10px] text-slate-400">
                                {item.barcode}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2 tabular-nums">
                            {isLower ? (
                              <span className="rounded bg-rose-100 px-2 py-0.5 text-[10px] font-bold text-rose-700">
                                -{formatCLP(mismatch.maxPrice - item.salePriceGross)}
                              </span>
                            ) : (
                              <span className="rounded bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                                Más alto
                              </span>
                            )}
                            <span className="text-sm font-black text-slate-950">
                              {formatCLP(item.salePriceGross)}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Acciones de nivelación */}
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={!isOnline || isBusy}
                        onClick={() =>
                          void levelSingleFamily(mismatch, mismatch.maxPrice)
                        }
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-black text-white shadow-xs hover:bg-emerald-700 disabled:opacity-50"
                      >
                        {busyFamilyKey === mismatch.familyKey ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <ArrowUpCircle className="h-4 w-4" />
                        )}
                        Nivelar al más alto ({formatCLP(mismatch.maxPrice)})
                      </button>

                      <button
                        type="button"
                        disabled={!isOnline || isBusy}
                        onClick={() =>
                          void levelSingleFamily(mismatch, lowestTargetPrice)
                        }
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-sky-600 px-3.5 py-2 text-xs font-black text-white shadow-xs hover:bg-sky-700 disabled:opacity-50"
                      >
                        {busyFamilyKey === mismatch.familyKey ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <ArrowDownCircle className="h-4 w-4" />
                        )}
                        Nivelar al precio más bajo ({formatCLP(lowestTargetPrice)})
                      </button>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-semibold text-slate-500">
                        O precio manual:
                      </span>
                      <div className="relative w-28">
                        <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-xs font-bold text-slate-400">
                          $
                        </span>
                        <input
                          type="text"
                          inputMode="numeric"
                          value={manualValue}
                          onChange={(e) =>
                            setManualPrices((prev) => ({
                              ...prev,
                              [mismatch.familyKey]: e.target.value.replace(
                                /[^\d]/g,
                                ""
                              ),
                            }))
                          }
                          className="h-8 w-full rounded-lg border border-slate-300 bg-white pr-2 pl-6 text-right text-xs font-black text-slate-900 tabular-nums focus:border-emerald-600 focus:outline-none"
                        />
                      </div>
                      <button
                        type="button"
                        disabled={!isOnline || isBusy}
                        onClick={() =>
                          void levelSingleFamily(
                            mismatch,
                            parseIntOnly(manualValue)
                          )
                        }
                        className="cursor-pointer rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-extrabold text-slate-800 hover:bg-slate-100 disabled:opacity-50"
                      >
                        Aplicar
                      </button>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="flex justify-end border-t border-slate-200 bg-slate-50 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-xl bg-slate-900 px-5 py-2 text-xs font-extrabold text-white hover:bg-slate-800"
          >
            Cerrar
          </button>
        </div>
      </div>
    </div>
  );
}
