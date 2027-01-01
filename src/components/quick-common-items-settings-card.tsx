"use client";

import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Edit3,
  Plus,
  Recycle,
  RotateCcw,
  Save,
  Smartphone,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { updateQuickCommonItemsAction } from "@/actions/store";
import { resolveStoreConfig } from "@/config/verticals";
import { formatCLP } from "@/lib/currency";
import type { LocalStoreInfo } from "@/lib/offline/db";
import {
  buildQuickCommonItemLabel,
  DEFAULT_QUICK_COMMON_ITEMS,
  SALE_ITEM_TYPE_LABELS,
  type CommonSaleItemType,
  type QuickCommonItemPreset,
} from "@/lib/sale-item-types";
import { generateUUID } from "@/lib/uuid";

interface QuickCommonItemsSettingsCardProps {
  store: LocalStoreInfo | null;
  isOnline: boolean;
  onUpdated: (nextStore: LocalStoreInfo) => void;
}

const MAX_QUICK_ITEMS = 16;

export function QuickCommonItemsSettingsCard({
  store,
  isOnline,
  onUpdated,
}: QuickCommonItemsSettingsCardProps) {
  const [items, setItems] = useState<QuickCommonItemPreset[]>(() => [
    ...DEFAULT_QUICK_COMMON_ITEMS,
  ]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formType, setFormType] = useState<CommonSaleItemType>("DEPOSIT");
  const [formDescription, setFormDescription] = useState("");
  const [formPriceMode, setFormPriceMode] = useState<"fixed" | "open">("fixed");
  const [formPriceInput, setFormPriceInput] = useState("");
  const [formCommissionPct, setFormCommissionPct] = useState("4");

  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const userEditedRef = useRef(false);

  useEffect(() => {
    if (!store || userEditedRef.current) return;
    const resolved = store.storeConfig ?? resolveStoreConfig(store);
    setItems([...resolved.moduleConfigs.quickCommonItems]);
  }, [store]);

  function resetForm() {
    setEditingId(null);
    setFormType("DEPOSIT");
    setFormDescription("");
    setFormPriceMode("fixed");
    setFormPriceInput("");
    setFormCommissionPct("4");
  }

  function handleStartEdit(preset: QuickCommonItemPreset) {
    setEditingId(preset.id);
    setFormType(preset.itemType);
    setFormDescription(preset.description);
    if (preset.fixedPriceGross !== null) {
      setFormPriceMode("fixed");
      setFormPriceInput(String(preset.fixedPriceGross));
    } else {
      setFormPriceMode("open");
      setFormPriceInput("");
    }
    setFormCommissionPct(
      preset.defaultCommissionPercent !== null &&
        preset.defaultCommissionPercent !== undefined
        ? String(preset.defaultCommissionPercent)
        : "4"
    );
    setFeedback(null);
  }

  function handleSubmitItem(e: FormEvent) {
    e.preventDefault();
    setFeedback(null);

    const cleanDesc = formDescription.trim().slice(0, 120);
    if (!cleanDesc) {
      setFeedback({
        type: "error",
        text: "Ingresa una descripción para el acceso rápido.",
      });
      return;
    }

    let fixedPriceGross: number | null = null;
    if (formPriceMode === "fixed") {
      const parsed =
        Number.parseInt(formPriceInput.replace(/[^\d]/g, ""), 10) || 0;
      if (parsed < 1) {
        setFeedback({
          type: "error",
          text: "Ingresa un precio fijo mayor o igual a $1 CLP.",
        });
        return;
      }
      fixedPriceGross = parsed;
    }

    const commissionPct =
      formType === "SERVICE"
        ? Math.min(
            100,
            Math.max(
              0,
              Number.parseInt(formCommissionPct.replace(/[^\d]/g, "") || "0", 10)
            )
          )
        : null;

    if (!editingId && items.length >= MAX_QUICK_ITEMS) {
      setFeedback({
        type: "error",
        text: `Máximo ${MAX_QUICK_ITEMS} accesos rápidos por local.`,
      });
      return;
    }

    const nextPreset: QuickCommonItemPreset = {
      id: editingId ?? `custom-${generateUUID().slice(0, 8)}`,
      label: buildQuickCommonItemLabel(cleanDesc, fixedPriceGross),
      description: cleanDesc,
      itemType: formType,
      fixedPriceGross,
      ...(formType === "SERVICE"
        ? { defaultCommissionPercent: commissionPct }
        : {}),
    };

    userEditedRef.current = true;
    setDirty(true);
    if (editingId) {
      setItems((prev) =>
        prev.map((it) => (it.id === editingId ? nextPreset : it))
      );
    } else {
      setItems((prev) => [...prev, nextPreset]);
    }
    resetForm();
  }

  function handleMove(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= items.length) return;
    userEditedRef.current = true;
    setDirty(true);
    setFeedback(null);
    setItems((prev) => {
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(target, 0, moved);
      return copy;
    });
  }

  function handleDelete(id: string) {
    userEditedRef.current = true;
    setDirty(true);
    setFeedback(null);
    setItems((prev) => prev.filter((it) => it.id !== id));
    if (editingId === id) {
      resetForm();
    }
  }

  function handleRestoreDefaults() {
    userEditedRef.current = true;
    setDirty(true);
    setFeedback(null);
    setItems([...DEFAULT_QUICK_COMMON_ITEMS]);
    resetForm();
  }

  async function handleSaveAll() {
    setFeedback(null);
    if (!isOnline) {
      setFeedback({
        type: "error",
        text: "Sin internet para guardar los accesos rápidos.",
      });
      return;
    }

    setSaving(true);
    try {
      const res = await updateQuickCommonItemsAction(items);
      if (!res.ok || !res.data) {
        setFeedback({
          type: "error",
          text: res.error ?? "No se pudieron guardar los accesos rápidos.",
        });
        return;
      }
      userEditedRef.current = false;
      setDirty(false);
      onUpdated(res.data);
      setFeedback({
        type: "success",
        text: "Accesos rápidos guardados y sincronizados en Caja.",
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-100 text-amber-800">
            <Tag className="h-5 w-5" />
          </span>
          <div>
            <h2 className="text-base font-extrabold text-slate-900">
              Accesos Rápidos de Producto Común (Caja · F2)
            </h2>
            <p className="text-xs text-slate-500">
              Configura botones de 1 clic para envases, bolsas o recargas. Se
              sincronizan offline en Caja.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleRestoreDefaults}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Restaurar predeterminados
          </button>
          <button
            type="button"
            disabled={saving || !isOnline || !dirty}
            onClick={() => void handleSaveAll()}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-black text-white shadow-xs hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600"
          >
            <Save className="h-3.5 w-3.5" />
            {saving ? "Guardando..." : "Guardar Accesos Rápidos"}
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`mt-4 flex items-center gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-bold ${
            feedback.type === "success"
              ? "border-emerald-300 bg-emerald-50 text-emerald-900"
              : "border-red-300 bg-red-50 text-red-800"
          }`}
        >
          {feedback.type === "success" && (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      <div className="mt-4 grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Lista actual de accesos rápidos */}
        <div className="space-y-2 lg:col-span-7">
          <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wide text-slate-500">
            <span>Botones activos ({items.length}/{MAX_QUICK_ITEMS})</span>
            {dirty && (
              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-black text-amber-900">
                Cambios sin guardar
              </span>
            )}
          </div>

          {items.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-xs font-semibold text-slate-500">
              No hay accesos rápidos configurados. Agrega uno con el formulario
              o restaura los predeterminados.
            </div>
          ) : (
            <ul className="space-y-2">
              {items.map((preset, idx) => {
                const badgeClass =
                  preset.itemType === "DEPOSIT"
                    ? "bg-sky-100 text-sky-900"
                    : preset.itemType === "SERVICE"
                      ? "bg-violet-100 text-violet-900"
                      : "bg-amber-100 text-amber-900";
                const isEditing = editingId === preset.id;
                return (
                  <li
                    key={preset.id}
                    className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 ${
                      isEditing
                        ? "border-amber-400 bg-amber-50/70"
                        : "border-slate-200 bg-slate-50/60"
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-extrabold ${badgeClass}`}
                      >
                        {preset.itemType === "DEPOSIT" ? (
                          <Recycle className="h-3 w-3" />
                        ) : preset.itemType === "SERVICE" ? (
                          <Smartphone className="h-3 w-3" />
                        ) : (
                          <Tag className="h-3 w-3" />
                        )}
                        {SALE_ITEM_TYPE_LABELS[preset.itemType]}
                      </span>
                      <div className="min-w-0">
                        <div className="truncate text-sm font-bold text-slate-900">
                          {preset.description}
                        </div>
                        <div className="text-[11px] font-semibold text-slate-500 tabular-nums">
                          {preset.fixedPriceGross !== null
                            ? `Precio fijo: ${formatCLP(preset.fixedPriceGross)} (1 clic)`
                            : "Precio abierto (pide monto en Caja)"}
                          {preset.itemType === "SERVICE" &&
                            typeof preset.defaultCommissionPercent ===
                              "number" &&
                            ` · Comisión ${preset.defaultCommissionPercent}%`}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => handleMove(idx, -1)}
                        className="cursor-pointer rounded-lg p-1.5 text-slate-500 hover:bg-slate-200 disabled:opacity-30"
                        title="Subir"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === items.length - 1}
                        onClick={() => handleMove(idx, 1)}
                        className="cursor-pointer rounded-lg p-1.5 text-slate-500 hover:bg-slate-200 disabled:opacity-30"
                        title="Bajar"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleStartEdit(preset)}
                        className="cursor-pointer rounded-lg p-1.5 text-slate-600 hover:bg-slate-200"
                        title="Editar"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(preset.id)}
                        className="cursor-pointer rounded-lg p-1.5 text-red-600 hover:bg-red-50"
                        title="Eliminar"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Formulario agregar / editar acceso rápido */}
        <form
          onSubmit={handleSubmitItem}
          className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4 lg:col-span-5"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-extrabold uppercase tracking-wide text-slate-700">
              {editingId ? "Editar acceso rápido" : "Agregar nuevo acceso rápido"}
            </h3>
            {editingId && (
              <button
                type="button"
                onClick={resetForm}
                className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-bold text-slate-500 hover:text-slate-900"
              >
                <X className="h-3 w-3" />
                Cancelar edición
              </button>
            )}
          </div>

          <div>
            <label className="mb-1 block text-xs font-bold text-slate-700">
              Tipo contable
            </label>
            <select
              value={formType}
              onChange={(e) => {
                const next = e.target.value as CommonSaleItemType;
                setFormType(next);
                if (next === "SERVICE") {
                  setFormPriceMode("open");
                }
              }}
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-900 focus:border-emerald-600 focus:outline-none"
            >
              <option value="DEPOSIT">
                Envase retornable (Garantía · $0 ganancia)
              </option>
              <option value="AD_HOC">
                Producto vario (Suma a ventas de mercadería)
              </option>
              <option value="SERVICE">
                Recarga / Servicio (Solo comisión suma a ganancia)
              </option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-bold text-slate-700">
              Descripción / Nombre *
            </label>
            <input
              type="text"
              required
              maxLength={120}
              value={formDescription}
              onChange={(e) => setFormDescription(e.target.value)}
              placeholder={
                formType === "DEPOSIT"
                  ? "Ej. Envase retornable 1.5L"
                  : formType === "SERVICE"
                    ? "Ej. Recarga de cuenta..."
                    : "Ej. Bolsa, Hielo, Pan"
              }
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-bold text-slate-700">
              Precio en Caja
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setFormPriceMode("fixed")}
                className={`cursor-pointer rounded-lg border py-1.5 text-xs font-bold ${
                  formPriceMode === "fixed"
                    ? "border-slate-900 bg-slate-900 text-white"
                    : "border-slate-300 bg-white text-slate-700"
                }`}
              >
                Precio fijo (1 clic)
              </button>
              <button
                type="button"
                onClick={() => {
                  setFormPriceMode("open");
                  setFormPriceInput("");
                }}
                className={`cursor-pointer rounded-lg border py-1.5 text-xs font-bold ${
                  formPriceMode === "open"
                    ? "border-slate-900 bg-slate-900 text-white"
                    : "border-slate-300 bg-white text-slate-700"
                }`}
              >
                Precio abierto
              </button>
            </div>
          </div>

          {formPriceMode === "fixed" && (
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">
                Monto fijo (CLP) *
              </label>
              <input
                type="text"
                inputMode="numeric"
                required
                value={formPriceInput}
                onChange={(e) =>
                  setFormPriceInput(e.target.value.replace(/[^\d]/g, ""))
                }
                placeholder="1000"
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-right text-sm font-bold text-slate-900 tabular-nums focus:border-emerald-600 focus:outline-none"
              />
            </div>
          )}

          {formType === "SERVICE" && (
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">
                Comisión sugerida (%)
              </label>
              <input
                type="text"
                inputMode="numeric"
                value={formCommissionPct}
                onChange={(e) =>
                  setFormCommissionPct(e.target.value.replace(/[^\d]/g, ""))
                }
                placeholder="4"
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-right text-sm font-bold text-slate-900 tabular-nums focus:border-emerald-600 focus:outline-none"
              />
              <p className="mt-0.5 text-[11px] text-slate-500">
                Se calcula automáticamente sobre el monto en Caja (editable).
              </p>
            </div>
          )}

          <button
            type="submit"
            className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-black text-white hover:bg-slate-800"
          >
            <Plus className="h-4 w-4" />
            {editingId ? "Actualizar en la lista" : "Agregar a la lista"}
          </button>
        </form>
      </div>
    </section>
  );
}
