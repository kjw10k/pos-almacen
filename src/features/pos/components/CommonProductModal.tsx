"use client";

import {
  Banknote,
  ChevronDown,
  ChevronUp,
  Minus,
  Plus,
  Recycle,
  RotateCcw,
  Smartphone,
  Tag,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { formatCLP } from "@/lib/currency";
import {
  DEFAULT_QUICK_COMMON_ITEMS,
  type CommonSaleItemType,
  type QuickCommonItemPreset,
} from "@/lib/sale-item-types";

export interface CommonProductConfirmInput {
  name: string;
  itemType: CommonSaleItemType;
  unitPriceGross: number;
  quantity: number;
  unitCostNet: number | null;
  unitCommissionAmount: number | null;
}

export interface DepositReturnInput {
  description: string;
  unitAmount: number;
  quantity: number;
}

interface CommonProductModalProps {
  open: boolean;
  quickItems?: readonly QuickCommonItemPreset[];
  onClose: () => void;
  onConfirm: (input: CommonProductConfirmInput) => void;
  onReturnDeposit: (input: DepositReturnInput) => Promise<void> | void;
}

const ITEM_TYPE_OPTIONS: ReadonlyArray<{
  id: CommonSaleItemType;
  label: string;
  hint: string;
}> = [
  {
    id: "AD_HOC",
    label: "Producto vario",
    hint: "Suma a ventas de mercadería",
  },
  {
    id: "DEPOSIT",
    label: "Envase",
    hint: "Garantía en caja ($0 ganancia)",
  },
  {
    id: "SERVICE",
    label: "Recarga / Servicio",
    hint: "Solo la comisión suma a ganancia",
  },
];

export function CommonProductModal({
  open,
  quickItems = DEFAULT_QUICK_COMMON_ITEMS,
  onClose,
  onConfirm,
  onReturnDeposit,
}: CommonProductModalProps) {
  const [modalMode, setModalMode] = useState<"charge" | "return_deposit">(
    "charge"
  );
  const [itemType, setItemType] = useState<CommonSaleItemType>("AD_HOC");
  const [name, setName] = useState("");
  const [priceInput, setPriceInput] = useState("");
  const [quantityInput, setQuantityInput] = useState("1");
  const [showOptionalCost, setShowOptionalCost] = useState(false);
  const [costInput, setCostInput] = useState("");
  const [commissionInput, setCommissionInput] = useState("");
  const [autoCommissionPercent, setAutoCommissionPercent] = useState<
    number | null
  >(null);
  const [returningDeposit, setReturningDeposit] = useState(false);

  const nameInputRef = useRef<HTMLInputElement>(null);
  const priceInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setModalMode("charge");
    setItemType("AD_HOC");
    setName("");
    setPriceInput("");
    setQuantityInput("1");
    setShowOptionalCost(false);
    setCostInput("");
    setCommissionInput("");
    setAutoCommissionPercent(null);
    setReturningDeposit(false);
    const timer = window.setTimeout(() => {
      nameInputRef.current?.focus();
    }, 20);
    return () => window.clearTimeout(timer);
  }, [open]);

  if (!open) return null;

  const depositPresets = quickItems.filter((p) => p.itemType === "DEPOSIT");

  const parsedPrice = Number.parseInt(priceInput.replace(/[^\d]/g, ""), 10) || 0;
  const parsedQty = Math.max(
    1,
    Number.parseInt(quantityInput.replace(/[^\d]/g, ""), 10) || 1
  );
  const parsedCostNet =
    showOptionalCost && costInput.trim().length > 0
      ? Number.parseInt(costInput.replace(/[^\d]/g, ""), 10)
      : null;
  const parsedCommission =
    itemType === "SERVICE"
      ? Number.parseInt(commissionInput.replace(/[^\d]/g, ""), 10) || 0
      : null;

  const subtotal = parsedPrice * parsedQty;
  const effectiveName =
    name.trim() ||
    (itemType === "AD_HOC"
      ? "Varios"
      : itemType === "DEPOSIT"
        ? "Envase retornable"
        : "Servicio");
  const canSubmit = parsedPrice >= 1 && parsedQty >= 1;

  function handlePresetClick(preset: QuickCommonItemPreset) {
    if (preset.fixedPriceGross !== null) {
      onConfirm({
        name: preset.description,
        itemType: preset.itemType,
        unitPriceGross: preset.fixedPriceGross,
        quantity: 1,
        unitCostNet: null,
        unitCommissionAmount:
          preset.itemType === "SERVICE"
            ? Math.round(
                (preset.fixedPriceGross *
                  (preset.defaultCommissionPercent ?? 0)) /
                  100
              )
            : null,
      });
      return;
    }

    setItemType(preset.itemType);
    setName(preset.description);
    setPriceInput("");
    setQuantityInput("1");
    setShowOptionalCost(false);
    setCostInput("");
    const pct = preset.defaultCommissionPercent ?? null;
    setAutoCommissionPercent(pct);
    setCommissionInput("");
    window.setTimeout(() => {
      priceInputRef.current?.focus();
      priceInputRef.current?.select();
    }, 15);
  }

  function handlePriceChange(rawValue: string) {
    const digits = rawValue.replace(/[^\d]/g, "");
    setPriceInput(digits);
    if (itemType === "SERVICE" && autoCommissionPercent !== null) {
      const nextPrice = Number.parseInt(digits, 10) || 0;
      if (nextPrice > 0) {
        const estimated = Math.round((nextPrice * autoCommissionPercent) / 100);
        setCommissionInput(String(estimated));
      } else {
        setCommissionInput("");
      }
    }
  }

  function handleSelectType(nextType: CommonSaleItemType) {
    setItemType(nextType);
    setAutoCommissionPercent(null);
    if (nextType !== "AD_HOC") {
      setShowOptionalCost(false);
      setCostInput("");
    }
    if (nextType !== "SERVICE") {
      setCommissionInput("");
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;

    if (modalMode === "return_deposit") {
      if (returningDeposit) return;
      setReturningDeposit(true);
      try {
        await onReturnDeposit({
          description: name.trim() || "Devolución envase retornable",
          unitAmount: parsedPrice,
          quantity: parsedQty,
        });
      } finally {
        setReturningDeposit(false);
      }
      return;
    }

    onConfirm({
      name: effectiveName,
      itemType,
      unitPriceGross: parsedPrice,
      quantity: parsedQty,
      unitCostNet:
        itemType === "AD_HOC" &&
        parsedCostNet !== null &&
        Number.isFinite(parsedCostNet) &&
        parsedCostNet >= 0
          ? parsedCostNet
          : null,
      unitCommissionAmount:
        itemType === "SERVICE" ? Math.max(0, parsedCommission ?? 0) : null,
    });
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="common-product-modal-title"
        className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-3xl bg-white shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-amber-200 bg-amber-50 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-500 text-slate-950">
              <Tag className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <h2
                id="common-product-modal-title"
                className="text-lg font-black text-slate-900"
              >
                Producto Común / Rápido
              </h2>
              <p className="text-xs font-medium text-slate-600">
                Envases, recargas o productos sin inventario (clasificados en
                estadísticas)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-xl p-1.5 text-slate-500 hover:bg-amber-100 hover:text-slate-900"
            aria-label="Cerrar producto común"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 p-5">
          {/* Selector principal: Cobrar/Agregar vs Devolver garantía */}
          <div className="grid grid-cols-2 gap-1.5 rounded-2xl bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => {
                setModalMode("charge");
                setName("");
                setPriceInput("");
                setQuantityInput("1");
              }}
              className={`inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-black transition-colors ${
                modalMode === "charge"
                  ? "bg-white text-slate-900 shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Cobrar / Agregar
            </button>
            <button
              type="button"
              onClick={() => {
                setModalMode("return_deposit");
                setName("");
                setPriceInput("");
                setQuantityInput("1");
                window.setTimeout(() => priceInputRef.current?.focus(), 20);
              }}
              className={`inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-black transition-colors ${
                modalMode === "return_deposit"
                  ? "bg-sky-700 text-white shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Devolver garantía
            </button>
          </div>

          {modalMode === "return_deposit" ? (
            <div className="space-y-3">
              {depositPresets.length > 0 && (
                <div>
                  <div className="mb-1.5 text-[11px] font-extrabold uppercase tracking-wider text-slate-500">
                    Envases configurados
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {depositPresets.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => {
                          setName(`Devolución ${preset.description}`);
                          setPriceInput(
                            preset.fixedPriceGross !== null
                              ? String(preset.fixedPriceGross)
                              : ""
                          );
                          setQuantityInput("1");
                        }}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-sky-300 bg-sky-50 px-3 py-1.5 text-xs font-extrabold text-sky-950 hover:bg-sky-100"
                      >
                        <Recycle className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{preset.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <label
                  htmlFor="return-deposit-desc"
                  className="mb-1 block text-xs font-extrabold tracking-wide text-slate-700 uppercase"
                >
                  Descripción{" "}
                  <span className="font-semibold normal-case text-slate-400">
                    (opcional, por defecto &ldquo;Devolución envase
                    retornable&rdquo;)
                  </span>
                </label>
                <input
                  ref={nameInputRef}
                  id="return-deposit-desc"
                  type="text"
                  maxLength={120}
                  autoComplete="off"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Ej. Devolución envase retornable 1.5L"
                  className="w-full rounded-xl border-2 border-slate-300 bg-slate-50 px-4 py-2.5 text-base font-bold text-slate-900 focus:border-sky-600 focus:bg-white focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="return-deposit-price"
                    className="mb-1 block text-xs font-extrabold tracking-wide text-slate-700 uppercase"
                  >
                    Monto unitario a devolver (CLP) *
                  </label>
                  <div className="relative">
                    <span className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-base font-black text-slate-500">
                      $
                    </span>
                    <input
                      ref={priceInputRef}
                      id="return-deposit-price"
                      type="text"
                      inputMode="numeric"
                      required
                      autoComplete="off"
                      value={priceInput}
                      onChange={(e) =>
                        setPriceInput(e.target.value.replace(/[^\d]/g, ""))
                      }
                      placeholder="500"
                      className="w-full rounded-xl border-2 border-slate-300 bg-slate-50 py-2.5 pr-3.5 pl-8 text-right text-xl font-black text-slate-900 tabular-nums focus:border-sky-600 focus:bg-white focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="return-deposit-qty"
                    className="mb-1 block text-xs font-extrabold tracking-wide text-slate-700 uppercase"
                  >
                    Cantidad de envases
                  </label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setQuantityInput(String(Math.max(1, parsedQty - 1)))
                      }
                      className="flex h-[48px] w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl border-2 border-slate-300 bg-white text-slate-800 hover:bg-slate-100"
                      aria-label="Disminuir cantidad"
                    >
                      <Minus className="h-4 w-4" aria-hidden="true" />
                    </button>
                    <input
                      id="return-deposit-qty"
                      type="text"
                      inputMode="numeric"
                      autoComplete="off"
                      value={quantityInput}
                      onChange={(e) =>
                        setQuantityInput(e.target.value.replace(/[^\d]/g, ""))
                      }
                      className="h-[48px] w-full rounded-xl border-2 border-slate-300 bg-slate-50 px-2 text-center text-xl font-black text-slate-900 tabular-nums focus:border-sky-600 focus:bg-white focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setQuantityInput(String(parsedQty + 1))}
                      className="flex h-[48px] w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl border-2 border-slate-300 bg-white text-slate-800 hover:bg-slate-100"
                      aria-label="Aumentar cantidad"
                    >
                      <Plus className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between rounded-xl border border-sky-300 bg-sky-50/70 px-4 py-3">
                <span className="text-xs font-bold uppercase tracking-wide text-sky-900">
                  Efectivo a entregar al cliente
                </span>
                <span className="text-xl font-black text-sky-950 tabular-nums">
                  -{formatCLP(subtotal)}
                </span>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className="cursor-pointer rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-700 hover:bg-slate-100"
                >
                  Cancelar (Esc)
                </button>
                <button
                  type="submit"
                  disabled={!canSubmit || returningDeposit}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-sky-700 px-5 py-2.5 text-sm font-black text-white shadow-sm hover:bg-sky-800 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600"
                >
                  <Banknote className="h-4 w-4" aria-hidden="true" />
                  {returningDeposit
                    ? "Registrando..."
                    : `Entregar ${formatCLP(subtotal)} en Efectivo`}
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Sección superior: Accesos rápidos preconfigurados */}
          {quickItems.length > 0 && (
            <div>
              <div className="mb-1.5 text-[11px] font-extrabold uppercase tracking-wider text-slate-500">
                Accesos rápidos (1 clic)
              </div>
              <div className="flex flex-wrap gap-1.5">
                {quickItems.map((preset) => {
                  const pillStyle =
                    preset.itemType === "DEPOSIT"
                      ? "border-sky-300 bg-sky-50 text-sky-950 hover:bg-sky-100"
                      : preset.itemType === "SERVICE"
                        ? "border-violet-300 bg-violet-50 text-violet-950 hover:bg-violet-100"
                        : "border-amber-300 bg-amber-50 text-amber-950 hover:bg-amber-100";
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => handlePresetClick(preset)}
                      className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-extrabold transition-colors ${pillStyle}`}
                    >
                      {preset.itemType === "DEPOSIT" ? (
                        <Recycle className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : preset.itemType === "SERVICE" ? (
                        <Smartphone
                          className="h-3.5 w-3.5"
                          aria-hidden="true"
                        />
                      ) : (
                        <Tag className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span>{preset.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="border-t border-slate-100 pt-3">
            {/* Selector compacto de tipo contable */}
            <div className="mb-3 grid grid-cols-3 gap-1.5">
              {ITEM_TYPE_OPTIONS.map((opt) => {
                const active = itemType === opt.id;
                const activeClasses =
                  opt.id === "DEPOSIT"
                    ? "border-sky-600 bg-sky-600 text-white"
                    : opt.id === "SERVICE"
                      ? "border-violet-600 bg-violet-600 text-white"
                      : "border-amber-600 bg-amber-500 text-slate-950";
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => handleSelectType(opt.id)}
                    className={`cursor-pointer rounded-xl border-2 px-2.5 py-2 text-center text-xs font-black transition-colors ${
                      active
                        ? activeClasses
                        : "border-slate-200 bg-white text-slate-700 hover:border-slate-400"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            <div className="space-y-3">
              <div>
                <label
                  htmlFor="common-product-name"
                  className="mb-1 block text-xs font-extrabold tracking-wide text-slate-700 uppercase"
                >
                  Descripción / Nombre{" "}
                  <span className="font-semibold normal-case text-slate-400">
                    (opcional, por defecto &ldquo;
                    {itemType === "AD_HOC"
                      ? "Varios"
                      : itemType === "DEPOSIT"
                        ? "Envase retornable"
                        : "Servicio"}
                    &rdquo;)
                  </span>
                </label>
                <input
                  ref={nameInputRef}
                  id="common-product-name"
                  type="text"
                  maxLength={120}
                  autoComplete="off"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={
                    itemType === "DEPOSIT"
                      ? "Ej. Envase retornable 2L"
                      : itemType === "SERVICE"
                        ? "Ej. Recarga de cuenta..."
                        : "Ej. Pan suelto, Hielo, Varios..."
                  }
                  className="w-full rounded-xl border-2 border-slate-300 bg-slate-50 px-4 py-2.5 text-base font-bold text-slate-900 focus:border-amber-500 focus:bg-white focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="common-product-price"
                    className="mb-1 block text-xs font-extrabold tracking-wide text-slate-700 uppercase"
                  >
                    Precio unitario (CLP) *
                  </label>
                  <div className="relative">
                    <span className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-base font-black text-slate-500">
                      $
                    </span>
                    <input
                      ref={priceInputRef}
                      id="common-product-price"
                      type="text"
                      inputMode="numeric"
                      required
                      autoComplete="off"
                      value={priceInput}
                      onChange={(e) => handlePriceChange(e.target.value)}
                      placeholder="1000"
                      className="w-full rounded-xl border-2 border-slate-300 bg-slate-50 py-2.5 pr-3.5 pl-8 text-right text-xl font-black text-slate-900 tabular-nums focus:border-amber-500 focus:bg-white focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="common-product-qty"
                    className="mb-1 block text-xs font-extrabold tracking-wide text-slate-700 uppercase"
                  >
                    Cantidad
                  </label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setQuantityInput(String(Math.max(1, parsedQty - 1)))
                      }
                      className="flex h-[48px] w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl border-2 border-slate-300 bg-white text-slate-800 hover:bg-slate-100"
                      aria-label="Disminuir cantidad"
                    >
                      <Minus className="h-4 w-4" aria-hidden="true" />
                    </button>
                    <input
                      id="common-product-qty"
                      type="text"
                      inputMode="numeric"
                      autoComplete="off"
                      value={quantityInput}
                      onChange={(e) =>
                        setQuantityInput(e.target.value.replace(/[^\d]/g, ""))
                      }
                      className="h-[48px] w-full rounded-xl border-2 border-slate-300 bg-slate-50 px-2 text-center text-xl font-black text-slate-900 tabular-nums focus:border-amber-500 focus:bg-white focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setQuantityInput(String(parsedQty + 1))}
                      className="flex h-[48px] w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl border-2 border-slate-300 bg-white text-slate-800 hover:bg-slate-100"
                      aria-label="Aumentar cantidad"
                    >
                      <Plus className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </div>

              {/* Campo contextual según tipo contable */}
              {itemType === "SERVICE" && (
                <div className="rounded-xl border border-violet-200 bg-violet-50/70 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="common-product-commission"
                      className="text-xs font-extrabold uppercase tracking-wide text-violet-900"
                    >
                      Comisión unitaria ganada (CLP)
                    </label>
                    {autoCommissionPercent !== null && (
                      <span className="text-[11px] font-bold text-violet-700">
                        Auto {autoCommissionPercent}% (editable)
                      </span>
                    )}
                  </div>
                  <div className="relative mt-1.5">
                    <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm font-black text-violet-700">
                      $
                    </span>
                    <input
                      id="common-product-commission"
                      type="text"
                      inputMode="numeric"
                      autoComplete="off"
                      value={commissionInput}
                      onChange={(e) => {
                        setAutoCommissionPercent(null);
                        setCommissionInput(e.target.value.replace(/[^\d]/g, ""));
                      }}
                      placeholder="0"
                      className="w-full rounded-lg border border-violet-300 bg-white py-2 pr-3 pl-7 text-right text-base font-black text-violet-950 tabular-nums focus:border-violet-600 focus:outline-none"
                    />
                  </div>
                  <p className="mt-1 text-[11px] font-medium text-violet-900/80">
                    El monto total entra a caja; solo esta comisión suma a tu
                    ganancia estimada.
                  </p>
                </div>
              )}

              {itemType === "DEPOSIT" && (
                <div className="rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2.5 text-xs font-semibold text-sky-950">
                  Se cobra en caja como <strong>garantía de envase</strong>: no
                  infla tus ventas de mercadería ni suma ganancia ($0).
                </div>
              )}

              {itemType === "AD_HOC" && (
                <div>
                  <button
                    type="button"
                    onClick={() => setShowOptionalCost((v) => !v)}
                    className="inline-flex cursor-pointer items-center gap-1 text-xs font-bold text-slate-600 hover:text-slate-900"
                  >
                    {showOptionalCost ? (
                      <ChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )}
                    <span>Costo neto estimado (opcional)</span>
                  </button>
                  {showOptionalCost && (
                    <div className="mt-1.5 rounded-xl border border-slate-200 bg-slate-50 p-3">
                      <div className="relative">
                        <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm font-black text-slate-500">
                          $
                        </span>
                        <input
                          type="text"
                          inputMode="numeric"
                          autoComplete="off"
                          value={costInput}
                          onChange={(e) =>
                            setCostInput(e.target.value.replace(/[^\d]/g, ""))
                          }
                          placeholder="500"
                          className="w-full rounded-lg border border-slate-300 bg-white py-2 pr-3 pl-7 text-right text-sm font-bold text-slate-900 tabular-nums focus:border-amber-500 focus:outline-none"
                        />
                      </div>
                      <p className="mt-1 text-[11px] text-slate-500">
                        Dejar vacío si no conoces el costo; así no infla tu
                        ganancia estimada.
                      </p>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
            <div>
              <div className="text-xs font-bold uppercase tracking-wide text-slate-600">
                Subtotal a cobrar
              </div>
              {itemType === "SERVICE" && (parsedCommission ?? 0) > 0 && (
                <div className="text-[11px] font-bold text-violet-700 tabular-nums">
                  Comisión estimada:{" "}
                  {formatCLP((parsedCommission ?? 0) * parsedQty)}
                </div>
              )}
            </div>
            <span className="text-xl font-black text-slate-950 tabular-nums">
              {formatCLP(subtotal)}
            </span>
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="cursor-pointer rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-700 hover:bg-slate-100"
            >
              Cancelar (Esc)
            </button>
            <button
              type="submit"
              disabled={!canSubmit}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-black text-white shadow-sm hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Agregar al Carrito
            </button>
          </div>
            </>
          )}
        </form>
      </div>
    </div>
  );
}
