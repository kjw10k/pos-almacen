"use client";

import {
  AlertTriangle,
  CheckCircle2,
  CreditCard,
  Loader2,
  RefreshCw,
  Smartphone,
  X,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { CARD_TYPE_LABELS, formatCLP, type CardType } from "@/lib/currency";

interface MercadoPagoPointModalProps {
  open: boolean;
  amountCLP: number;
  cardType: CardType;
  terminalId: string;
  isMixedPayment: boolean;
  mixedCashAmount: number;
  storeName: string;
  onPaymentProcessed: (resolvedCardType: CardType | null) => void;
  onFallbackManual: () => void;
  onClose: () => void;
}

type ModalPhase =
  | "creating"
  | "waiting"
  | "canceling"
  | "processed"
  | "canceled"
  | "failed"
  | "expired"
  | "error";

const POLL_INTERVAL_MS = 2000;

function getStatusHeadline(phase: ModalPhase, mpStatus: string): string {
  if (phase === "creating") return "Enviando cobro a la máquina Point...";
  if (phase === "canceling") return "Cancelando cobro en la máquina Point...";
  if (phase === "processed") return "¡Pago aprobado en Mercado Pago Point!";
  if (phase === "canceled") return "Cobro cancelado en la máquina Point";
  if (phase === "failed") return "Pago rechazado en la máquina Point";
  if (phase === "expired") return "Tiempo agotado en la máquina Point";
  if (phase === "error") return "No fue posible completar el cobro en Point";

  if (mpStatus === "at_terminal") {
    return "Cobro en pantalla — acerca o inserta la tarjeta";
  }
  if (mpStatus === "action_required") {
    return "Verifica la confirmación en la pantalla de la máquina Point";
  }
  return "Esperando pago en la máquina Point...";
}

export function MercadoPagoPointModal({
  open,
  amountCLP,
  cardType,
  terminalId,
  isMixedPayment,
  mixedCashAmount,
  storeName,
  onPaymentProcessed,
  onFallbackManual,
  onClose,
}: MercadoPagoPointModalProps) {
  const [phase, setPhase] = useState<ModalPhase>("creating");
  const [mpStatus, setMpStatus] = useState<string>("created");
  const [orderId, setOrderId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  const startedForSessionRef = useRef(false);
  const processedFiredRef = useRef(false);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const elapsedTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopTimers = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (elapsedTimerRef.current) {
      clearInterval(elapsedTimerRef.current);
      elapsedTimerRef.current = null;
    }
  }, []);

  const createOrder = useCallback(async () => {
    stopTimers();
    processedFiredRef.current = false;
    setPhase("creating");
    setMpStatus("created");
    setOrderId(null);
    setErrorMsg(null);
    setElapsedSeconds(0);

    try {
      const res = await fetch("/api/mercadopago/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amountCLP,
          cardType,
          description: `Venta ${storeName}`.slice(0, 120),
        }),
      });

      const data = (await res.json().catch(() => null)) as
        | {
            orderId?: string;
            status?: string;
            error?: string;
          }
        | null;

      if (!res.ok || !data?.orderId) {
        setPhase("error");
        setErrorMsg(
          data?.error ??
            "No fue posible enviar el cobro a la máquina Mercado Pago Point."
        );
        return;
      }

      setOrderId(data.orderId);
      setMpStatus(data.status ?? "created");
      setPhase("waiting");
    } catch {
      setPhase("error");
      setErrorMsg(
        "Sin conexión con el servidor para contactar a Mercado Pago Point."
      );
    }
  }, [amountCLP, cardType, storeName, stopTimers]);

  // Iniciar la orden automáticamente al abrir el modal (protegido contra doble montaje en dev)
  useEffect(() => {
    if (!open) {
      startedForSessionRef.current = false;
      processedFiredRef.current = false;
      stopTimers();
      return;
    }

    if (!startedForSessionRef.current) {
      startedForSessionRef.current = true;
      void createOrder();
    }

    return () => {
      stopTimers();
    };
  }, [open, createOrder, stopTimers]);

  // Cronómetro visual y polling cada 2 segundos mientras espera el pago en la terminal
  useEffect(() => {
    if (!open || phase !== "waiting" || !orderId) {
      return;
    }

    elapsedTimerRef.current = setInterval(() => {
      setElapsedSeconds((s) => s + 1);
    }, 1000);

    let cancelled = false;
    const pollOrder = async () => {
      if (cancelled || processedFiredRef.current) return;
      try {
        const res = await fetch(
          `/api/mercadopago/orders/${encodeURIComponent(orderId)}`,
          { cache: "no-store" }
        );
        if (!res.ok || cancelled) return;

        const data = (await res.json()) as {
          status?: string;
          statusDetail?: string | null;
          resolvedCardType?: CardType | null;
        };

        const st = (data.status ?? "").toLowerCase();
        setMpStatus(st);

        if (st === "processed") {
          if (processedFiredRef.current) return;
          processedFiredRef.current = true;
          stopTimers();
          setPhase("processed");
          onPaymentProcessed(data.resolvedCardType ?? null);
        } else if (st === "canceled") {
          stopTimers();
          setPhase("canceled");
        } else if (st === "failed") {
          stopTimers();
          setPhase("failed");
          setErrorMsg(
            data.statusDetail
              ? `Motivo: ${data.statusDetail}`
              : "La tarjeta fue rechazada o la operación falló en la terminal."
          );
        } else if (st === "expired") {
          stopTimers();
          setPhase("expired");
        }
      } catch {
        // Ignorar errores momentáneos de red y reintentar en el siguiente ciclo de 2 s
      }
    };

    pollTimerRef.current = setInterval(() => {
      void pollOrder();
    }, POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      stopTimers();
    };
  }, [open, phase, orderId, onPaymentProcessed, stopTimers]);

  async function handleCancelOnMachine() {
    if (!orderId) {
      onClose();
      return;
    }

    stopTimers();
    setPhase("canceling");
    setErrorMsg(null);

    try {
      const res = await fetch(
        `/api/mercadopago/orders/${encodeURIComponent(orderId)}/cancel`,
        {
          method: "POST",
          cache: "no-store",
        }
      );
      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; error?: string }
        | null;

      if (!res.ok || !data?.ok) {
        setPhase("error");
        setErrorMsg(
          data?.error ??
            "No fue posible cancelar desde el PC. Presiona el botón rojo en la máquina Point."
        );
        return;
      }

      setPhase("canceled");
    } catch {
      setPhase("error");
      setErrorMsg(
        "Error de red al cancelar. Presiona el botón rojo en la máquina Point."
      );
    }
  }

  if (!open) return null;

  const isBusyWaiting = phase === "creating" || phase === "waiting" || phase === "canceling";
  const isTerminalFailure =
    phase === "canceled" ||
    phase === "failed" ||
    phase === "expired" ||
    phase === "error";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="mp-point-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-[2px]"
    >
      <div className="w-full max-w-md overflow-hidden rounded-3xl bg-white shadow-2xl">
        {/* Cabecera */}
        <div className="flex items-center justify-between bg-sky-600 px-5 py-4 text-white">
          <div className="flex items-center gap-2.5">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/15">
              <Smartphone className="h-5 w-5" />
            </div>
            <div>
              <h2
                id="mp-point-modal-title"
                className="text-base font-black leading-tight"
              >
                Mercado Pago Point
              </h2>
              <p className="font-mono text-[11px] text-sky-100">{terminalId}</p>
            </div>
          </div>

          {!isBusyWaiting && (
            <button
              type="button"
              onClick={onClose}
              className="cursor-pointer rounded-lg p-1.5 text-sky-100 hover:bg-white/15 hover:text-white"
              aria-label="Cerrar ventana"
            >
              <X className="h-5 w-5" />
            </button>
          )}
        </div>

        {/* Cuerpo */}
        <div className="space-y-4 p-6 text-center">
          {/* Icono central */}
          <div className="flex justify-center">
            {phase === "processed" ? (
              <div className="flex h-16 w-16 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
                <CheckCircle2 className="h-10 w-10" />
              </div>
            ) : isTerminalFailure ? (
              <div className="flex h-16 w-16 items-center justify-center rounded-full bg-red-100 text-red-600">
                {phase === "canceled" ? (
                  <XCircle className="h-10 w-10" />
                ) : (
                  <AlertTriangle className="h-10 w-10" />
                )}
              </div>
            ) : (
              <div className="relative flex h-16 w-16 items-center justify-center rounded-full bg-sky-100 text-sky-600">
                <Loader2 className="h-10 w-10 animate-spin" />
              </div>
            )}
          </div>

          <div>
            <h3 className="text-xl font-black text-slate-950">
              {getStatusHeadline(phase, mpStatus)}
            </h3>
            {phase === "waiting" && (
              <p className="mt-1 text-xs font-semibold text-slate-500">
                Consultando estado automáticamente cada 2 s · {elapsedSeconds}s
              </p>
            )}
          </div>

          {/* Monto enviado a la máquina */}
          <div className="rounded-2xl border-2 border-sky-200 bg-sky-50 px-4 py-3.5">
            <div className="flex items-center justify-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-sky-900/70">
              <CreditCard className="h-3.5 w-3.5" />
              <span>
                Monto enviado a Point ({CARD_TYPE_LABELS[cardType]})
              </span>
            </div>
            <div className="mt-1 text-4xl font-black text-slate-950 tabular-nums">
              {formatCLP(amountCLP)}
            </div>
            {isMixedPayment && mixedCashAmount > 0 && (
              <div className="mt-1.5 rounded-lg bg-white/80 px-2.5 py-1 text-xs font-bold text-slate-700 tabular-nums">
                Pago mixto: recuerda recibir además{" "}
                <strong className="text-slate-950">
                  {formatCLP(mixedCashAmount)}
                </strong>{" "}
                en efectivo
              </div>
            )}
          </div>

          {errorMsg && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-bold text-red-800">
              {errorMsg}
            </div>
          )}

          {/* Acciones según fase */}
          {phase === "waiting" && (
            <div className="space-y-2 pt-1">
              <button
                type="button"
                onClick={() => void handleCancelOnMachine()}
                className="flex h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-xl border-2 border-red-300 bg-red-50 text-sm font-black text-red-800 hover:bg-red-100"
              >
                <XCircle className="h-4 w-4" />
                Cancelar en máquina
              </button>
              <p className="text-[11px] text-slate-500">
                La venta se confirmará automáticamente apenas el cliente apruebe
                el pago en la terminal.
              </p>
            </div>
          )}

          {isTerminalFailure && (
            <div className="space-y-2 pt-1">
              <button
                type="button"
                onClick={() => void createOrder()}
                className="flex h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-sky-600 text-sm font-black text-white shadow-sm hover:bg-sky-700"
              >
                <RefreshCw className="h-4 w-4" />
                Reintentar envío a Point
              </button>

              <button
                type="button"
                onClick={onFallbackManual}
                className="flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-xl border-2 border-slate-300 bg-white text-xs font-extrabold text-slate-800 hover:bg-slate-50"
              >
                Registro manual (sin terminal)
              </button>

              <button
                type="button"
                onClick={onClose}
                className="w-full cursor-pointer py-1.5 text-xs font-bold text-slate-500 hover:text-slate-800"
              >
                Volver al carrito
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
