"use client";

import {
  AlertTriangle,
  ArrowRight,
  Diff,
  DollarSign,
  Loader2,
  Percent,
  Plus,
  Search,
  Tag,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { bulkUpdatePricesAction } from "@/actions/inventory";
import { formatCLP, roundToTenCLP } from "@/lib/currency";
import type { LocalProduct } from "@/lib/offline/db";
import { pullCatalogDelta } from "@/lib/offline/sync-engine";

type BulkPriceMode = "set_exact" | "adjust_fixed" | "adjust_percent";

interface BulkPriceModalProps {
  open: boolean;
  products: LocalProduct[];
  /** Catálogo completo opcional para agregar variantes hermanas (ej. desde Revisión de Factura) */
  allCatalogProducts?: LocalProduct[];
  onClose: () => void;
  onSaved: (updatedCount: number, summaryLabel: string) => void;
}

function parseIntOnly(val: string): number {
  const digits = val.replace(/[^\d]/g, "");
  return digits ? Number.parseInt(digits, 10) : 0;
}

export function BulkPriceModal({
  open,
  products,
  allCatalogProducts,
  onClose,
  onSaved,
}: BulkPriceModalProps) {
  const [mode, setMode] = useState<BulkPriceMode>("set_exact");
  const [exactPriceInput, setExactPriceInput] = useState("");
  const [fixedSign, setFixedSign] = useState<1 | -1>(1);
  const [fixedAmountInput, setFixedAmountInput] = useState("100");
  const [percentSign, setPercentSign] = useState<1 | -1>(1);
  const [percentInput, setPercentInput] = useState("10");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [extraProductIds, setExtraProductIds] = useState<Set<number>>(
    new Set()
  );
  const [showAddVariants, setShowAddVariants] = useState(false);
  const [variantSearch, setVariantSearch] = useState("");

  useEffect(() => {
    if (!open) {
      setExtraProductIds(new Set());
      setShowAddVariants(false);
      setVariantSearch("");
      setError(null);
    }
  }, [open]);

  const effectiveProducts = useMemo(() => {
    if (!allCatalogProducts || extraProductIds.size === 0) return products;
    const byId = new Map<number, LocalProduct>();
    for (const p of products) byId.set(p.id, p);
    for (const p of allCatalogProducts) {
      if (extraProductIds.has(p.id)) byId.set(p.id, p);
    }
    return Array.from(byId.values());
  }, [products, allCatalogProducts, extraProductIds]);

  const variantCandidates = useMemo(() => {
    if (!allCatalogProducts || !showAddVariants) return [];
    const baseIds = new Set(products.map((p) => p.id));
    const q = variantSearch
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .trim();

    return allCatalogProducts
      .filter((p) => p.isActive && !baseIds.has(p.id))
      .filter((p) => {
        if (!q) return true;
        const norm = p.name
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .toLowerCase();
        return (
          norm.includes(q) ||
          (p.barcode !== null && p.barcode.toLowerCase().includes(q))
        );
      })
      .slice(0, 20);
  }, [allCatalogProducts, showAddVariants, products, variantSearch]);

  const previewRows = useMemo(() => {
    return effectiveProducts.map((product) => {
      const current = product.salePriceGross;
      let next = current;

      if (mode === "set_exact") {
        next = parseIntOnly(exactPriceInput);
      } else if (mode === "adjust_fixed") {
        const delta = parseIntOnly(fixedAmountInput) * fixedSign;
        next = Math.max(0, current + delta);
      } else {
        const pct = Number.parseFloat(percentInput.replace(",", ".")) || 0;
        const signedPct = pct * percentSign;
        next = roundToTenCLP(current * (1 + signedPct / 100));
      }

      return {
        product,
        current,
        next,
        diff: next - current,
      };
    });
  }, [
    effectiveProducts,
    mode,
    exactPriceInput,
    fixedSign,
    fixedAmountInput,
    percentSign,
    percentInput,
  ]);

  if (!open) return null;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    const productIds = effectiveProducts.map((p) => p.id);
    if (productIds.length === 0) {
      setError("No hay productos seleccionados.");
      return;
    }

    let summaryLabel = "";
    let payload: Parameters<typeof bulkUpdatePricesAction>[0];

    if (mode === "set_exact") {
      const exactPriceGross = parseIntOnly(exactPriceInput);
      if (exactPriceGross <= 0) {
        setError("Ingresa un precio exacto mayor a $0.");
        return;
      }
      payload = { mode: "set_exact", productIds, exactPriceGross };
      summaryLabel = `fijados a ${formatCLP(exactPriceGross)}`;
    } else if (mode === "adjust_fixed") {
      const absDelta = parseIntOnly(fixedAmountInput);
      if (absDelta <= 0) {
        setError("Ingresa un monto de ajuste mayor a $0.");
        return;
      }
      const deltaAmount = absDelta * fixedSign;
      payload = { mode: "adjust_fixed", productIds, deltaAmount };
      summaryLabel = `${deltaAmount > 0 ? "+" : "-"}${formatCLP(absDelta)}`;
    } else {
      const absPct = Number.parseFloat(percentInput.replace(",", "."));
      if (!Number.isFinite(absPct) || absPct <= 0) {
        setError("Ingresa un porcentaje válido mayor a 0%.");
        return;
      }
      const percentDelta = absPct * percentSign;
      payload = { mode: "adjust_percent", productIds, percentDelta };
      summaryLabel = `${percentDelta > 0 ? "+" : ""}${percentDelta}% (redondeado a $10)`;
    }

    setSaving(true);
    try {
      const res = await bulkUpdatePricesAction(payload);
      if (!res.ok || !res.data) {
        setError(res.error ?? "No se pudieron actualizar los precios.");
        return;
      }
      await pullCatalogDelta();
      onSaved(res.data.updatedCount, summaryLabel);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[65] flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-[1px]">
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
        {/* Cabecera */}
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-900 px-5 py-4 text-white">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500 text-slate-950">
              <Tag className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-black">
                Cambiar Precio en Lote ({effectiveProducts.length}{" "}
                {effectiveProducts.length === 1 ? "producto" : "productos"})
              </h2>
              <p className="text-xs text-slate-300">
                Actualiza todos en una transacción atómica en Neon y sincroniza
                Caja al instante.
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

        <form onSubmit={handleSubmit} className="flex flex-1 flex-col overflow-hidden">
          <div className="flex-1 space-y-4 overflow-y-auto p-5">
            {error && (
              <div className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-semibold text-red-700">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {/* Selector de 3 modos */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {(
                [
                  {
                    id: "set_exact",
                    label: "Fijar Precio Exacto",
                    sub: "Ej. todos a $2.400",
                    icon: DollarSign,
                  },
                  {
                    id: "adjust_fixed",
                    label: "Sumar / Restar ($)",
                    sub: "Ej. +$100 o -$50 CLP",
                    icon: Diff,
                  },
                  {
                    id: "adjust_percent",
                    label: "Aplicar Porcentaje (%)",
                    sub: "Redondea a $10 CLP",
                    icon: Percent,
                  },
                ] as const
              ).map(({ id, label, sub, icon: Icon }) => {
                const active = mode === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      setMode(id);
                      setError(null);
                    }}
                    className={`flex cursor-pointer flex-col items-start rounded-xl border-2 p-3 text-left transition-colors ${
                      active
                        ? "border-slate-900 bg-slate-900 text-white"
                        : "border-slate-200 bg-slate-50 text-slate-800 hover:border-slate-400"
                    }`}
                  >
                    <Icon
                      className={`h-4 w-4 ${active ? "text-emerald-400" : "text-slate-500"}`}
                    />
                    <span className="mt-1.5 text-xs font-extrabold">
                      {label}
                    </span>
                    <span
                      className={`text-[11px] ${active ? "text-slate-300" : "text-slate-500"}`}
                    >
                      {sub}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Controles del modo activo */}
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              {mode === "set_exact" && (
                <div>
                  <label className="mb-1.5 block text-xs font-bold text-slate-700">
                    Nuevo Precio de Venta c/IVA 19% para todos los seleccionados
                  </label>
                  <div className="relative max-w-xs">
                    <span className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-base font-black text-slate-400">
                      $
                    </span>
                    <input
                      type="text"
                      inputMode="numeric"
                      autoFocus
                      value={exactPriceInput}
                      onChange={(e) =>
                        setExactPriceInput(e.target.value.replace(/[^\d]/g, ""))
                      }
                      placeholder="2400"
                      className="w-full rounded-xl border-2 border-slate-300 bg-white py-2.5 pr-4 pl-8 text-right text-lg font-black text-slate-950 tabular-nums focus:border-emerald-600 focus:outline-none"
                    />
                  </div>
                </div>
              )}

              {mode === "adjust_fixed" && (
                <div className="space-y-2.5">
                  <label className="block text-xs font-bold text-slate-700">
                    Monto fijo en pesos chilenos (CLP) a sumar o restar
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="inline-flex rounded-xl border border-slate-300 bg-white p-1">
                      <button
                        type="button"
                        onClick={() => setFixedSign(1)}
                        className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-extrabold ${
                          fixedSign === 1
                            ? "bg-emerald-600 text-white"
                            : "text-slate-600"
                        }`}
                      >
                        + Subir
                      </button>
                      <button
                        type="button"
                        onClick={() => setFixedSign(-1)}
                        className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-extrabold ${
                          fixedSign === -1
                            ? "bg-amber-600 text-white"
                            : "text-slate-600"
                        }`}
                      >
                        − Bajar
                      </button>
                    </div>

                    <div className="relative w-40">
                      <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm font-black text-slate-400">
                        $
                      </span>
                      <input
                        type="text"
                        inputMode="numeric"
                        value={fixedAmountInput}
                        onChange={(e) =>
                          setFixedAmountInput(
                            e.target.value.replace(/[^\d]/g, "")
                          )
                        }
                        className="w-full rounded-xl border-2 border-slate-300 bg-white py-2 pr-3 pl-7 text-right text-base font-black text-slate-950 tabular-nums focus:border-emerald-600 focus:outline-none"
                      />
                    </div>

                    <div className="flex gap-1.5">
                      {[50, 100, 200, 500].map((amt) => (
                        <button
                          key={amt}
                          type="button"
                          onClick={() => setFixedAmountInput(String(amt))}
                          className="cursor-pointer rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100"
                        >
                          ${amt}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {mode === "adjust_percent" && (
                <div className="space-y-2.5">
                  <label className="block text-xs font-bold text-slate-700">
                    Porcentaje de variación (cada precio se redondea
                    automáticamente a múltiplos de $10 CLP)
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="inline-flex rounded-xl border border-slate-300 bg-white p-1">
                      <button
                        type="button"
                        onClick={() => setPercentSign(1)}
                        className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-extrabold ${
                          percentSign === 1
                            ? "bg-emerald-600 text-white"
                            : "text-slate-600"
                        }`}
                      >
                        + Subir %
                      </button>
                      <button
                        type="button"
                        onClick={() => setPercentSign(-1)}
                        className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-extrabold ${
                          percentSign === -1
                            ? "bg-amber-600 text-white"
                            : "text-slate-600"
                        }`}
                      >
                        − Bajar %
                      </button>
                    </div>

                    <div className="relative w-32">
                      <input
                        type="text"
                        inputMode="decimal"
                        value={percentInput}
                        onChange={(e) =>
                          setPercentInput(
                            e.target.value.replace(/[^\d.,]/g, "")
                          )
                        }
                        className="w-full rounded-xl border-2 border-slate-300 bg-white py-2 pr-8 pl-3 text-right text-base font-black text-slate-950 tabular-nums focus:border-emerald-600 focus:outline-none"
                      />
                      <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm font-black text-slate-400">
                        %
                      </span>
                    </div>

                    <div className="flex gap-1.5">
                      {[5, 10, 15, 20].map((pct) => (
                        <button
                          key={pct}
                          type="button"
                          onClick={() => setPercentInput(String(pct))}
                          className="cursor-pointer rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100"
                        >
                          {pct}%
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Vista previa antes -> después */}
            <div>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-bold uppercase tracking-wide text-slate-500">
                  Vista Previa de Cambios ({previewRows.length})
                </div>
                {allCatalogProducts && allCatalogProducts.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowAddVariants((prev) => !prev)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-bold text-slate-700 hover:bg-slate-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {showAddVariants
                      ? "Ocultar buscador"
                      : "Agregar variantes del catálogo"}
                  </button>
                )}
              </div>

              {showAddVariants && allCatalogProducts && (
                <div className="mb-3 rounded-xl border border-sky-200 bg-sky-50/70 p-3 space-y-2">
                  <div className="relative">
                    <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={variantSearch}
                      onChange={(e) => setVariantSearch(e.target.value)}
                      placeholder="Buscar variantes (ej. Coca-Cola 1.5L)..."
                      className="w-full rounded-lg border border-sky-300 bg-white py-1.5 pr-3 pl-8 text-xs text-slate-900 focus:border-sky-600 focus:outline-none"
                    />
                  </div>
                  <div className="max-h-36 divide-y divide-sky-100 overflow-y-auto rounded-lg border border-sky-200 bg-white">
                    {variantCandidates.length === 0 ? (
                      <div className="p-2.5 text-center text-xs text-slate-500">
                        Sin variantes adicionales para mostrar.
                      </div>
                    ) : (
                      variantCandidates.map((cand) => {
                        const checked = extraProductIds.has(cand.id);
                        return (
                          <label
                            key={cand.id}
                            className="flex cursor-pointer items-center justify-between gap-2 px-3 py-1.5 text-xs hover:bg-sky-50"
                          >
                            <span className="flex items-center gap-2 font-semibold text-slate-800">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() =>
                                  setExtraProductIds((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(cand.id)) next.delete(cand.id);
                                    else next.add(cand.id);
                                    return next;
                                  })
                                }
                                className="accent-emerald-600"
                              />
                              {cand.name}
                            </span>
                            <span className="font-bold text-slate-600 tabular-nums">
                              {formatCLP(cand.salePriceGross)}
                            </span>
                          </label>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
              <div className="max-h-60 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200 bg-white">
                {previewRows.map(({ product, current, next, diff }) => (
                  <div
                    key={product.id}
                    className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-bold text-slate-900">
                        {product.name}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Costo neto: {formatCLP(product.costNet)} •{" "}
                        {product.pricingMode === "fixed_suggested"
                          ? "Precio Fijo"
                          : `Recargo +${product.targetMarginPercent ?? 30}%`}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 tabular-nums">
                      <span className="font-semibold text-slate-500 line-through">
                        {formatCLP(current)}
                      </span>
                      <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
                      <span className="text-sm font-black text-slate-950">
                        {formatCLP(next)}
                      </span>
                      <span
                        className={`min-w-[60px] rounded-full px-2 py-0.5 text-center text-[11px] font-bold ${
                          diff > 0
                            ? "bg-emerald-100 text-emerald-800"
                            : diff < 0
                              ? "bg-amber-100 text-amber-800"
                              : "bg-slate-100 text-slate-500"
                        }`}
                      >
                        {diff > 0
                          ? `+${formatCLP(diff)}`
                          : diff < 0
                            ? `-${formatCLP(Math.abs(diff))}`
                            : "Igual"}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Pie */}
          <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
            <button
              type="button"
              onClick={onClose}
              className="cursor-pointer rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-700 hover:bg-slate-100"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-black text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50"
            >
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              {saving
                ? "Aplicando cambios..."
                : `Guardar Nuevo Precio (${effectiveProducts.length})`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
