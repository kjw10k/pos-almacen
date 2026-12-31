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
  paymentMethod: "cash" | "card" | "mixed";
  cardType: CardType;
  terminalId: string;
  mixedCashAmount: number;
  cashReceived?: number | null;
  changeAmount?: number;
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

type ApiMode = "order" | "payment_intent";

interface ApiErrorDetails {
  message: string;
  httpStatus?: number | null;
  code?: string | null;
  rawDetail?: string | null;
}

const INITIAL_CREATE_TIMEOUT_MS = 15_000;
const POLL_INTERVAL_MS = 2000;

function getStatusHeadline(
  phase: ModalPhase,
  mpStatus: string,
  isCash: boolean
): string {
  if (phase === "creating") return "Enviando cobro a la máquina Point...";
  if (phase === "canceling") return "Cancelando cobro en la máquina Point...";
  if (phase === "processed") {
    return isCash
      ? "¡Boleta SII emitida en Mercado Pago Point!"
      : "¡Pago aprobado en Mercado Pago Point!";
  }
  if (phase === "canceled") return "Cobro cancelado en la máquina Point";
  if (phase === "failed") return "Operación rechazada en la máquina Point";
  if (phase === "expired") return "Tiempo agotado en la máquina Point";
  if (phase === "error") return "No fue posible enviar el cobro a Point";

  if (mpStatus === "at_terminal") {
    return isCash
      ? "Cobro en pantalla — elige «Efectivo» en la máquina Point"
      : "Cobro en pantalla — acerca o inserta la tarjeta";
  }
  if (mpStatus === "action_required") {
    return "Verifica la confirmación en la pantalla de la máquina Point";
  }
  return isCash
    ? "Esperando emisión de boleta en la máquina Point..."
    : "Esperando pago en la máquina Point...";
}

