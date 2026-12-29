"use client";

import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Loader2,
  Sparkles,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { bulkRenameProductsAction } from "@/actions/inventory";
import type { LocalProduct } from "@/lib/offline/db";
import { pullCatalogDelta } from "@/lib/offline/sync-engine";

interface StandardizeNamesModalProps {
  open: boolean;
  allProducts: LocalProduct[];
  filteredProducts: LocalProduct[];
  selectedProducts: LocalProduct[];
  onClose: () => void;
  onSaved: (updatedCount: number) => void;
}

type StandardizeStep = "choose_scope" | "processing" | "review";
type ScopeMode = "selected" | "filtered" | "all";

interface SuggestedRenameRow {
  productId: number;
  barcode: string | null;
  currentName: string;
  suggestedName: string;
  currentFamilyGroup: string | null;
  suggestedFamilyGroup: string;
  approved: boolean;
}

function rowHasAnyChange(r: SuggestedRenameRow): boolean {
  const nameChanged = r.suggestedName.trim() !== r.currentName.trim();
  const familyChanged =
    r.suggestedFamilyGroup.trim() !== (r.currentFamilyGroup ?? "").trim();
  return nameChanged || familyChanged;
}

const AI_BATCH_SIZE = 35;

export function StandardizeNamesModal({
  open,
  allProducts,
  filteredProducts,
  selectedProducts,
  onClose,
  onSaved,
}: StandardizeNamesModalProps) {
  const [step, setStep] = useState<StandardizeStep>("choose_scope");
  const [scope, setScope] = useState<ScopeMode>("all");
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [modelUsed, setModelUsed] = useState("gemini-4-hydrogen");
  const [rows, setRows] = useState<SuggestedRenameRow[]>([]);
  const [onlyChanged, setOnlyChanged] = useState(true);
  const [saving, setSaving] = useState(false);

  const activeCatalog = useMemo(
    () => allProducts.filter((p) => p.isActive),
    [allProducts]
  );

  useEffect(() => {
    if (open) {
      setStep("choose_scope");
      setScope(selectedProducts.length > 0 ? "selected" : "all");
      setError(null);
      setProgress({ done: 0, total: 0 });
      setRows([]);
      setOnlyChanged(true);
      setSaving(false);
    }
  }, [open, selectedProducts.length]);

  const targetProducts = useMemo(() => {
    if (scope === "selected" && selectedProducts.length > 0) {
      return selectedProducts;
    }
    if (scope === "filtered") {
      return filteredProducts;
    }
    return activeCatalog;
  }, [scope, selectedProducts, filteredProducts, activeCatalog]);

  const changedRows = useMemo(
    () => rows.filter((r) => rowHasAnyChange(r)),
    [rows]
  );

  const visibleRows = useMemo(
    () => (onlyChanged ? changedRows : rows),
    [onlyChanged, changedRows, rows]
  );

  const approvedChanges = useMemo(
    () =>
      rows.filter(
        (r) =>
          r.approved &&
          r.suggestedName.trim().length > 0 &&
          rowHasAnyChange(r)
      ),
    [rows]
  );

  async function handleRunAnalysis() {
    if (targetProducts.length === 0) {
      setError("No hay productos en el alcance seleccionado.");
      return;
    }

    setError(null);
    setStep("processing");
    setProgress({ done: 0, total: targetProducts.length });

    try {
      const collected: SuggestedRenameRow[] = [];
      let lastModel = "gemini-4-hydrogen";

      for (let start = 0; start < targetProducts.length; start += AI_BATCH_SIZE) {
        const chunk = targetProducts.slice(start, start + AI_BATCH_SIZE);
        const res = await fetch("/api/products/standardize-names", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            items: chunk.map((p) => ({
              id: String(p.id),
              rawName: p.name,
            })),
          }),
        });

        const data = (await res.json().catch(() => null)) as
          | {
              results: Array<{
                id: string;
                originalName: string;
                standardizedName: string;
                familyGroup: string | null;
              }>;
              modelUsed: string;
            }
          | { error?: string }
          | null;

        if (!res.ok || !data || !("results" in data)) {
          throw new Error(
            (data && "error" in data && data.error) ||
              "No fue posible analizar los nombres con Gemini 4 Hydrogen."
          );
        }

        lastModel = data.modelUsed;
        const resultById = new Map(
          data.results.map((r) => [
            r.id,
            {
              standardizedName: r.standardizedName,
              familyGroup: r.familyGroup ?? null,
            },
          ])
        );

        for (const prod of chunk) {
          const match = resultById.get(String(prod.id));
          const suggested = match?.standardizedName ?? prod.name;
          const suggestedFamily =
            match?.familyGroup ?? prod.familyGroup ?? "";
          const nextRow: SuggestedRenameRow = {
            productId: prod.id,
            barcode: prod.barcode,
            currentName: prod.name,
            suggestedName: suggested,
            currentFamilyGroup: prod.familyGroup ?? null,
            suggestedFamilyGroup: suggestedFamily,
            approved: false,
          };
          nextRow.approved = rowHasAnyChange(nextRow);
          collected.push(nextRow);
        }

        setProgress({
          done: Math.min(start + chunk.length, targetProducts.length),
          total: targetProducts.length,
        });
      }

      setModelUsed(lastModel);
      setRows(collected);
      setOnlyChanged(collected.some((r) => rowHasAnyChange(r)));
      setStep("review");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Error comunicándose con Gemini 4 Hydrogen."
      );
      setStep("choose_scope");
    }
  }

  async function handleSaveApproved() {
    if (approvedChanges.length === 0) return;

    setError(null);
    setSaving(true);
    try {
      const res = await bulkRenameProductsAction({
        updates: approvedChanges.map((r) => ({
          id: r.productId,
          name: r.suggestedName.trim(),
          familyGroup: r.suggestedFamilyGroup.trim() || null,
        })),
      });

      if (!res.ok || !res.data) {
        setError(res.error ?? "No se pudieron guardar los nombres.");
        return;
      }

      await pullCatalogDelta();
      onSaved(res.data.updatedCount);
    } finally {
      setSaving(false);
    }
  }

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[65] flex items-center justify-center bg-slate-950/70 p-2 sm:p-4 backdrop-blur-[2px]">
      <div
        className={`flex max-h-[92vh] w-full flex-col overflow-hidden rounded-2xl bg-white shadow-2xl ${
          step === "review" ? "max-w-5xl" : "max-w-xl"
        }`}
      >
        {/* Cabecera */}
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-900 px-5 py-4 text-white">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-500 text-white">
              <Sparkles className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-black">
                Ordenar Nombres y Familias con IA (Gemini 4 Hydrogen)
              </h2>
              <p className="text-xs text-slate-300">
                Estándar: [Marca / Producto] [Variante] [Tamaño: ml, L, g, kg] +
                Familia automática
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
          <div className="flex items-center gap-2 border-b border-red-200 bg-red-50 px-5 py-3 text-xs font-semibold text-red-800">
            <AlertTriangle className="h-4 w-4 shrink-0 text-red-600" />
            <span>{error}</span>
          </div>
        )}

        {/* PASO 1: Elegir alcance */}
        {step === "choose_scope" && (
          <>
            <div className="space-y-4 p-5">
              <div className="rounded-xl border border-indigo-200 bg-indigo-50 p-3.5 text-xs text-indigo-950">
                <div className="font-extrabold">Ejemplos de normalización:</div>
                <div className="mt-1 space-y-0.5 text-indigo-900">
                  <div>
                    • &ldquo;coca zero 3l&rdquo; →{" "}
                    <strong>Coca-Cola Zero 3 L</strong>{" "}
                    <span className="rounded bg-indigo-200/70 px-1.5 py-0.5 text-[10px] font-bold">
                      Familia: Coca-Cola 3 L
                    </span>
                  </div>
                  <div>
                    • &ldquo;coca normal 3l&rdquo; →{" "}
                    <strong>Coca-Cola Original 3 L</strong>{" "}
                    <span className="rounded bg-indigo-200/70 px-1.5 py-0.5 text-[10px] font-bold">
                      Familia: Coca-Cola 3 L
                    </span>
                  </div>
                  <div>
                    • &ldquo;benedictino 500ml&rdquo; →{" "}
                    <strong>Agua Benedictino 500 ml</strong>{" "}
                    <span className="rounded bg-indigo-200/70 px-1.5 py-0.5 text-[10px] font-bold">
                      Familia: Agua Benedictino 500 ml
                    </span>
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-bold uppercase tracking-wide text-slate-500">
                  ¿Qué productos deseas analizar?
                </div>

                {selectedProducts.length > 0 && (
                  <label
                    className={`flex cursor-pointer items-center justify-between rounded-xl border-2 p-3.5 ${
                      scope === "selected"
                        ? "border-indigo-600 bg-indigo-50/60"
                        : "border-slate-200 bg-white"
                    }`}
                  >
                    <span className="flex items-center gap-2.5 text-sm font-bold text-slate-900">
                      <input
                        type="radio"
                        name="std-scope"
                        checked={scope === "selected"}
                        onChange={() => setScope("selected")}
                        className="accent-indigo-600"
                      />
                      Solo productos seleccionados
                    </span>
                    <span className="rounded-full bg-indigo-100 px-2.5 py-0.5 text-xs font-black text-indigo-800 tabular-nums">
                      {selectedProducts.length}
                    </span>
                  </label>
                )}

                <label
                  className={`flex cursor-pointer items-center justify-between rounded-xl border-2 p-3.5 ${
                    scope === "all"
                      ? "border-indigo-600 bg-indigo-50/60"
                      : "border-slate-200 bg-white"
                  }`}
                >
                  <span className="flex items-center gap-2.5 text-sm font-bold text-slate-900">
                    <input
                      type="radio"
                      name="std-scope"
                      checked={scope === "all"}
                      onChange={() => setScope("all")}
                      className="accent-indigo-600"
                    />
                    Todo el catálogo activo
                  </span>
                  <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-black text-slate-700 tabular-nums">
                    {activeCatalog.length}
                  </span>
                </label>

                {filteredProducts.length !== activeCatalog.length && (
                  <label
                    className={`flex cursor-pointer items-center justify-between rounded-xl border-2 p-3.5 ${
                      scope === "filtered"
                        ? "border-indigo-600 bg-indigo-50/60"
                        : "border-slate-200 bg-white"
                    }`}
                  >
                    <span className="flex items-center gap-2.5 text-sm font-bold text-slate-900">
                      <input
                        type="radio"
                        name="std-scope"
                        checked={scope === "filtered"}
                        onChange={() => setScope("filtered")}
                        className="accent-indigo-600"
                      />
                      Solo productos visibles en el filtro actual
                    </span>
                    <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-black text-slate-700 tabular-nums">
                      {filteredProducts.length}
                    </span>
                  </label>
                )}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
              <button
                type="button"
                onClick={onClose}
                className="cursor-pointer rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-700 hover:bg-slate-100"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={targetProducts.length === 0}
                onClick={() => void handleRunAnalysis()}
                className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-black text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50"
              >
                <Sparkles className="h-4 w-4" />
                Analizar {targetProducts.length}{" "}
                {targetProducts.length === 1 ? "producto" : "productos"}
              </button>
            </div>
          </>
        )}

        {/* PASO 2: Procesando en lotes */}
        {step === "processing" && (
          <div className="flex flex-col items-center gap-4 p-8 text-center">
            <Loader2 className="h-10 w-10 animate-spin text-indigo-600" />
            <div>
              <h3 className="text-base font-black text-slate-900">
                Estandarizando nombres con Gemini 4 Hydrogen...
              </h3>
              <p className="mt-1 text-xs text-slate-500 tabular-nums">
                Procesados {progress.done} de {progress.total} productos
              </p>
            </div>
            <div className="h-2.5 w-full max-w-sm overflow-hidden rounded-full bg-indigo-100">
              <div
                className="h-full bg-indigo-600 transition-all"
                style={{
                  width: `${Math.max(8, Math.round((progress.done / Math.max(1, progress.total)) * 100))}%`,
                }}
              />
            </div>
          </div>
        )}

        {/* PASO 3: Vista previa comparativa (Nombre Actual -> Nombre Sugerido) */}
        {step === "review" && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-5 py-3 text-xs">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setOnlyChanged(true)}
                  className={`cursor-pointer rounded-lg px-3 py-1.5 font-bold ${
                    onlyChanged
                      ? "bg-slate-900 text-white"
                      : "bg-white text-slate-600 border border-slate-200"
                  }`}
                >
                  Con sugerencia de cambio ({changedRows.length})
                </button>
                <button
                  type="button"
                  onClick={() => setOnlyChanged(false)}
                  className={`cursor-pointer rounded-lg px-3 py-1.5 font-bold ${
                    !onlyChanged
                      ? "bg-slate-900 text-white"
                      : "bg-white text-slate-600 border border-slate-200"
                  }`}
                >
                  Todos ({rows.length})
                </button>
              </div>

              <div className="flex items-center gap-2 text-slate-500">
                <span>Modelo: {modelUsed}</span>
                <span>•</span>
                <button
                  type="button"
                  onClick={() =>
                    setRows((prev) =>
                      prev.map((r) => ({
                        ...r,
                        approved: rowHasAnyChange(r),
                      }))
                    )
                  }
                  className="cursor-pointer font-bold text-indigo-700 hover:underline"
                >
                  Aprobar todos los cambios
                </button>
                <span>/</span>
                <button
                  type="button"
                  onClick={() =>
                    setRows((prev) => prev.map((r) => ({ ...r, approved: false })))
                  }
                  className="cursor-pointer font-bold text-slate-600 hover:underline"
                >
                  Ninguno
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto">
              {visibleRows.length === 0 ? (
                <div className="flex flex-col items-center gap-2 p-10 text-center">
                  <CheckCircle2 className="h-10 w-10 text-emerald-600" />
                  <p className="text-sm font-bold text-slate-800">
                    ¡Todos los nombres analizados ya cumplen con el estándar!
                  </p>
                </div>
              ) : (
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="sticky top-0 z-10 border-b border-slate-200 bg-white text-[11px] font-bold uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="w-10 px-4 py-2.5 text-center">Ok</th>
                      <th className="px-4 py-2.5">Nombre Actual</th>
                      <th className="w-8 px-1 py-2.5" />
                      <th className="px-4 py-2.5">
                        Nombre Sugerido (Editable)
                      </th>
                      <th className="px-4 py-2.5">
                        Familia de Producto (Editable)
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {visibleRows.map((row) => {
                      const nameChanged =
                        row.suggestedName.trim() !== row.currentName.trim();
                      const familyChanged =
                        row.suggestedFamilyGroup.trim() !==
                        (row.currentFamilyGroup ?? "").trim();
                      const isChanged = nameChanged || familyChanged;
                      return (
                        <tr
                          key={row.productId}
                          className={
                            row.approved && isChanged
                              ? "bg-indigo-50/40"
                              : "bg-white"
                          }
                        >
                          <td className="px-4 py-2.5 text-center">
                            <input
                              type="checkbox"
                              checked={row.approved}
                              disabled={!isChanged}
                              onChange={(e) =>
                                setRows((prev) =>
                                  prev.map((r) =>
                                    r.productId === row.productId
                                      ? { ...r, approved: e.target.checked }
                                      : r
                                  )
                                )
                              }
                              className="h-4 w-4 cursor-pointer accent-indigo-600 disabled:opacity-30"
                            />
                          </td>
                          <td className="px-4 py-2.5">
                            <div
                              className={`font-semibold ${
                                nameChanged
                                  ? "text-slate-500 line-through"
                                  : "text-slate-700"
                              }`}
                            >
                              {row.currentName}
                            </div>
                            <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-400">
                              {row.barcode && (
                                <span className="font-mono">{row.barcode}</span>
                              )}
                              {row.currentFamilyGroup && (
                                <span>
                                  Familia actual: {row.currentFamilyGroup}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-1 py-2.5 text-center">
                            <ArrowRight
                              className={`h-4 w-4 ${
                                isChanged
                                  ? "text-indigo-500"
                                  : "text-slate-300"
                              }`}
                            />
                          </td>
                          <td className="px-4 py-2.5">
                            <input
                              type="text"
                              value={row.suggestedName}
                              onChange={(e) => {
                                const val = e.target.value;
                                setRows((prev) =>
                                  prev.map((r) => {
                                    if (r.productId !== row.productId) return r;
                                    const updated = {
                                      ...r,
                                      suggestedName: val,
                                    };
                                    return {
                                      ...updated,
                                      approved: rowHasAnyChange(updated),
                                    };
                                  })
                                );
                              }}
                              className={`w-full rounded-lg border px-3 py-1.5 text-sm font-bold text-slate-900 focus:border-indigo-600 focus:outline-none ${
                                nameChanged
                                  ? "border-indigo-300 bg-white"
                                  : "border-slate-200 bg-slate-50"
                              }`}
                            />
                          </td>
                          <td className="min-w-[190px] px-4 py-2.5">
                            <input
                              type="text"
                              value={row.suggestedFamilyGroup}
                              placeholder="Sin familia"
                              onChange={(e) => {
                                const val = e.target.value;
                                setRows((prev) =>
                                  prev.map((r) => {
                                    if (r.productId !== row.productId) return r;
                                    const updated = {
                                      ...r,
                                      suggestedFamilyGroup: val,
                                    };
                                    return {
                                      ...updated,
                                      approved: rowHasAnyChange(updated),
                                    };
                                  })
                                );
                              }}
                              className={`w-full rounded-lg border px-2.5 py-1.5 text-xs font-bold text-slate-900 focus:border-indigo-600 focus:outline-none ${
                                familyChanged
                                  ? "border-purple-300 bg-purple-50/40"
                                  : "border-slate-200 bg-white"
                              }`}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
              <div className="text-xs font-semibold text-slate-600">
                <strong className="text-slate-900">
                  {approvedChanges.length}
                </strong>{" "}
                {approvedChanges.length === 1
                  ? "cambio aprobado"
                  : "cambios aprobados"}{" "}
                para guardar en Neon y Dexie.js
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="cursor-pointer rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-700 hover:bg-slate-100"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={saving || approvedChanges.length === 0}
                  onClick={() => void handleSaveApproved()}
                  className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-black text-white shadow-sm hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-500"
                >
                  {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                  {saving
                    ? "Guardando nombres..."
                    : `Guardar ${approvedChanges.length} Nombres Aprobados`}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
