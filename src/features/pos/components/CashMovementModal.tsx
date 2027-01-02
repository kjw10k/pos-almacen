"use client";

import {
  ArrowDownLeft,
  ArrowUpDown,
  ArrowUpRight,
  Banknote,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { formatCLP } from "@/lib/currency";

export interface CashMovementConfirmInput {
  movementType: "cash_in" | "cash_out";
  description: string;
  amount: number;
}

interface CashMovementModalProps {
  open: boolean;
  onClose: () => void;
  onConfirm: (input: CashMovementConfirmInput) => Promise<void> | void;
}

const MAX_CASH_MOVEMENT_CLP = 10_000_000;

export function CashMovementModal({
  open,
  onClose,
  onConfirm,
}: CashMovementModalProps) {
  const [movementType, setMovementType] = useState<"cash_in" | "cash_out">(
    "cash_in"
  );
  const [description, setDescription] = useState("");
  const [amountInput, setAmountInput] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const descInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setMovementType("cash_in");
    setDescription("");
    setAmountInput("");
    setSubmitting(false);
    const timer = window.setTimeout(() => {
      descInputRef.current?.focus();
    }, 20);
    return () => window.clearTimeout(timer);
  }, [open]);

  if (!open) return null;

  const parsedAmount =
    Number.parseInt(amountInput.replace(/[^\d]/g, ""), 10) || 0;
  let validationError: string | null = null;
  if (parsedAmount > MAX_CASH_MOVEMENT_CLP) {
    validationError = `El monto máximo por movimiento es ${formatCLP(MAX_CASH_MOVEMENT_CLP)}.`;
  }
  const canSubmit =
    description.trim().length > 0 &&
    parsedAmount >= 1 &&
    !validationError &&
    !submitting;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    try {
      await onConfirm({
        movementType,
        description: description.trim(),
        amount: parsedAmount,
      });
    } finally {
      setSubmitting(false);
    }
  }

  const isIn = movementType === "cash_in";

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
        aria-labelledby="cash-movement-modal-title"
        className="w-full max-w-md overflow-hidden rounded-3xl bg-white shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-violet-200 bg-violet-50 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-violet-600 text-white">
              <ArrowUpDown className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <h2
                id="cash-movement-modal-title"
                className="text-lg font-black text-slate-900"
              >
                Entrada / Salida de Efectivo
              </h2>
              <p className="text-xs font-medium text-slate-600">
                Registra movimientos directos de caja sin afectar ventas
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-xl p-1.5 text-slate-500 hover:bg-violet-100 hover:text-slate-900"
            aria-label="Cerrar movimiento de efectivo"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 p-5">
          {/* Selector Entrada vs Salida */}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => {
                setMovementType("cash_in");
                descInputRef.current?.focus();
              }}
              className={`flex cursor-pointer items-center justify-center gap-2 rounded-2xl border-2 px-3 py-3 text-sm font-black transition-colors ${
                isIn
                  ? "border-emerald-600 bg-emerald-600 text-white shadow-xs"
                  : "border-slate-200 bg-white text-slate-700 hover:border-slate-400"
              }`}
            >
              <ArrowDownLeft className="h-4 w-4" aria-hidden="true" />
              Entrada (+)
            </button>
            <button
              type="button"
              onClick={() => {
                setMovementType("cash_out");
                descInputRef.current?.focus();
              }}
              className={`flex cursor-pointer items-center justify-center gap-2 rounded-2xl border-2 px-3 py-3 text-sm font-black transition-colors ${
                !isIn
                  ? "border-rose-600 bg-rose-600 text-white shadow-xs"
                  : "border-slate-200 bg-white text-slate-700 hover:border-slate-400"
              }`}
            >
              <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
              Salida (-)
            </button>
          </div>

          <div>
            <label
              htmlFor="cash-movement-desc"
              className="mb-1.5 block text-xs font-extrabold tracking-wide text-slate-700 uppercase"
            >
              Contexto / Motivo *
            </label>
            <input
              ref={descInputRef}
              id="cash-movement-desc"
              type="text"
              required
              maxLength={160}
              autoComplete="off"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={
                isIn
                  ? "Ej. Sencillo inicial, Recarga de cuenta, Ingreso caja..."
                  : "Ej. Pago proveedor, Retiro de efectivo, Gasto menor..."
              }
              className="w-full rounded-xl border-2 border-slate-300 bg-slate-50 px-4 py-2.5 text-base font-bold text-slate-900 focus:border-violet-600 focus:bg-white focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="cash-movement-amount"
              className="mb-1.5 block text-xs font-extrabold tracking-wide text-slate-700 uppercase"
            >
              Monto (CLP) *
            </label>
            <div className="relative">
              <span className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-base font-black text-slate-500">
                $
              </span>
              <input
                id="cash-movement-amount"
                type="text"
                inputMode="numeric"
                maxLength={8}
                required
                autoComplete="off"
                value={amountInput}
                onChange={(e) =>
                  setAmountInput(e.target.value.replace(/[^\d]/g, ""))
                }
                placeholder="5000"
                className="w-full rounded-xl border-2 border-slate-300 bg-slate-50 py-2.5 pr-4 pl-8 text-right text-2xl font-black text-slate-900 tabular-nums focus:border-violet-600 focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          {validationError && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-bold text-red-800">
              {validationError}
            </div>
          )}

          <div
            className={`flex items-center justify-between rounded-xl border px-4 py-3 ${
              isIn
                ? "border-emerald-200 bg-emerald-50/70"
                : "border-rose-200 bg-rose-50/70"
            }`}
          >
            <span
              className={`text-xs font-bold uppercase tracking-wide ${
                isIn ? "text-emerald-900" : "text-rose-900"
              }`}
            >
              {isIn ? "Ingreso al cajón" : "Egreso del cajón"}
            </span>
            <span
              className={`text-xl font-black tabular-nums ${
                isIn ? "text-emerald-900" : "text-rose-900"
              }`}
            >
              {isIn ? "+" : "-"}
              {formatCLP(parsedAmount)}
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
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-5 py-2.5 text-sm font-black text-white shadow-sm disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600 ${
                isIn
                  ? "bg-emerald-600 hover:bg-emerald-700"
                  : "bg-rose-600 hover:bg-rose-700"
              }`}
            >
              <Banknote className="h-4 w-4" aria-hidden="true" />
              {submitting
                ? "Registrando..."
                : isIn
                  ? `Registrar Entrada +${formatCLP(parsedAmount)}`
                  : `Registrar Salida -${formatCLP(parsedAmount)}`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
