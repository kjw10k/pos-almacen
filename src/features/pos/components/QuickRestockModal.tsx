"use client";

import { Loader2, PackagePlus, X } from "lucide-react";
import type { FormEvent, RefObject } from "react";
import type { RestockModalState } from "../types";

interface QuickRestockModalProps {
  restockModal: RestockModalState;
  qtyInput: string;
  onChangeQtyInput: (value: string) => void;
  saving: boolean;
  error: string | null;
  onClearError: () => void;
  quickPresets?: number[];
  inputRef: RefObject<HTMLInputElement | null>;
  onSubmit: (e: FormEvent) => Promise<void>;
  onClose: () => void;
}

export function QuickRestockModal({
  restockModal,
  qtyInput,
  onChangeQtyInput,
  saving,
  error,
  onClearError,
  quickPresets = [6, 12, 24],
  inputRef,
  onSubmit,
  onClose,
}: QuickRestockModalProps) {
  const { product, desiredNextCartQty } = restockModal;
  const neededMin = Math.max(1, desiredNextCartQty - product.stock);
  const parsedAdd = qtyInput
    ? Number.parseInt(qtyInput.replace(/[^\d]/g, ""), 10) || 0
    : 0;
  const canSubmitRestock =
    !saving &&
    parsedAdd > 0 &&
    product.stock + parsedAdd >= desiredNextCartQty;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="restock-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-[1px]"
    >
      <div className="w-full max-w-md overflow-hidden rounded-3xl bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-900 px-5 py-4 text-white">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-400 text-slate-950">
              <PackagePlus className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2
                id="restock-modal-title"
                className="truncate text-base font-black leading-tight"
              >
                Sin stock disponible — {product.name}
              </h2>
              <p className="text-xs font-semibold text-slate-300 tabular-nums">
                Stock actual: {product.stock} un.
                {neededMin > 1 ? ` · Faltan ${neededMin} un.` : ""}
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

        <form onSubmit={(e) => void onSubmit(e)} className="space-y-4 p-5">
          <label
            htmlFor="quick-restock-qty"
            className="block text-sm font-bold text-slate-800"
          >
            ¿Cuántas unidades deseas agregar al inventario ahora?
          </label>

          <input
            id="quick-restock-qty"
            ref={inputRef}
            type="text"
            inputMode="numeric"
            autoComplete="off"
            value={qtyInput}
            onChange={(e) => {
              onChangeQtyInput(e.target.value.replace(/[^\d]/g, ""));
              if (error) onClearError();
            }}
            placeholder={`Ej. ${Math.max(10, neededMin)}`}
            className="h-16 w-full rounded-2xl border-2 border-slate-900 bg-white px-4 text-center text-4xl font-black text-slate-950 tabular-nums focus:border-emerald-600 focus:outline-none focus:ring-4 focus:ring-emerald-500/20"
          />

          <div className="grid grid-cols-3 gap-2">
            {quickPresets.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => {
                  onChangeQtyInput(String(preset));
                  onClearError();
                  inputRef.current?.focus();
                }}
                className={`h-12 cursor-pointer rounded-xl border-2 text-base font-black tabular-nums transition-colors ${
                  parsedAdd === preset
                    ? "border-emerald-600 bg-emerald-50 text-emerald-900"
                    : "border-slate-200 bg-slate-50 text-slate-900 hover:border-slate-400"
                }`}
              >
                +{preset}
              </button>
            ))}
          </div>

          {error && (
            <p className="rounded-xl bg-red-50 px-3 py-2 text-xs font-bold text-red-700">
              {error}
            </p>
          )}

          <div className="grid grid-cols-2 gap-2.5 pt-1">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="h-12 cursor-pointer rounded-xl border-2 border-slate-300 bg-white text-sm font-extrabold text-slate-700 hover:bg-slate-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={!canSubmitRestock}
              className="flex h-12 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-sm font-black text-white shadow-sm hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-500"
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              Agregar stock y sumar al carrito
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
