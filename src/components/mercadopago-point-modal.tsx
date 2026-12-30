"use client";

import {
  AlertTriangle,
  Banknote,
  CheckCircle2,
  CreditCard,
  Loader2,
  Receipt,
  RefreshCw,
  Smartphone,
  X,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { CARD_TYPE_LABELS, formatCLP, type CardType } from "@/lib/currency";

export interface MercadoPagoPointStep {
  paymentType: "card" | "cash";
  amountCLP: number;
  cardType?: CardType;
}

interface MercadoPagoPointModalProps {
  open: boolean;
  steps: MercadoPagoPointStep[];
  terminalId: string;
  cashReceived?: number | null;
  changeAmount?: number;
  storeName: string;
  onAllStepsCompleted: (resolvedCardType: CardType | null) => void;
  onFallbackManual: () => void;
  onClose: () => void;
}

type ModalPhase =
  | "creating"
  | "waiting"
  | "step_done"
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
  currentPaymentType: "card" | "cash"
): string {
  const isCash = currentPaymentType === "cash";

  if (phase === "creating") {
    return isCash
      ? "Enviando efectivo a Point para boleta SII..."
      : "Enviando cobro con tarjeta a Point...";
  }
  if (phase === "canceling") return "Cancelando orden en la máquina Point...";
  if (phase === "step_done") {
    return "¡Tarjeta aprobada! Enviando efectivo para boleta SII...";
  }
  if (phase === "processed") {
    return isCash
      ? "¡Boleta SII emitida en Mercado Pago Point!"
      : "¡Pago aprobado en Mercado Pago Point!";
  }
  if (phase === "canceled") return "Orden cancelada en la máquina Point";
  if (phase === "failed") {
    return isCash
      ? "No se pudo emitir la boleta en efectivo en Point"
      : "Pago rechazado en la máquina Point";
  }
  if (phase === "expired") return "Tiempo agotado en la máquina Point";
  if (phase === "error") {
    return isCash
      ? "Error al enviar el efectivo a Point"
      : "No fue posible enviar el cobro a Point";
  }

  if (mpStatus === "at_terminal") {
    return isCash
      ? "Confirma el pago en efectivo en la máquina Point"
      : "Cobro en pantalla — acerca o inserta la tarjeta";
  }
  if (mpStatus === "action_required") {
    return "Verifica la confirmación en la pantalla de la máquina Point";
  }
  return isCash
    ? "Esperando emisión de boleta en efectivo en Point..."
    : "Esperando pago en la máquina Point...";
}

