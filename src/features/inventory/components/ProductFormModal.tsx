"use client";

import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Loader2,
  X,
} from "lucide-react";
import type { StoreFeatureFlags } from "@/config/verticals";
import {
  breakdownGrossCLP,
  calculateSuggestedGrossFromMarginCLP,
  formatCLP,
  formatSurchargeLabel,
} from "@/lib/currency";
import type { LocalProduct } from "@/lib/offline/db";
import type { ProductFormState } from "../hooks/useProductForm";
import { parseIntField } from "../utils/inventory-utils";
import { VerticalProductFields } from "./VerticalProductFields";

interface ProductFormModalProps {
  form: ProductFormState;
  features: StoreFeatureFlags;
  isOnline: boolean;
  existingDepartments: string[];
  existingFamilies: string[];
  businessType?: string;
  onOpenStockModal: (product: LocalProduct) => void;
}

export function ProductFormModal({
  form,
  features,
  isOnline,
  existingDepartments,
  existingFamilies,
  businessType = "almacen",
  onOpenStockModal,
}: ProductFormModalProps) {
  if (!form.productModalOpen) return null;

  const saleType: "unit" | "bulk" | "perishable_unit" = form.formIsBulk
    ? "bulk"
    : form.formUnlimitedStock
      ? "perishable_unit"
      : "unit";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[1px]">
      <div className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <h2 className="text-lg font-black text-slate-900">
            {form.editingProduct ? "Editar Producto" : "Nuevo Producto"}
          </h2>
          <button
            type="button"
            onClick={form.closeProductModal}
            className="cursor-pointer rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={form.handleProductSubmit} className="space-y-4 p-5">
          {form.formError && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-bold text-red-700">
              {form.formError}
            </div>
          )}

          {/* 1. Tipo de venta */}
          {(() => {
            const showBulkOption =
              features.bulkWeight || Boolean(form.editingProduct?.isBulk);
            const saleOptions = (
              [
                {
                  id: "unit",
                  emoji: "📦",
                  label: "Unidad",
                  sub: "Stock normal",
                  visible: true,
                },
                {
                  id: "bulk",
                  emoji: "⚖️",
                  label: "Granel / Kilo",
                  sub: "∞ Ilimitado",
                  visible: showBulkOption,
                },
                {
                  id: "perishable_unit",
                  emoji: "🥬",
                  label: "Perecible Un.",
                  sub: "∞ Ilimitado",
                  visible: true,
                },
              ] as const
            ).filter((o) => o.visible);

            return (
              <div>
                <label className="mb-1.5 block text-xs font-extrabold uppercase tracking-wide text-slate-600">
                  Tipo de venta
                </label>
                <div
                  className={`grid gap-2 ${
                    saleOptions.length === 3 ? "grid-cols-3" : "grid-cols-2"
                  }`}
                >
                  {saleOptions.map((opt) => {
                    const active = saleType === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          if (opt.id === "unit") {
                            form.setFormUnlimitedStock(false);
                            form.setFormIsBulk(false);
                          } else if (opt.id === "bulk") {
                            form.setFormUnlimitedStock(true);
                            form.setFormIsBulk(true);
                          } else {
                            form.setFormUnlimitedStock(true);
                            form.setFormIsBulk(false);
                          }
                        }}
                        className={`flex cursor-pointer flex-col items-center rounded-xl border-2 px-2 py-2.5 text-center transition-colors ${
                          active
                            ? "border-emerald-600 bg-emerald-50 text-emerald-950"
                            : "border-slate-200 bg-white text-slate-700 hover:border-slate-400"
                        }`}
                      >
                        <span
                          className="text-lg leading-none"
                          aria-hidden="true"
                        >
                          {opt.emoji}
                        </span>
                        <span className="mt-1 text-xs font-black">
                          {opt.label}
                        </span>
                        <span className="text-[10px] font-semibold text-slate-500">
                          {opt.sub}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })()}

          {/* 2. Código de barras */}
          <div>
            <label className="mb-1 block text-xs font-bold text-slate-700">
              Código de barras
            </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={form.formBarcode}
                onChange={(e) => {
                  const val = e.target.value;
                  form.setFormBarcode(val);
                  if (isOnline && features.barcodeCamera) {
                    form.triggerManualOffLookup(val, false);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    const clean = form.formBarcode.trim();
                    form.setFormBarcode(clean);
                    if (isOnline && features.barcodeCamera) {
                      form.triggerManualOffLookup(clean, true);
                    }
                  }
                }}
                placeholder="Escanea o escribe (opcional)"
                className="min-w-0 flex-1 rounded-xl border border-slate-300 px-3.5 py-2.5 font-mono text-sm focus:border-emerald-600 focus:outline-none"
              />
              {features.barcodeCamera && (
                <button
                  type="button"
                  onClick={() => form.setBarcodeScannerOpen(true)}
                  className="inline-flex h-10 shrink-0 cursor-pointer items-center gap-1 rounded-xl border border-slate-300 bg-slate-50 px-3 text-xs font-extrabold text-slate-800 hover:border-emerald-600 hover:bg-emerald-50"
                >
                  <span aria-hidden="true">📷</span>
                  <span>Cámara</span>
                </button>
              )}
            </div>

            {form.duplicateBarcodeOwner && (
              <div className="mt-1.5 flex items-center gap-1.5 rounded-lg bg-red-50 px-3 py-1.5 text-xs font-bold text-red-800">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-600" />
                <span>
                  Ya usado por &ldquo;{form.duplicateBarcodeOwner.name}&rdquo;
                </span>
              </div>
            )}

            {form.offLoading && (
              <div className="mt-1.5 flex items-center gap-1.5 text-xs text-slate-500">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-600" />
                Buscando producto...
              </div>
            )}

            {form.offSuggestedName && (
              <div className="mt-1.5 flex items-center justify-between gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs text-emerald-950">
                <span className="truncate font-bold">
                  {form.offSuggestedName}
                </span>
                <button
                  type="button"
                  onClick={() => form.setFormName(form.offSuggestedName ?? "")}
                  className="shrink-0 cursor-pointer rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-extrabold text-white hover:bg-emerald-700"
                >
                  Usar
                </button>
              </div>
            )}
          </div>

          {/* 3. Nombre del producto */}
          <div>
            <label className="mb-1 block text-xs font-bold text-slate-700">
              Nombre del producto *
            </label>
            <input
              type="text"
              required
              value={form.formName}
              onChange={(e) => form.setFormName(e.target.value)}
              placeholder="Ej. Coca-Cola Original 1.5 L"
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-bold text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
          </div>

          {/* 4 y 5. Precio Costo (Neto o c/IVA) + Precio Venta (+25%, +30%, +40%) */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <div className="mb-1 flex items-center justify-between gap-1">
                <label className="text-xs font-bold text-slate-700">
                  Precio Costo
                </label>
                <div className="inline-flex rounded-lg border border-slate-300 bg-slate-100 p-0.5 text-[10px] font-extrabold">
                  {(["net", "gross"] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => form.setFormCostInputMode(m)}
                      className={`cursor-pointer rounded-md px-1.5 py-0.5 ${
                        form.formCostInputMode === m
                          ? "bg-slate-900 text-white"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      {m === "net" ? "Neto" : "c/IVA"}
                    </button>
                  ))}
                </div>
              </div>
              <div className="relative">
                <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm font-bold text-slate-400">
                  $
                </span>
                <input
                  type="text"
                  inputMode="numeric"
                  value={form.formCostNet}
                  onChange={(e) => {
                    const cleaned = e.target.value.replace(/[^\d]/g, "");
                    form.setFormCostNet(cleaned);
                    if (form.formPricingMode === "margin") {
                      const rawVal = parseIntField(cleaned);
                      const netVal =
                        form.formCostInputMode === "gross"
                          ? breakdownGrossCLP(rawVal).netAmount
                          : rawVal;
                      const marginVal = parseIntField(
                        form.formTargetMarginPercent
                      );
                      if (netVal > 0) {
                        form.setFormSalePriceGross(
                          String(
                            calculateSuggestedGrossFromMarginCLP(
                              netVal,
                              marginVal
                            )
                          )
                        );
                      }
                    }
                  }}
                  placeholder="0"
                  className="w-full rounded-xl border border-slate-300 py-2.5 pr-3 pl-7 text-right text-base font-black tabular-nums focus:border-emerald-600 focus:outline-none"
                />
              </div>
              {form.formCostInputMode === "gross" &&
                form.rawCostEntered > 0 && (
                  <div className="mt-1 text-right text-[11px] font-semibold text-slate-500 tabular-nums">
                    Neto: {formatCLP(form.previewCostNet)}
                  </div>
                )}
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between gap-1">
                <label className="text-xs font-bold text-slate-700">
                  Precio Venta (CLP) *
                </label>
                {form.previewCostNet > 0 && form.previewSaleGross > 0 && (
                  <span
                    className={`text-[11px] font-extrabold tabular-nums ${
                      form.previewMargin.profit < 0
                        ? "text-red-600"
                        : "text-emerald-700"
                    }`}
                  >
                    {formatSurchargeLabel(
                      form.previewCostNet,
                      form.previewSaleGross
                    )}
                  </span>
                )}
              </div>
              <div className="relative">
                <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm font-bold text-slate-400">
                  $
                </span>
                <input
                  type="text"
                  inputMode="numeric"
                  required
                  value={form.formSalePriceGross}
                  onChange={(e) =>
                    form.setFormSalePriceGross(
                      e.target.value.replace(/[^\d]/g, "")
                    )
                  }
                  placeholder="1990"
                  className="w-full rounded-xl border-2 border-emerald-500 py-2.5 pr-3 pl-7 text-right text-base font-black text-slate-950 tabular-nums focus:border-emerald-600 focus:outline-none"
                />
              </div>
              <div className="mt-1.5 grid grid-cols-3 gap-1.5">
                {[25, 30, 40].map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    disabled={form.previewCostNet <= 0}
                    onClick={() => {
                      form.setFormPricingMode("margin");
                      form.setFormTargetMarginPercent(String(pct));
                      if (form.previewCostNet > 0) {
                        form.setFormSalePriceGross(
                          String(
                            calculateSuggestedGrossFromMarginCLP(
                              form.previewCostNet,
                              pct
                            )
                          )
                        );
                      }
                    }}
                    className="cursor-pointer rounded-lg border border-slate-200 bg-slate-50 py-1 text-xs font-extrabold text-slate-800 hover:border-emerald-500 hover:bg-emerald-50 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    +{pct}%
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* 6. Stock actual (editable tanto al crear como al editar; oculto si es stock ilimitado) */}
          {!form.formUnlimitedStock && (
            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="text-xs font-bold text-slate-700">
                  Stock actual
                </label>
                {form.editingProduct && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = form.editingProduct;
                      form.closeProductModal();
                      if (target) onOpenStockModal(target);
                    }}
                    className="cursor-pointer text-xs font-extrabold text-emerald-700 hover:underline"
                  >
                    Entrada / Merma Kardex
                  </button>
                )}
              </div>
              <input
                type="text"
                inputMode="numeric"
                required
                value={form.formStock}
                onChange={(e) =>
                  form.setFormStock(e.target.value.replace(/[^\d]/g, ""))
                }
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-right text-base font-black tabular-nums focus:border-emerald-600 focus:outline-none"
              />
            </div>
          )}

          {/* Slot extensible por vertical (renderiza null para "almacen") */}
          <VerticalProductFields
            businessType={businessType}
            metadata={form.formMetadata}
            onChangeMetadata={form.setFormMetadata}
            disabled={form.formSaving}
          />

          {/* Desplegable colapsado: Opciones avanzadas (opcional) */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/70">
            <button
              type="button"
              onClick={() => form.setFormAdvancedOpen((v) => !v)}
              className="flex w-full cursor-pointer items-center justify-between px-3.5 py-2.5 text-xs font-extrabold text-slate-600 hover:text-slate-900"
            >
              <span>Opciones avanzadas (opcional)</span>
              {form.formAdvancedOpen ? (
                <ChevronUp className="h-4 w-4" />
              ) : (
                <ChevronDown className="h-4 w-4" />
              )}
            </button>

            {form.formAdvancedOpen && (
              <div className="space-y-3 border-t border-slate-200 p-3.5">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-bold text-slate-600">
                      Departamento
                    </label>
                    <input
                      type="text"
                      list="existing-departments-datalist"
                      maxLength={80}
                      value={form.formDepartment}
                      onChange={(e) => form.setFormDepartment(e.target.value)}
                      placeholder="Ej. Bebidas, Abarrotes"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold focus:border-emerald-600 focus:outline-none"
                    />
                    <datalist id="existing-departments-datalist">
                      {existingDepartments.map((dep) => (
                        <option key={dep} value={dep} />
                      ))}
                    </datalist>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-bold text-slate-600">
                      Familia de producto
                    </label>
                    <input
                      type="text"
                      list="existing-families-datalist"
                      maxLength={120}
                      value={form.formFamilyGroup}
                      onChange={(e) => form.setFormFamilyGroup(e.target.value)}
                      placeholder="Ej. Coca-Cola 3 L"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold focus:border-purple-600 focus:outline-none"
                    />
                    <datalist id="existing-families-datalist">
                      {existingFamilies.map((fam) => (
                        <option key={fam} value={fam} />
                      ))}
                    </datalist>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  {!form.formUnlimitedStock && (
                    <div>
                      <label className="mb-1 block text-xs font-bold text-slate-600">
                        Stock mínimo (alerta)
                      </label>
                      <input
                        type="text"
                        inputMode="numeric"
                        value={form.formMinStock}
                        onChange={(e) =>
                          form.setFormMinStock(
                            e.target.value.replace(/[^\d]/g, "")
                          )
                        }
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-right text-xs font-bold tabular-nums focus:border-emerald-600 focus:outline-none"
                      />
                    </div>
                  )}

                  <div className={form.formUnlimitedStock ? "col-span-2" : ""}>
                    <label className="mb-1 block text-xs font-bold text-slate-600">
                      Regla de precio
                    </label>
                    <div className="grid grid-cols-2 gap-1 rounded-lg border border-slate-300 bg-white p-0.5 text-[11px] font-extrabold">
                      <button
                        type="button"
                        onClick={() => form.setFormPricingMode("margin")}
                        className={`cursor-pointer rounded-md py-1.5 ${
                          form.formPricingMode === "margin"
                            ? "bg-emerald-600 text-white"
                            : "text-slate-600"
                        }`}
                      >
                        Por margen
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          form.setFormPricingMode("fixed_suggested")
                        }
                        className={`cursor-pointer rounded-md py-1.5 ${
                          form.formPricingMode === "fixed_suggested"
                            ? "bg-amber-600 text-white"
                            : "text-slate-600"
                        }`}
                      >
                        Precio fijo
                      </button>
                    </div>
                  </div>
                </div>

                {form.editingProduct && (
                  <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-700">
                    <input
                      type="checkbox"
                      checked={form.formIsActive}
                      onChange={(e) => form.setFormIsActive(e.target.checked)}
                      className="h-4 w-4 rounded accent-emerald-600"
                    />
                    Producto activo en Caja
                  </label>
                )}
              </div>
            )}
          </div>

          <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={form.closeProductModal}
              className="cursor-pointer rounded-xl border border-slate-300 px-4 py-2.5 text-sm font-bold text-slate-700 hover:bg-slate-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={form.formSaving}
              className="cursor-pointer rounded-xl bg-emerald-600 px-6 py-2.5 text-sm font-black text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {form.formSaving
                ? "Guardando..."
                : form.editingProduct
                  ? "Guardar"
                  : "Crear Producto"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
