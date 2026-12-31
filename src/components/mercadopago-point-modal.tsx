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
  | "transitioning"
  | "canceling"
  | "processed"
  | "canceled"
  | "failed"
  | "expired"
  | "error";

type ApiMode = "order" | "payment_intent";
type MixedStep = "card" | "cash";

interface ApiErrorDetails {
  message: string;
  httpStatus?: number | null;
  code?: string | null;
  rawDetail?: string | null;
}

const INITIAL_CREATE_TIMEOUT_MS = 15_000;
const POLL_INTERVAL_MS = 2000;
const MIXED_STEP_DELAY_MS = 900;

const POINT_CONNECTION_ERROR_TEXT =
  "❌ No se pudo conectar con la máquina Point (revisa Wi-Fi/4G o Modo PDV de la terminal)";

function getStatusHeadline(
  phase: ModalPhase,
  mpStatus: string,
  activeStepIsCash: boolean,
  isMixedTwoStep: boolean,
  mixedStep: MixedStep
): string {
  const stepPrefix = isMixedTwoStep
    ? mixedStep === "card"
      ? "Paso 1/2 (Tarjeta): "
      : "Paso 2/2 (Efectivo SII): "
    : "";

  if (phase === "transitioning") {
    return "✓ Tarjeta aprobada — enviando Efectivo a Point...";
  }
  if (phase === "creating") {
    return `${stepPrefix}Enviando cobro a la máquina Point...`;
  }
  if (phase === "canceling") {
    return `${stepPrefix}Cancelando cobro en la máquina Point...`;
  }
  if (phase === "processed") {
    return activeStepIsCash
      ? "¡Boleta SII emitida en Mercado Pago Point!"
      : "¡Pago aprobado en Mercado Pago Point!";
  }
  if (phase === "canceled") {
    return `${stepPrefix}Cobro cancelado en la máquina Point`;
  }
  if (phase === "failed") {
    return `${stepPrefix}Pago rechazado en la máquina Point`;
  }
  if (phase === "expired") {
    return `${stepPrefix}Tiempo agotado — la venta NO fue cobrada`;
  }
  if (phase === "error") {
    return "Error de conexión con la máquina Point";
  }

  if (mpStatus === "at_terminal") {
    return activeStepIsCash
      ? `${stepPrefix}Toca «Efectivo» en Point para emitir Boleta SII`
      : `${stepPrefix}Esperando que pasen la tarjeta en la máquina...`;
  }
  if (mpStatus === "action_required") {
    return `${stepPrefix}Esperando confirmación en la pantalla de la máquina...`;
  }
  return activeStepIsCash
    ? `${stepPrefix}Esperando selección de Efectivo en Point...`
    : `${stepPrefix}Esperando que pasen la tarjeta en la máquina...`;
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
  const isMixedTwoStep = paymentMethod === "mixed" && mixedCashAmount > 0;
  const [mixedStep, setMixedStep] = useState<MixedStep>("card");
  const [cardStepApproved, setCardStepApproved] = useState(false);
  const [phase, setPhase] = useState<ModalPhase>("creating");
  const [mpStatus, setMpStatus] = useState<string>("created");
  const [orderId, setOrderId] = useState<string | null>(null);
  const [apiMode, setApiMode] = useState<ApiMode>("order");
  const [errorInfo, setErrorInfo] = useState<ApiErrorDetails | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  const activeStepIsCash = isCash || (isMixedTwoStep && mixedStep === "cash");
  const activeStepAmountCLP =
    isMixedTwoStep && mixedStep === "cash" ? mixedCashAmount : amountCLP;

  const processedFiredRef = useRef(false);
  const resolvedCardTypeRef = useRef<CardType | null>(null);
  const mixedStepRef = useRef<MixedStep>("card");
  const createAbortRef = useRef<AbortController | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const elapsedTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const stepTransitionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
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
    if (stepTransitionTimerRef.current) {
      clearTimeout(stepTransitionTimerRef.current);
      stepTransitionTimerRef.current = null;
    }
  }, []);

  const createOrderForStep = useCallback(
    async (step: MixedStep) => {
      stopAllAsync();
      mixedStepRef.current = step;
      setMixedStep(step);
      processedFiredRef.current = false;
      setPhase("creating");
      setMpStatus("created");
      setOrderId(null);
      setApiMode("order");
      setErrorInfo(null);
      setElapsedSeconds(0);

      const stepIsCash = isCash || (isMixedTwoStep && step === "cash");
      const stepAmountCLP =
        isMixedTwoStep && step === "cash" ? mixedCashAmount : amountCLP;
      const stepDesc = isMixedTwoStep
        ? stepIsCash
          ? `Venta ${storeName} (Efectivo)`
          : `Venta ${storeName} (Tarjeta)`
        : `Venta ${storeName}`;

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
            amountCLP: stepAmountCLP,
            payment_type: stepIsCash ? "cash" : "card",
            cardType,
            description: stepDesc.slice(0, 120),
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
          message: POINT_CONNECTION_ERROR_TEXT,
          httpStatus: data?.httpStatus ?? res.status,
          code: data?.code ?? `http_${res.status}`,
          rawDetail:
            data?.rawDetail ??
            data?.error ??
            `Mercado Pago respondió HTTP ${res.status} al crear la orden.`,
        });
        return;
      }

      // Nunca cerrar la venta al crear la orden: siempre pasar a 'waiting' y confirmar vía polling real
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
              message: POINT_CONNECTION_ERROR_TEXT,
              httpStatus: 504,
              code: "client_timeout_15s",
              rawDetail:
                "Tiempo de espera agotado (15 s) sin respuesta de la terminal.",
            }
          : {
              message: POINT_CONNECTION_ERROR_TEXT,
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
    [amountCLP, isCash, isMixedTwoStep, mixedCashAmount, cardType, storeName, stopAllAsync]
  );

  const createOrderForStepRef = useRef(createOrderForStep);
  createOrderForStepRef.current = createOrderForStep;

  useEffect(() => {
    if (!open) {
      processedFiredRef.current = false;
      resolvedCardTypeRef.current = null;
      mixedStepRef.current = "card";
      setMixedStep("card");
      setCardStepApproved(false);
      stopAllAsync();
      return;
    }

    resolvedCardTypeRef.current = null;
    setCardStepApproved(false);
    void createOrderForStepRef.current("card");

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
    let consecutivePollErrors = 0;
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
              paymentStatus?: string | null;
              isPaymentApproved?: boolean;
              statusDetail?: string | null;
              resolvedCardType?: CardType | null;
              error?: string;
              httpStatus?: number;
              code?: string;
              rawDetail?: string;
            }
          | null;

        if (!res.ok) {
          consecutivePollErrors += 1;
          if (
            res.status === 401 ||
            res.status === 403 ||
            res.status === 404 ||
            consecutivePollErrors >= 4
          ) {
            stopAllAsync();
            setPhase("error");
            setErrorInfo({
              message: POINT_CONNECTION_ERROR_TEXT,
              httpStatus: data?.httpStatus ?? res.status,
              code: data?.code ?? `http_${res.status}`,
              rawDetail: data?.rawDetail ?? data?.error ?? null,
            });
          }
          return;
        }

        consecutivePollErrors = 0;
        const st = (data?.status ?? "").toLowerCase().trim();
        const paymentSt =
          typeof data?.paymentStatus === "string"
            ? data.paymentStatus.toLowerCase().trim()
            : null;
        setMpStatus(st);

        // Validación estricta: SOLO cerrar la venta cuando Mercado Pago confirme
        // explícitamente status === 'processed' Y transactions.payments[0].status === 'processed'
        // (nunca en created, at_terminal, action_required, canceled o failed).
        const isStrictlyApproved =
          st === "processed" &&
          data?.isPaymentApproved === true &&
          (apiMode !== "order" || paymentSt === "processed");

        if (isStrictlyApproved) {
          if (processedFiredRef.current) return;
          processedFiredRef.current = true;
          stopAllAsync();

          // Pago Mixto Paso 1 (Tarjeta) aprobado -> disparar automáticamente Paso 2 (Efectivo para Boleta SII)
          if (isMixedTwoStep && mixedStepRef.current === "card") {
            resolvedCardTypeRef.current = data?.resolvedCardType ?? null;
            setCardStepApproved(true);
            setPhase("transitioning");
            stepTransitionTimerRef.current = setTimeout(() => {
              stepTransitionTimerRef.current = null;
              void createOrderForStepRef.current("cash");
            }, MIXED_STEP_DELAY_MS);
            return;
          }

          setPhase("processed");
          const finalCardType = isMixedTwoStep
            ? resolvedCardTypeRef.current
            : (data?.resolvedCardType ?? null);
          onPaymentProcessedRef.current(finalCardType);
        } else if (st === "canceled" || st === "cancelled") {
          stopAllAsync();
          setPhase("canceled");
          setErrorInfo({
            message:
              "El cobro fue cancelado en la máquina Point. La venta NO se ha cerrado.",
            code: data?.statusDetail ?? "canceled",
            rawDetail: null,
          });
        } else if (st === "failed" || st === "rejected") {
          stopAllAsync();
          setPhase("failed");
          setErrorInfo({
            message:
              mixedStepRef.current === "cash" && isMixedTwoStep
                ? "La emisión en efectivo fue rechazada o falló en la terminal."
                : "La tarjeta fue rechazada o el pago falló en la terminal. La venta NO se ha cerrado.",
            code: data?.statusDetail ?? "failed",
            rawDetail: null,
          });
        } else if (st === "expired") {
          stopAllAsync();
          setPhase("expired");
          setErrorInfo({
            message: POINT_CONNECTION_ERROR_TEXT,
            code: data?.statusDetail ?? "expired",
            rawDetail:
              "La orden expiró sin recibir confirmación de pago en la terminal.",
          });
        }
      } catch {
        consecutivePollErrors += 1;
        if (consecutivePollErrors >= 5) {
          stopAllAsync();
          setPhase("error");
          setErrorInfo({
            message: POINT_CONNECTION_ERROR_TEXT,
            code: "network_lost_polling",
            rawDetail:
              "Se perdió la conexión mientras se consultaba el estado del pago.",
          });
        }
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
  }, [open, phase, orderId, apiMode, isMixedTwoStep, stopAllAsync]);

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
    phase === "creating" ||
    phase === "waiting" ||
    phase === "transitioning" ||
    phase === "canceling";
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
                {isMixedTwoStep
                  ? "Pago Mixto en Point (2 pasos)"
                  : "Mercado Pago Point"}
              </h2>
              <p className="font-mono text-[11px] text-sky-100">{terminalId}</p>
            </div>
          </div>

          {!isBusyWaiting && !cardStepApproved && (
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

        {/* Indicador de 2 pasos para Pago Mixto (Tarjeta -> Efectivo SII) */}
        {isMixedTwoStep && (
          <div className="grid grid-cols-2 gap-2 border-b border-slate-200 bg-slate-50 px-5 py-3 text-xs font-extrabold">
            <div
              className={`flex items-center justify-between rounded-xl border px-3 py-2 ${
                cardStepApproved
                  ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                  : "border-sky-300 bg-sky-50 text-sky-950"
              }`}
            >
              <span>1. Tarjeta</span>
              <span className="tabular-nums">
                {cardStepApproved ? "✓ " : ""}
                {formatCLP(amountCLP)}
              </span>
            </div>
            <div
              className={`flex items-center justify-between rounded-xl border px-3 py-2 ${
                mixedStep === "cash" && phase === "processed"
                  ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                  : mixedStep === "cash"
                    ? "border-emerald-400 bg-emerald-50 text-emerald-950"
                    : "border-slate-200 bg-white text-slate-400"
              }`}
            >
              <span>2. Efectivo SII</span>
              <span className="tabular-nums">{formatCLP(mixedCashAmount)}</span>
            </div>
          </div>
        )}

        {/* Cuerpo */}
        <div className="space-y-4 p-6 text-center">
          <div className="flex justify-center">
            {phase === "processed" || phase === "transitioning" ? (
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
              {getStatusHeadline(
                phase,
                mpStatus,
                activeStepIsCash,
                isMixedTwoStep,
                mixedStep
              )}
            </h3>
            {phase === "creating" && (
              <p className="mt-1 text-xs font-semibold text-slate-500">
                Conectando con Mercado Pago (máx. 15 s)...
              </p>
            )}
            {phase === "transitioning" && (
              <p className="mt-1 text-xs font-bold text-emerald-700">
                Enviando automáticamente {formatCLP(mixedCashAmount)} en
                Efectivo para Boleta SII...
              </p>
            )}
            {phase === "waiting" && (
              <p className="mt-1 text-xs font-semibold text-slate-500">
                Consultando estado cada 2 s · {elapsedSeconds}s ·{" "}
                {apiMode === "payment_intent" ? "Point API" : "Orders API"}
              </p>
            )}
          </div>

          {/* Monto enviado a la máquina en el paso actual */}
          <div
            className={`rounded-2xl border-2 px-4 py-3.5 ${
              activeStepIsCash
                ? "border-emerald-200 bg-emerald-50"
                : "border-sky-200 bg-sky-50"
            }`}
          >
            <div
              className={`flex items-center justify-center gap-1.5 text-xs font-extrabold uppercase tracking-wider ${
                activeStepIsCash ? "text-emerald-900/75" : "text-sky-900/70"
              }`}
            >
              <CreditCard className="h-3.5 w-3.5" />
              <span>
                {activeStepIsCash
                  ? "Efectivo en Point (toca Efectivo para Boleta SII)"
                  : `Monto tarjeta en Point (${CARD_TYPE_LABELS[cardType]})`}
              </span>
            </div>
            <div className="mt-1 text-4xl font-black text-slate-950 tabular-nums">
              {formatCLP(activeStepAmountCLP)}
            </div>
            {isCash && cashReceived !== null && (
              <div className="mt-2 flex items-center justify-center gap-3 rounded-lg bg-white/90 px-3 py-1.5 text-xs font-bold text-slate-700 tabular-nums">
                <span>Recibido: {formatCLP(cashReceived)}</span>
                <span className="text-emerald-800">
                  Vuelto: <strong>{formatCLP(changeAmount)}</strong>
                </span>
              </div>
            )}
            {isMixedTwoStep && mixedStep === "card" && (
              <div className="mt-1.5 rounded-lg bg-white/80 px-2.5 py-1 text-xs font-bold text-slate-700 tabular-nums">
                Luego se enviará automáticamente{" "}
                <strong className="text-emerald-800">
                  {formatCLP(mixedCashAmount)}
                </strong>{" "}
                en Efectivo para Boleta SII
              </div>
            )}
            {isMixedTwoStep && mixedStep === "cash" && (
              <div className="mt-1.5 rounded-lg bg-white/90 px-2.5 py-1 text-xs font-bold text-emerald-800 tabular-nums">
                ✓ Tarjeta ({formatCLP(amountCLP)}) ya aprobada — emite ahora la
                boleta por el efectivo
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

          {phase === "creating" && !cardStepApproved && (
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
                {isMixedTwoStep && mixedStep === "card"
                  ? "Al aprobarse la tarjeta, se enviará automáticamente el efectivo a la máquina."
                  : "La venta se confirmará automáticamente apenas completes la operación en la terminal."}
              </p>
            </div>
          )}

          {isTerminalFailure && (
            <div className="space-y-2 pt-1">
              <button
                type="button"
                onClick={() =>
                  void createOrderForStep(cardStepApproved ? "cash" : "card")
                }
                className="flex h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-sky-600 text-sm font-black text-white shadow-sm hover:bg-sky-700"
              >
                <RefreshCw className="h-4 w-4" />
                {cardStepApproved
                  ? `Reintentar Paso 2 (Efectivo ${formatCLP(mixedCashAmount)})`
                  : "Reintentar envío a Point"}
              </button>

              {cardStepApproved ? (
                <button
                  type="button"
                  onClick={() =>
                    onPaymentProcessedRef.current(resolvedCardTypeRef.current)
                  }
                  className="flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-xl border-2 border-emerald-400 bg-emerald-50 text-xs font-extrabold text-emerald-900 hover:bg-emerald-100"
                >
                  Finalizar venta en POS (tarjeta ya cobrada)
                </button>
              ) : (
                <>
                  {isCash && (
                    <button
                      type="button"
                      onClick={onFallbackManual}
                      className="flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-xl border-2 border-slate-300 bg-white text-xs font-extrabold text-slate-800 hover:bg-slate-50"
                    >
                      Registrar efectivo solo en POS (sin boleta Point)
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={onClose}
                    className="flex h-11 w-full cursor-pointer items-center justify-center rounded-xl border-2 border-slate-300 bg-white text-xs font-extrabold text-slate-700 hover:bg-slate-50"
                  >
                    Volver al carrito (la venta NO fue cobrada)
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
