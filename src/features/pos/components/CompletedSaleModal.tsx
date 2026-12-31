"use client";

import { CheckCircle2, Printer } from "lucide-react";
import {
  CARD_TYPE_LABELS,
  formatCLP,
  formatPaymentMethodDetail,
  formatTimeCL,
} from "@/lib/currency";
import type { LocalSaleOutbox } from "@/lib/offline/db";

interface CompletedSaleModalProps {
  completedSale: LocalSaleOutbox;
  isOnline: boolean;
  effectiveTicketWidth: 58 | 80;
  onSelectTicketWidth: (width: 58 | 80) => void;
  onPrint: () => void;
  onClose: () => void;
}

export function CompletedSaleModal({
  completedSale,
  isOnline,
  effectiveTicketWidth,
  onSelectTicketWidth,
  onPrint,
  onClose,
}: CompletedSaleModalProps) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4">
      <div className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl">
        <div className="flex flex-col items-center text-center">
          <div className="flex h-16 w-16 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
            <CheckCircle2 className="h-10 w-10" />
          </div>
          <h2 className="mt-3 text-2xl font-black text-slate-900">
            ¡Venta Registrada!
          </h2>
          <p className="mt-1 text-sm font-medium text-slate-600">
            {formatTimeCL(completedSale.soldAt)} ·{" "}
            {formatPaymentMethodDetail(
              completedSale.paymentMethod,
              completedSale.cardType
            )}
            {!isOnline ? " · Offline" : ""}
          </p>
          {completedSale.mpReceiptIssued && (
            <div className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-emerald-300 bg-emerald-50 px-3 py-1 text-xs font-extrabold text-emerald-900">
              🧾 Boleta SII emitida en terminal Mercado Pago
            </div>
          )}
        </div>

        {completedSale.paymentMethod === "credit" && (
          <div className="mt-4 rounded-2xl border-2 border-amber-400 bg-amber-50 p-4 text-center">
            <div className="text-xs font-extrabold uppercase tracking-wider text-amber-900">
              📒 Cargado a Cuenta Fiada
            </div>
            <div className="mt-1 text-xl font-black text-slate-950">
              {completedSale.creditCustomerNameSnapshot ?? "Cliente Fiado"}
            </div>
            <div className="mt-1 text-3xl font-black text-amber-800 tabular-nums">
              +{formatCLP(completedSale.totalAmount)}
            </div>
          </div>
        )}

        {completedSale.paymentMethod === "mixed" && (
          <div className="mt-4 grid grid-cols-2 gap-2.5 rounded-2xl border-2 border-sky-300 bg-sky-50 p-3.5 text-center">
            <div>
              <div className="text-[11px] font-extrabold uppercase text-slate-600">
                Efectivo
              </div>
              <div className="text-2xl font-black text-slate-950 tabular-nums">
                {formatCLP(completedSale.cashAmount ?? 0)}
              </div>
            </div>
            <div>
              <div className="text-[11px] font-extrabold uppercase text-sky-800">
                Tarjeta ({CARD_TYPE_LABELS[completedSale.cardType ?? "debit"]})
              </div>
              <div className="text-2xl font-black text-sky-900 tabular-nums">
                {formatCLP(completedSale.cardAmount ?? 0)}
              </div>
            </div>
          </div>
        )}

        {completedSale.paymentMethod === "cash" &&
          completedSale.changeGiven !== null && (
            <div className="mt-5 rounded-2xl border-2 border-emerald-500 bg-emerald-50 p-4 text-center">
              <div className="text-sm font-extrabold tracking-wider text-emerald-900 uppercase">
                Vuelto a entregar
              </div>
              <div className="mt-1 text-6xl leading-none font-black text-emerald-800 tabular-nums">
                {formatCLP(completedSale.changeGiven)}
              </div>
              <div className="mt-2 text-sm font-medium text-emerald-900 tabular-nums">
                Recibido: {formatCLP(completedSale.cashReceived ?? 0)}
              </div>
            </div>
          )}

        <div className="mt-4 space-y-1.5 rounded-xl bg-slate-50 p-4 text-base">
          <div className="flex justify-between text-slate-600">
            <span>Monto Neto</span>
            <span className="font-semibold tabular-nums">
              {formatCLP(completedSale.netAmount)}
            </span>
          </div>
          <div className="flex justify-between text-slate-600">
            <span>IVA (19%)</span>
            <span className="font-semibold tabular-nums">
              {formatCLP(completedSale.taxAmount)}
            </span>
          </div>
          <div className="flex justify-between border-t border-slate-200 pt-2 text-xl font-black text-slate-900">
            <span>Total Cobrado</span>
            <span className="tabular-nums">
              {formatCLP(completedSale.totalAmount)}
            </span>
          </div>
        </div>

        <div className="mt-4 flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
          <span className="text-sm font-bold text-slate-700">
            Papel térmico:
          </span>
          <div className="flex items-center gap-1.5">
            {([58, 80] as const).map((w) => (
              <button
                key={w}
                type="button"
                onClick={() => onSelectTicketWidth(w)}
                className={`h-9 cursor-pointer rounded-lg px-3.5 text-sm font-extrabold ${
                  effectiveTicketWidth === w
                    ? "bg-slate-900 text-white"
                    : "bg-white text-slate-700 hover:bg-slate-200"
                }`}
              >
                {w}mm
              </button>
            ))}
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <button
            type="button"
            onClick={onPrint}
            className="flex h-14 w-full cursor-pointer items-center justify-center gap-2 rounded-xl border-2 border-slate-900 bg-white text-base font-extrabold text-slate-900 hover:bg-slate-100"
          >
            <Printer className="h-5 w-5" />
            Imprimir ({effectiveTicketWidth}mm)
          </button>

          <button
            type="button"
            autoFocus
            onClick={onClose}
            className="h-14 w-full cursor-pointer rounded-xl bg-emerald-600 text-base font-black text-white hover:bg-emerald-700"
          >
            Siguiente Cliente (Enter)
          </button>
        </div>
      </div>
    </div>
  );
}
