"use client";

import { Scale, X } from "lucide-react";
import type { RefObject } from "react";
import { formatCLP } from "@/lib/currency";
import type { LocalProduct } from "@/lib/offline/db";
import { formatWeightKg } from "../utils/cart-utils";

interface BulkWeightModalProps {
  product: LocalProduct;
  inputMode: "weight" | "amount";
  onChangeInputMode: (mode: "weight" | "amount") => void;
  weightInput: string;
  onChangeWeightInput: (value: string) => void;
  amountInput: string;
  onChangeAmountInput: (value: string) => void;
  amountPresets?: number[];
  inputRef: RefObject<HTMLInputElement | null>;
  onConfirm: (
    product: LocalProduct,
    weightKg: number,
    exactAmountOverride?: number
  ) => void;
  onClose: () => void;
}

export function BulkWeightModal({
  product,
  inputMode,
  onChangeInputMode,
  weightInput,
  onChangeWeightInput,
  amountInput,
  onChangeAmountInput,
  amountPresets = [500, 1000, 2000, 3000],
  inputRef,
  onConfirm,
  onClose,
}: BulkWeightModalProps) {
  const pricePerKg = product.salePriceGross;
  const parsedKg = Number.parseFloat(weightInput.replace(",", "."));
  const parsedPesos = Number.parseInt(amountInput.replace(/[^\d]/g, ""), 10);

  const effectiveKg =
    inputMode === "amount"
      ? Number.isFinite(parsedPesos) && parsedPesos > 0 && pricePerKg > 0
        ? Math.max(0.001, Math.round((parsedPesos / pricePerKg) * 1000) / 1000)
        : 0
      : Number.isFinite(parsedKg) && parsedKg > 0
        ? Math.round(parsedKg * 1000) / 1000
        : 0;

  const effectiveTotal =
    inputMode === "amount"
      ? Number.isFinite(parsedPesos) && parsedPesos > 0
        ? parsedPesos
        : 0
      : effectiveKg > 0
        ? Math.round(effectiveKg * pricePerKg)
        : 0;

  const canSubmitBulk = effectiveKg > 0 && effectiveTotal > 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-[1px]">
      <div className="w-full max-w-md overflow-hidden rounded-3xl bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-900 px-5 py-4 text-white">
          <div className="flex items-center gap-2.5">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500 text-slate-950">
              <Scale className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-black leading-tight">
                {product.name}
              </h2>
              <p className="text-xs font-semibold text-emerald-300 tabular-nums">
                {formatCLP(pricePerKg)} por kilo · Venta a granel
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-lg p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white"
            aria-label="Cerrar calculadora de peso"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!canSubmitBulk) return;
            onConfirm(
              product,
              effectiveKg,
              inputMode === "amount" ? effectiveTotal : undefined
            );
          }}
          className="space-y-4 p-5"
        >
          {/* Conmutador: Por Monto ($ CLP) vs Por Peso (kg) */}
          <div className="grid grid-cols-2 gap-2 rounded-2xl bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => {
                onChangeInputMode("amount");
                setTimeout(() => inputRef.current?.focus(), 20);
              }}
              className={`cursor-pointer rounded-xl py-2.5 text-sm font-black transition-colors ${
                inputMode === "amount"
                  ? "bg-emerald-600 text-white shadow-xs"
                  : "text-slate-700 hover:text-slate-950"
              }`}
            >
              💵 Por Monto ($)
            </button>
            <button
              type="button"
              onClick={() => {
                onChangeInputMode("weight");
                setTimeout(() => inputRef.current?.focus(), 20);
              }}
              className={`cursor-pointer rounded-xl py-2.5 text-sm font-black transition-colors ${
                inputMode === "weight"
                  ? "bg-slate-900 text-white shadow-xs"
                  : "text-slate-700 hover:text-slate-950"
              }`}
            >
              ⚖️ Por Peso (kg)
            </button>
          </div>

          {inputMode === "amount" ? (
            <div className="space-y-3">
              <div>
                <label
                  htmlFor="bulk-amount-input"
                  className="mb-1.5 block text-sm font-bold text-slate-700"
                >
                  ¿Cuánto pidió el cliente en pesos?
                </label>
                <div className="relative">
                  <span className="pointer-events-none absolute inset-y-0 left-4 flex items-center text-2xl font-black text-slate-400">
                    $
                  </span>
                  <input
                    id="bulk-amount-input"
                    ref={inputRef}
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    value={amountInput}
                    onChange={(e) => {
                      const digits = e.target.value.replace(/[^\d]/g, "");
                      onChangeAmountInput(digits);
                      const p = digits ? Number.parseInt(digits, 10) : 0;
                      if (p > 0 && pricePerKg > 0) {
                        onChangeWeightInput(
                          String(Math.round((p / pricePerKg) * 1000) / 1000)
                        );
                      } else {
                        onChangeWeightInput("");
                      }
                    }}
                    placeholder="Ej. 1000"
                    className="h-16 w-full rounded-2xl border-2 border-emerald-500 bg-white pr-4 pl-10 text-right text-3xl font-black text-slate-950 tabular-nums focus:outline-none focus:ring-4 focus:ring-emerald-500/20"
                  />
                </div>
              </div>

              <div className="grid grid-cols-4 gap-2">
                {amountPresets.map((amt) => (
                  <button
                    key={amt}
                    type="button"
                    onClick={() => {
                      onChangeAmountInput(String(amt));
                      if (pricePerKg > 0) {
                        onChangeWeightInput(
                          String(Math.round((amt / pricePerKg) * 1000) / 1000)
                        );
                      }
                    }}
                    className="h-11 cursor-pointer rounded-xl border-2 border-slate-200 bg-slate-50 text-sm font-extrabold text-slate-900 tabular-nums hover:border-emerald-500 hover:bg-emerald-50"
                  >
                    {formatCLP(amt)}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div>
                <label
                  htmlFor="bulk-weight-input"
                  className="mb-1.5 block text-sm font-bold text-slate-700"
                >
                  Peso en balanza (kilogramos)
                </label>
                <div className="relative">
                  <input
                    id="bulk-weight-input"
                    ref={inputRef}
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    value={weightInput}
                    onChange={(e) => {
                      const cleaned = e.target.value
                        .replace(",", ".")
                        .replace(/[^0-9.]/g, "");
                      onChangeWeightInput(cleaned);
                      const kg = Number.parseFloat(cleaned);
                      if (Number.isFinite(kg) && kg > 0) {
                        onChangeAmountInput(String(Math.round(kg * pricePerKg)));
                      } else {
                        onChangeAmountInput("");
                      }
                    }}
                    placeholder="Ej. 0.45"
                    className="h-16 w-full rounded-2xl border-2 border-slate-900 bg-white pr-14 pl-4 text-right text-3xl font-black text-slate-950 tabular-nums focus:outline-none focus:ring-4 focus:ring-slate-900/15"
                  />
                  <span className="pointer-events-none absolute inset-y-0 right-4 flex items-center text-lg font-black text-slate-500">
                    kg
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-4 gap-2">
                {[0.25, 0.5, 0.75, 1].map((kg) => (
                  <button
                    key={kg}
                    type="button"
                    onClick={() => {
                      onChangeWeightInput(String(kg));
                      onChangeAmountInput(String(Math.round(kg * pricePerKg)));
                    }}
                    className="h-11 cursor-pointer rounded-xl border-2 border-slate-200 bg-slate-50 text-sm font-extrabold text-slate-900 tabular-nums hover:border-slate-900 hover:bg-slate-100"
                  >
                    {kg} kg
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Resultado calculado en vivo */}
          <div className="grid grid-cols-2 gap-3 rounded-2xl border-2 border-emerald-200 bg-emerald-50 p-3.5 text-center">
            <div>
              <div className="text-[11px] font-extrabold uppercase text-emerald-900/70">
                Peso calculado
              </div>
              <div className="mt-0.5 text-2xl font-black text-slate-950 tabular-nums">
                {effectiveKg > 0 ? `${formatWeightKg(effectiveKg)} kg` : "—"}
              </div>
            </div>
            <div>
              <div className="text-[11px] font-extrabold uppercase text-emerald-900/70">
                Total a cobrar
              </div>
              <div className="mt-0.5 text-2xl font-black text-emerald-800 tabular-nums">
                {effectiveTotal > 0 ? formatCLP(effectiveTotal) : "—"}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="h-12 cursor-pointer rounded-xl border-2 border-slate-300 bg-white text-sm font-extrabold text-slate-700 hover:bg-slate-50"
            >
              Cancelar (Esc)
            </button>
            <button
              type="submit"
              disabled={!canSubmitBulk}
              className="h-12 cursor-pointer rounded-xl bg-emerald-600 text-base font-black text-white shadow-sm hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-500"
            >
              Agregar (Enter)
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