export function MercadoPagoPointModal({
  open,
  amountCLP,
  paymentMethod,
  cardType,
  terminalId,
  mixedCashAmount,
  cashReceived = null,
  changeAmount = 0,
  storeName,
  onPaymentProcessed,
  onFallbackManual,
  onClose,
}: MercadoPagoPointModalProps) {
  const isCash = paymentMethod === "cash";
  const isMixedPayment = paymentMethod === "mixed";
  const [phase, setPhase] = useState<ModalPhase>("creating");
  const [mpStatus, setMpStatus] = useState<string>("created");
  const [orderId, setOrderId] = useState<string | null>(null);
  const [apiMode, setApiMode] = useState<ApiMode>("order");
  const [errorInfo, setErrorInfo] = useState<ApiErrorDetails | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  const processedFiredRef = useRef(false);
  const createAbortRef = useRef<AbortController | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const elapsedTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const onPaymentProcessedRef = useRef(onPaymentProcessed);
  onPaymentProcessedRef.current = onPaymentProcessed;

  const stopAllAsync = useCallback(() => {
    if (createAbortRef.current) {
      createAbortRef.current.abort();
      createAbortRef.current = null;
    }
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
    stopAllAsync();
    processedFiredRef.current = false;
    setPhase("creating");
    setMpStatus("created");
    setOrderId(null);
    setApiMode("order");
    setErrorInfo(null);
    setElapsedSeconds(0);

    const controller = new AbortController();
    createAbortRef.current = controller;
    let didTimeout = false;
    const timeoutId = setTimeout(() => {
      didTimeout = true;
      controller.abort();
    }, INITIAL_CREATE_TIMEOUT_MS);

    try {
      const res = await fetch("/api/mercadopago/order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        cache: "no-store",
        body: JSON.stringify({
          amountCLP,
          cardType,
          description: `Venta ${storeName}`.slice(0, 120),
        }),
      });

      const data = (await res.json().catch(() => null)) as
        | {
            orderId?: string;
            apiMode?: ApiMode;
            status?: string;
            error?: string;
            httpStatus?: number;
            code?: string;
            rawDetail?: string;
          }
        | null;

      if (controller.signal.aborted && !didTimeout) return;

      if (!res.ok || !data?.orderId) {
        setPhase("error");
        setErrorInfo({
          message:
            data?.error ??
            `Mercado Pago respondió con error HTTP ${res.status} al crear la orden.`,
          httpStatus: data?.httpStatus ?? res.status,
          code: data?.code ?? `http_${res.status}`,
          rawDetail: data?.rawDetail ?? null,
        });
        return;
      }

      setOrderId(data.orderId);
      setApiMode(
        data.apiMode === "payment_intent" ? "payment_intent" : "order"
      );
      setMpStatus(data.status ?? "created");
      setPhase("waiting");
    } catch (err) {
      if (controller.signal.aborted && !didTimeout) {
        return;
      }
      setPhase("error");
      setErrorInfo(
        didTimeout
          ? {
              message:
                "Tiempo de espera agotado (15 s) al enviar el cobro a Mercado Pago Point. Verifica que la máquina tenga señal Wi-Fi/4G e intenta nuevamente.",
              httpStatus: 504,
              code: "client_timeout_15s",
              rawDetail: null,
            }
          : {
              message:
                "No fue posible contactar al servidor para enviar el cobro a Mercado Pago Point.",
              httpStatus: null,
              code: "network_error",
              rawDetail: err instanceof Error ? err.message : null,
            }
      );
    } finally {
      clearTimeout(timeoutId);
      if (createAbortRef.current === controller) {
        createAbortRef.current = null;
      }
    }
  }, [amountCLP, cardType, storeName, stopAllAsync]);

  const createOrderRef = useRef(createOrder);
  createOrderRef.current = createOrder;

  useEffect(() => {
    if (!open) {
      processedFiredRef.current = false;
      stopAllAsync();
      return;
    }

    void createOrderRef.current();

    return () => {
      stopAllAsync();
    };
  }, [open, stopAllAsync]);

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
          `/api/mercadopago/orders/${encodeURIComponent(orderId)}?mode=${encodeURIComponent(apiMode)}`,
          { cache: "no-store" }
        );
        if (cancelled) return;

        const data = (await res.json().catch(() => null)) as
          | {
              status?: string;
              statusDetail?: string | null;
              resolvedCardType?: CardType | null;
              error?: string;
              httpStatus?: number;
              code?: string;
              rawDetail?: string;
            }
          | null;

        if (!res.ok) {
          if (res.status === 401 || res.status === 403 || res.status === 404) {
            stopAllAsync();
            setPhase("error");
            setErrorInfo({
              message:
                data?.error ??
                `Error consultando el estado en Mercado Pago (HTTP ${res.status}).`,
              httpStatus: data?.httpStatus ?? res.status,
              code: data?.code ?? `http_${res.status}`,
              rawDetail: data?.rawDetail ?? null,
            });
          }
          return;
        }

        const st = (data?.status ?? "").toLowerCase();
        setMpStatus(st);

        if (st === "processed") {
          if (processedFiredRef.current) return;
          processedFiredRef.current = true;
          stopAllAsync();
          setPhase("processed");
          onPaymentProcessedRef.current(data?.resolvedCardType ?? null);
        } else if (st === "canceled") {
          stopAllAsync();
          setPhase("canceled");
        } else if (st === "failed") {
          stopAllAsync();
          setPhase("failed");
          setErrorInfo({
            message:
              "La tarjeta fue rechazada o la operación falló en la terminal.",
            code: data?.statusDetail ?? "failed",
            rawDetail: null,
          });
        } else if (st === "expired") {
          stopAllAsync();
          setPhase("expired");
        }
      } catch {
        // Reintentar en el próximo ciclo de 2 s
      }
    };

    pollTimerRef.current = setInterval(() => {
      void pollOrder();
    }, POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      if (elapsedTimerRef.current) {
        clearInterval(elapsedTimerRef.current);
        elapsedTimerRef.current = null;
      }
    };
  }, [open, phase, orderId, apiMode, stopAllAsync]);

  async function handleCancelOnMachine() {
    if (!orderId) {
      stopAllAsync();
      onClose();
      return;
    }

    stopAllAsync();
    setPhase("canceling");
    setErrorInfo(null);

    try {
      const res = await fetch(
        `/api/mercadopago/orders/${encodeURIComponent(orderId)}/cancel?mode=${encodeURIComponent(apiMode)}`,
        {
          method: "POST",
          cache: "no-store",
        }
      );
      const data = (await res.json().catch(() => null)) as
        | {
            ok?: boolean;
            error?: string;
            httpStatus?: number;
            code?: string;
            rawDetail?: string;
          }
        | null;

      if (!res.ok || !data?.ok) {
        setPhase("error");
        setErrorInfo({
          message:
            data?.error ??
            "No fue posible cancelar desde el PC. Presiona el botón rojo en la máquina Point.",
          httpStatus: data?.httpStatus ?? res.status,
          code: data?.code ?? `http_${res.status}`,
          rawDetail: data?.rawDetail ?? null,
        });
        return;
      }

      setPhase("canceled");
    } catch {
      setPhase("error");
      setErrorInfo({
        message:
          "Error de red al cancelar. Presiona el botón rojo en la máquina Point.",
        code: "network_error",
      });
    }
  }

  if (!open) return null;

  const isBusyWaiting =
    phase === "creating" || phase === "waiting" || phase === "canceling";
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
              {getStatusHeadline(phase, mpStatus, isCash)}
            </h3>
            {phase === "creating" && (
              <p className="mt-1 text-xs font-semibold text-slate-500">
                Conectando con Mercado Pago (máx. 15 s)...
              </p>
            )}
            {phase === "waiting" && (
              <p className="mt-1 text-xs font-semibold text-slate-500">
                Consultando estado cada 2 s · {elapsedSeconds}s ·{" "}
                {apiMode === "payment_intent" ? "Point API" : "Orders API"}
              </p>
            )}
          </div>

          {/* Monto enviado a la máquina */}
          <div
            className={`rounded-2xl border-2 px-4 py-3.5 ${
              isCash
                ? "border-emerald-200 bg-emerald-50"
                : "border-sky-200 bg-sky-50"
            }`}
          >
            <div
              className={`flex items-center justify-center gap-1.5 text-xs font-extrabold uppercase tracking-wider ${
                isCash ? "text-emerald-900/75" : "text-sky-900/70"
              }`}
            >
              <CreditCard className="h-3.5 w-3.5" />
              <span>
                {isCash
                  ? "Total en Point (toca Efectivo para Boleta SII)"
                  : `Monto tarjeta en Point (${CARD_TYPE_LABELS[cardType]})`}
              </span>
            </div>
            <div className="mt-1 text-4xl font-black text-slate-950 tabular-nums">
              {formatCLP(amountCLP)}
            </div>
            {isCash && cashReceived !== null && (
              <div className="mt-2 flex items-center justify-center gap-3 rounded-lg bg-white/90 px-3 py-1.5 text-xs font-bold text-slate-700 tabular-nums">
                <span>Recibido: {formatCLP(cashReceived)}</span>
                <span className="text-emerald-800">
                  Vuelto: <strong>{formatCLP(changeAmount)}</strong>
                </span>
              </div>
            )}
            {isMixedPayment && mixedCashAmount > 0 && (
              <div className="mt-1.5 rounded-lg bg-white/80 px-2.5 py-1 text-xs font-bold text-slate-700 tabular-nums">
                Pago mixto: cobra además{" "}
                <strong className="text-slate-950">
                  {formatCLP(mixedCashAmount)}
                </strong>{" "}
                en efectivo en caja
              </div>
            )}
          </div>

          {/* Detalle exacto del error real de Mercado Pago */}
          {errorInfo && (
            <div
              role="alert"
              className="space-y-1.5 rounded-xl border-2 border-red-200 bg-red-50 px-3.5 py-3 text-left text-xs text-red-900"
            >
              <div className="font-extrabold">{errorInfo.message}</div>
              {(errorInfo.httpStatus || errorInfo.code) && (
                <div className="font-mono text-[11px] font-bold text-red-700">
                  {errorInfo.httpStatus ? `HTTP ${errorInfo.httpStatus}` : ""}
                  {errorInfo.httpStatus && errorInfo.code ? " · " : ""}
                  {errorInfo.code ? `Código: ${errorInfo.code}` : ""}
                </div>
              )}
              {errorInfo.rawDetail &&
                errorInfo.rawDetail !== errorInfo.message && (
                  <div className="max-h-24 overflow-y-auto rounded-lg bg-white/80 p-2 font-mono text-[10px] leading-snug break-words text-red-950">
                    {errorInfo.rawDetail}
                  </div>
                )}
            </div>
          )}

          {phase === "creating" && (
            <button
              type="button"
              onClick={() => {
                stopAllAsync();
                onClose();
              }}
              className="w-full cursor-pointer py-1.5 text-xs font-bold text-slate-500 hover:text-slate-800"
            >
              Cancelar envío
            </button>
          )}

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
                {isCash
                  ? "Registrar solo en POS (sin boleta Point)"
                  : "Registro manual (sin terminal)"}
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