export function MercadoPagoPointModal({
  open,
  steps,
  terminalId,
  cashReceived = null,
  changeAmount = 0,
  storeName,
  onAllStepsCompleted,
  onFallbackManual,
  onClose,
}: MercadoPagoPointModalProps) {
  const [stepIndex, setStepIndex] = useState(0);
  const [phase, setPhase] = useState<ModalPhase>("creating");
  const [mpStatus, setMpStatus] = useState<string>("created");
  const [orderId, setOrderId] = useState<string | null>(null);
  const [apiMode, setApiMode] = useState<ApiMode>("order");
  const [errorInfo, setErrorInfo] = useState<ApiErrorDetails | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  const stepsRef = useRef<MercadoPagoPointStep[]>(steps);
  stepsRef.current = steps;
  const resolvedCardTypeRef = useRef<CardType | null>(null);
  const completedStepIndexesRef = useRef<Set<number>>(new Set());
  const allCompletedFiredRef = useRef(false);
  const createAbortRef = useRef<AbortController | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const elapsedTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const advanceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onAllStepsCompletedRef = useRef(onAllStepsCompleted);
  onAllStepsCompletedRef.current = onAllStepsCompleted;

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
    if (advanceTimerRef.current) {
      clearTimeout(advanceTimerRef.current);
      advanceTimerRef.current = null;
    }
  }, []);

  const createOrderForStep = useCallback(
    async (targetIdx: number) => {
      const targetStep = stepsRef.current[targetIdx];
      if (!targetStep) return;

      stopAllAsync();
      setStepIndex(targetIdx);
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
        const res = await fetch("/api/mercadopago/orders", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          cache: "no-store",
          body: JSON.stringify({
            amountCLP: targetStep.amountCLP,
            payment_type: targetStep.paymentType,
            cardType: targetStep.cardType ?? "debit",
            description: (targetStep.paymentType === "cash"
              ? `Venta efectivo ${storeName}`
              : `Venta ${storeName}`
            ).slice(0, 120),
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
                  "Tiempo de espera agotado (15 s) al enviar la orden a Mercado Pago Point. Verifica que la máquina tenga señal Wi-Fi/4G e intenta nuevamente.",
                httpStatus: 504,
                code: "client_timeout_15s",
                rawDetail: null,
              }
            : {
                message:
                  "No fue posible contactar al servidor para enviar la orden a Mercado Pago Point.",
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
    },
    [storeName, stopAllAsync]
  );

  const createOrderForStepRef = useRef(createOrderForStep);
  createOrderForStepRef.current = createOrderForStep;

  // Iniciar paso 0 automáticamente SOLO al abrir el modal
  useEffect(() => {
    if (!open) {
      resolvedCardTypeRef.current = null;
      completedStepIndexesRef.current = new Set();
      allCompletedFiredRef.current = false;
      stopAllAsync();
      return;
    }

    resolvedCardTypeRef.current = null;
    completedStepIndexesRef.current = new Set();
    allCompletedFiredRef.current = false;
    void createOrderForStepRef.current(0);

    return () => {
      stopAllAsync();
    };
  }, [open, stopAllAsync]);

  // Cronómetro visual y polling cada 2 segundos mientras espera confirmación en la terminal
  useEffect(() => {
    if (!open || phase !== "waiting" || !orderId) {
      return;
    }

    elapsedTimerRef.current = setInterval(() => {
      setElapsedSeconds((s) => s + 1);
    }, 1000);

    let cancelled = false;
    const activeStepIdx = stepIndex;

    const pollOrder = async () => {
      if (cancelled || allCompletedFiredRef.current) return;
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
          if (completedStepIndexesRef.current.has(activeStepIdx)) return;
          completedStepIndexesRef.current.add(activeStepIdx);
          stopAllAsync();

          const currentStep = stepsRef.current[activeStepIdx];
          if (currentStep?.paymentType === "card" && data?.resolvedCardType) {
            resolvedCardTypeRef.current = data.resolvedCardType;
          }

          const nextIdx = activeStepIdx + 1;
          if (nextIdx < stepsRef.current.length) {
            setPhase("step_done");
            advanceTimerRef.current = setTimeout(() => {
              void createOrderForStepRef.current(nextIdx);
            }, 900);
          } else {
            if (allCompletedFiredRef.current) return;
            allCompletedFiredRef.current = true;
            setPhase("processed");
            onAllStepsCompletedRef.current(resolvedCardTypeRef.current);
          }
        } else if (st === "canceled") {
          stopAllAsync();
          setPhase("canceled");
        } else if (st === "failed") {
          stopAllAsync();
          setPhase("failed");
          setErrorInfo({
            message:
              stepsRef.current[activeStepIdx]?.paymentType === "cash"
                ? "La terminal no pudo completar la emisión en efectivo."
                : "La tarjeta fue rechazada o la operación falló en la terminal.",
            code: data?.statusDetail ?? "failed",
            rawDetail: null,
          });
        } else if (st === "expired") {
          stopAllAsync();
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
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      if (elapsedTimerRef.current) {
        clearInterval(elapsedTimerRef.current);
        elapsedTimerRef.current = null;
      }
    };
  }, [open, phase, orderId, apiMode, stepIndex, stopAllAsync]);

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

  if (!open || steps.length === 0) return null;

  const currentStep = steps[Math.min(stepIndex, steps.length - 1)];
  const isCashStep = currentStep.paymentType === "cash";
  const isMultiStep = steps.length > 1;
  const cardAlreadyPaid = stepIndex > 0 && completedStepIndexesRef.current.has(0);

  const isBusyWaiting =
    phase === "creating" ||
    phase === "waiting" ||
    phase === "canceling" ||
    phase === "step_done";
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
        <div
          className={`flex items-center justify-between px-5 py-4 text-white ${
            isCashStep ? "bg-emerald-700" : "bg-sky-600"
          }`}
        >
          <div className="flex items-center gap-2.5">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/15">
              {isCashStep ? (
                <Receipt className="h-5 w-5" />
              ) : (
                <Smartphone className="h-5 w-5" />
              )}
            </div>
            <div>
              <h2
                id="mp-point-modal-title"
                className="text-base font-black leading-tight"
              >
                {isCashStep
                  ? "Boleta SII Efectivo — Point"
                  : "Mercado Pago Point"}
              </h2>
              <p className="font-mono text-[11px] text-white/85">
                {terminalId}
              </p>
            </div>
          </div>

          {!isBusyWaiting && (
            <button
              type="button"
              onClick={onClose}
              className="cursor-pointer rounded-lg p-1.5 text-white/85 hover:bg-white/15 hover:text-white"
              aria-label="Cerrar ventana"
            >
              <X className="h-5 w-5" />
            </button>
          )}
        </div>

        {/* Barra de pasos cuando es Pago Mixto (2 boletas en Point -> 1 sola venta POS) */}
        {isMultiStep && (
          <div className="grid grid-cols-2 gap-2 border-b border-slate-200 bg-slate-50 px-5 py-2.5 text-xs">
            {steps.map((st, idx) => {
              const done = completedStepIndexesRef.current.has(idx);
              const active = idx === stepIndex && !done;
              return (
                <div
                  key={`${st.paymentType}-${idx}`}
                  className={`flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 font-extrabold ${
                    done
                      ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                      : active
                        ? "border-sky-500 bg-sky-50 text-sky-950"
                        : "border-slate-200 bg-white text-slate-400"
                  }`}
                >
                  {done ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                  ) : st.paymentType === "cash" ? (
                    <Banknote className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <CreditCard className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span className="truncate tabular-nums">
                    {idx + 1}.{" "}
                    {st.paymentType === "cash" ? "Efectivo" : "Tarjeta"}{" "}
                    {formatCLP(st.amountCLP)}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        {/* Cuerpo */}
        <div className="space-y-4 p-6 text-center">
          {/* Icono central */}
          <div className="flex justify-center">
            {phase === "processed" || phase === "step_done" ? (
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
              <div
                className={`relative flex h-16 w-16 items-center justify-center rounded-full ${
                  isCashStep
                    ? "bg-emerald-100 text-emerald-700"
                    : "bg-sky-100 text-sky-600"
                }`}
              >
                <Loader2 className="h-10 w-10 animate-spin" />
              </div>
            )}
          </div>

          <div>
            <h3 className="text-xl font-black text-slate-950">
              {getStatusHeadline(phase, mpStatus, currentStep.paymentType)}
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
              isCashStep
                ? "border-emerald-200 bg-emerald-50"
                : "border-sky-200 bg-sky-50"
            }`}
          >
            <div
              className={`flex items-center justify-center gap-1.5 text-xs font-extrabold uppercase tracking-wider ${
                isCashStep ? "text-emerald-900/75" : "text-sky-900/70"
              }`}
            >
              {isCashStep ? (
                <>
                  <Banknote className="h-3.5 w-3.5" />
                  <span>Monto en Efectivo (Boleta SII en Point)</span>
                </>
              ) : (
                <>
                  <CreditCard className="h-3.5 w-3.5" />
                  <span>
                    Monto enviado a Point (
                    {CARD_TYPE_LABELS[currentStep.cardType ?? "debit"]})
                  </span>
                </>
              )}
            </div>
            <div className="mt-1 text-4xl font-black text-slate-950 tabular-nums">
              {formatCLP(currentStep.amountCLP)}
            </div>

            {isCashStep && !isMultiStep && cashReceived !== null && (
              <div className="mt-2 flex items-center justify-center gap-3 rounded-lg bg-white/90 px-3 py-1.5 text-xs font-bold text-slate-700 tabular-nums">
                <span>Recibido: {formatCLP(cashReceived)}</span>
                <span className="text-emerald-800">
                  Vuelto: <strong>{formatCLP(changeAmount)}</strong>
                </span>
              </div>
            )}

            {isMultiStep && stepIndex === 0 && steps[1] && (
              <div className="mt-1.5 rounded-lg bg-white/80 px-2.5 py-1 text-xs font-bold text-slate-700 tabular-nums">
                Luego se enviará el efectivo (
                <strong>{formatCLP(steps[1].amountCLP)}</strong>) para emitir
                su boleta SII en Point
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

          {/* Cancelar durante envío inicial */}
          {phase === "creating" && !cardAlreadyPaid && (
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

          {/* Acciones mientras espera pago/emisión en terminal */}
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
                {isCashStep
                  ? "La venta se guardará automáticamente apenas la máquina Point confirme la boleta en efectivo."
                  : "La venta se confirmará automáticamente apenas el cliente apruebe el pago en la terminal."}
              </p>
            </div>
          )}

          {/* Acciones ante error, rechazo, timeout o cancelación */}
          {isTerminalFailure && (
            <div className="space-y-2 pt-1">
              <button
                type="button"
                onClick={() => void createOrderForStep(stepIndex)}
                className={`flex h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-xl text-sm font-black text-white shadow-sm ${
                  isCashStep
                    ? "bg-emerald-600 hover:bg-emerald-700"
                    : "bg-sky-600 hover:bg-sky-700"
                }`}
              >
                <RefreshCw className="h-4 w-4" />
                {isCashStep
                  ? "Reintentar envío de efectivo a Point"
                  : "Reintentar envío a Point"}
              </button>

              {cardAlreadyPaid ? (
                <button
                  type="button"
                  onClick={() => {
                    if (allCompletedFiredRef.current) return;
                    allCompletedFiredRef.current = true;
                    onAllStepsCompletedRef.current(resolvedCardTypeRef.current);
                  }}
                  className="flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-xl border-2 border-emerald-500 bg-emerald-50 text-xs font-extrabold text-emerald-950 hover:bg-emerald-100"
                >
                  <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  Guardar venta (Tarjeta ya pagada en Point)
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={onFallbackManual}
                    className="flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-xl border-2 border-slate-300 bg-white text-xs font-extrabold text-slate-800 hover:bg-slate-50"
                  >
                    {isCashStep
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
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
