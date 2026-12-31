import crypto from "node:crypto";

const MP_API_BASE = "https://api.mercadopago.com";
const MP_DEFAULT_TIMEOUT_MS = 12_000;
const TOKEN_ENC_PREFIX = "enc:v1:";

export type MercadoPagoOperatingMode = "PDV" | "STANDALONE";
export type MercadoPagoOrderApiMode = "order" | "payment_intent";
export type MercadoPagoPointPaymentType = "card" | "cash";

export interface MercadoPagoTerminalItem {
  id: string;
  posId: string | null;
  storeId: string | null;
  externalPosId: string | null;
  operatingMode: string;
  status: string | null;
}

export interface MercadoPagoPointOrderSnapshot {
  orderId: string;
  apiMode: MercadoPagoOrderApiMode;
  status: string;
  paymentStatus: string | null;
  isPaymentApproved: boolean;
  statusDetail: string | null;
  externalReference: string | null;
  resolvedCardType: "debit" | "credit" | null;
}

/**
 * Detecta si un error de Mercado Pago indica que la terminal física
 * está fuera de Modo PDV (ej. en STANDALONE) para re-activarla automáticamente.
 */
export function isTerminalNotInPdvModeError(err: unknown): boolean {
  if (!(err instanceof MercadoPagoApiError)) return false;
  const combined =
    `${err.mpCode ?? ""} ${err.rawDetail ?? ""} ${err.message ?? ""}`.toLowerCase();
  return (
    combined.includes("operating_mode") ||
    combined.includes("standalone") ||
    combined.includes("not in pdv") ||
    combined.includes("not_in_pdv") ||
    combined.includes("pdv mode") ||
    combined.includes("modo pdv") ||
    combined.includes("point_mode") ||
    combined.includes("terminal_mode")
  );
}

export class MercadoPagoApiError extends Error {
  public readonly statusCode: number;
  public readonly mpCode: string | null;
  public readonly rawDetail: string | null;

  constructor(
    message: string,
    statusCode = 502,
    mpCode: string | null = null,
    rawDetail: string | null = null
  ) {
    super(message);
    this.name = "MercadoPagoApiError";
    this.statusCode = statusCode;
    this.mpCode = mpCode;
    this.rawDetail = rawDetail;
  }
}

function getTokenEncryptionKey(): Buffer {
  const secret =
    process.env.SESSION_SECRET?.trim() ||
    process.env.DATABASE_URL?.trim() ||
    "pos-almacen-chile-mp-fallback-key";
  return crypto
    .createHash("sha256")
    .update(`${secret}:mp_point_token_v1`)
    .digest();
}

/**
 * Limpia y normaliza un Access Token de Mercado Pago recibido del usuario o leído de BD:
 * - Si viene vacío, null, undefined o enmascarado con asteriscos/viñetas (*** / •••), devuelve null
 *   para jamás sobrescribir ni enviar un token corrupto.
 * - Elimina espacios, saltos de línea y cualquier prefijo accidental "Bearer ".
 */
export function normalizeMpAccessTokenInput(
  raw: string | null | undefined
): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw
    .replace(/[\r\n\t]+/g, "")
    .trim()
    .replace(/^Bearer\s+/i, "")
    .trim();
  if (!trimmed) return null;
  if (/[*•]/.test(trimmed)) return null;
  return trimmed;
}

/**
 * Encripta el Access Token de Mercado Pago con AES-256-GCM antes de guardarlo en Neon.
 * Aplica limpieza (.trim() y remoción de prefijo Bearer) antes de cifrar.
 * Jamás se devuelve en texto plano al navegador.
 */
export function encryptMpAccessToken(plainToken: string): string {
  const cleaned = normalizeMpAccessTokenInput(plainToken);
  if (!cleaned) {
    throw new Error("El Access Token de Mercado Pago no puede estar vacío ni enmascarado.");
  }
  const key = getTokenEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([
    cipher.update(cleaned, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `${TOKEN_ENC_PREFIX}${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

/**
 * Desencripta y limpia (.trim()) el Access Token almacenado en Neon solo dentro del servidor.
 */
export function decryptMpAccessToken(
  storedValue: string | null | undefined
): string | null {
  if (!storedValue) return null;
  const trimmed = storedValue.trim();
  if (!trimmed) return null;

  if (!trimmed.startsWith(TOKEN_ENC_PREFIX)) {
    return normalizeMpAccessTokenInput(trimmed);
  }

  const rest = trimmed.slice(TOKEN_ENC_PREFIX.length);
  const parts = rest.split(":");
  if (parts.length !== 3) {
    throw new Error(
      "Formato de token guardado inválido. Vuelve a ingresar tu Access Token."
    );
  }

  const [ivHex, tagHex, dataHex] = parts;
  const key = getTokenEncryptionKey();
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(ivHex, "hex")
  );
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataHex, "hex")),
    decipher.final(),
  ]);
  return normalizeMpAccessTokenInput(decrypted.toString("utf8"));
}

/**
 * Helper único para leer y limpiar el Access Token de una tienda desde Neon (stores.mp_access_token).
 */
export function resolveStoreMpAccessToken(store: {
  mpAccessToken: string | null | undefined;
}): string | null {
  return decryptMpAccessToken(store.mpAccessToken);
}

function parseMpErrorPayload(body: unknown): {
  code: string | null;
  message: string | null;
  detail: string | null;
} {
  if (!body || typeof body !== "object") {
    return { code: null, message: null, detail: null };
  }
  const obj = body as Record<string, unknown>;
  const parts: string[] = [];
  let code: string | null = null;
  let primaryMessage: string | null = null;

  if (typeof obj.error === "string" && obj.error.trim()) {
    code = obj.error.trim();
  } else if (typeof obj.code === "string" && obj.code.trim()) {
    code = obj.code.trim();
  }

  if (typeof obj.message === "string" && obj.message.trim()) {
    primaryMessage = obj.message.trim();
    parts.push(`message: ${primaryMessage}`);
  }

  if (Array.isArray(obj.errors) && obj.errors.length > 0) {
    const errSummaries = obj.errors
      .map((entry) => {
        if (!entry || typeof entry !== "object") return null;
        const e = entry as Record<string, unknown>;
        const eCode = typeof e.code === "string" ? e.code : null;
        const eMsg = typeof e.message === "string" ? e.message : null;
        const eDetails = Array.isArray(e.details)
          ? e.details.filter((d): d is string => typeof d === "string")
          : [];
        if (!code && eCode) code = eCode;
        if (!primaryMessage && eMsg) primaryMessage = eMsg;
        return [eCode, eMsg, ...eDetails].filter(Boolean).join(" - ");
      })
      .filter((s): s is string => Boolean(s));
    if (errSummaries.length > 0) {
      parts.push(`errors: ${errSummaries.join("; ")}`);
    }
  }

  if (Array.isArray(obj.cause) && obj.cause.length > 0) {
    const causeSummaries = obj.cause
      .map((entry) => {
        if (!entry || typeof entry !== "object") return String(entry);
        const c = entry as Record<string, unknown>;
        const cCode =
          c.code !== undefined && c.code !== null ? String(c.code) : null;
        const cDesc =
          typeof c.description === "string"
            ? c.description
            : typeof c.message === "string"
              ? c.message
              : null;
        if (!code && cCode) code = cCode;
        if (!primaryMessage && cDesc) primaryMessage = cDesc;
        return [cCode, cDesc].filter(Boolean).join(" - ");
      })
      .filter((s): s is string => Boolean(s));
    if (causeSummaries.length > 0) {
      parts.push(`cause: ${causeSummaries.join("; ")}`);
    }
  }

  const detail = parts.length > 0 ? parts.join(" | ") : primaryMessage;
  return { code, message: primaryMessage, detail };
}

function mapMercadoPagoErrorToSpanish(
  status: number,
  code: string | null,
  rawDetail: string | null
): string {
  const combined = `${code ?? ""} ${rawDetail ?? ""}`.toLowerCase();
  const detailSuffix = rawDetail ? ` — ${rawDetail}` : "";

  if (
    combined.includes("already_queued_order_on_terminal") ||
    combined.includes("already has an order") ||
    combined.includes("queued") ||
    status === 409
  ) {
    return `La máquina Point ya tiene un cobro pendiente en pantalla (HTTP ${status}${detailSuffix}).`;
  }
  if (
    combined.includes("operating_mode") ||
    combined.includes("not in pdv") ||
    combined.includes("standalone")
  ) {
    return `La máquina Point no está en Modo PDV (HTTP ${status}${detailSuffix}). Actívala en Configuración > Terminal Mercado Pago Point.`;
  }
  if (status === 401) {
    return `Mercado Pago rechazó la autenticación (HTTP 401${code ? ` · ${code}` : ""})${detailSuffix}`;
  }
  if (status === 403) {
    return `Mercado Pago denegó el permiso para esta operación (HTTP 403${code ? ` · ${code}` : ""})${detailSuffix}`;
  }
  if (status === 429) {
    return `Mercado Pago limitó temporalmente las peticiones (HTTP 429)${detailSuffix}`;
  }
  return `Mercado Pago respondió HTTP ${status}${code ? ` (${code})` : ""}${detailSuffix}`;
}

async function mpFetchJson(
  path: string,
  options: {
    method: "GET" | "POST" | "PATCH" | "DELETE";
    accessToken: string;
    body?: Record<string, unknown>;
    extraHeaders?: Record<string, string>;
    timeoutMs?: number;
  }
): Promise<{ status: number; data: unknown }> {
  const cleanToken = normalizeMpAccessTokenInput(options.accessToken);
  if (!cleanToken) {
    throw new MercadoPagoApiError(
      "El Access Token de Mercado Pago está vacío o enmascarado. Ingrésalo nuevamente en /configuracion.",
      400,
      "empty_access_token"
    );
  }

  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? MP_DEFAULT_TIMEOUT_MS;
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(`${MP_API_BASE}${path}`, {
      method: options.method,
      headers: {
        Authorization: `Bearer ${cleanToken}`,
        Accept: "application/json",
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(options.extraHeaders ?? {}),
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      signal: controller.signal,
      cache: "no-store",
    });

    const text = await res.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { message: text.slice(0, 240) };
      }
    }

    if (!res.ok) {
      const parsedErr = parseMpErrorPayload(data);
      const rawDetail =
        parsedErr.detail ??
        (text ? text.slice(0, 260) : `HTTP ${res.status}`);
      throw new MercadoPagoApiError(
        mapMercadoPagoErrorToSpanish(res.status, parsedErr.code, rawDetail),
        res.status,
        parsedErr.code,
        rawDetail
      );
    }

    return { status: res.status, data };
  } catch (err) {
    if (err instanceof MercadoPagoApiError) throw err;
    const isAbort =
      err instanceof Error &&
      (err.name === "AbortError" ||
        err.message.toLowerCase().includes("aborted"));
    if (isAbort) {
      throw new MercadoPagoApiError(
        `Tiempo de espera agotado (${Math.round(timeoutMs / 1000)} s) al contactar a Mercado Pago.`,
        504,
        "timeout",
        `Timeout tras ${timeoutMs}ms en ${options.method} ${path}`
      );
    }
    const detail = err instanceof Error ? err.message : String(err);
    throw new MercadoPagoApiError(
      "Error de conexión con Mercado Pago. Verifica que tengas internet activo.",
      502,
      "network_error",
      detail
    );
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Lista las máquinas Point asociadas a la cuenta de Mercado Pago del local.
 * GET https://api.mercadopago.com/terminals/v1/list
 */
export async function listMercadoPagoTerminals(
  accessToken: string
): Promise<MercadoPagoTerminalItem[]> {
  const { data } = await mpFetchJson("/terminals/v1/list", {
    method: "GET",
    accessToken,
  });

  const root = (data && typeof data === "object"
    ? (data as Record<string, unknown>)
    : {}) as Record<string, unknown>;

  const nestedData =
    root.data && typeof root.data === "object"
      ? (root.data as Record<string, unknown>)
      : root;

  const rawList = Array.isArray(nestedData.terminals)
    ? nestedData.terminals
    : Array.isArray(root.terminals)
      ? root.terminals
      : [];

  const terminals: MercadoPagoTerminalItem[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const id = typeof row.id === "string" ? row.id.trim() : "";
    if (!id) continue;
    terminals.push({
      id,
      posId:
        row.pos_id !== undefined && row.pos_id !== null
          ? String(row.pos_id)
          : null,
      storeId:
        row.store_id !== undefined && row.store_id !== null
          ? String(row.store_id)
          : null,
      externalPosId:
        typeof row.external_pos_id === "string" ? row.external_pos_id : null,
      operatingMode:
        typeof row.operating_mode === "string"
          ? row.operating_mode
          : "STANDALONE",
      status: typeof row.status === "string" ? row.status : null,
    });
  }

  return terminals;
}

/**
 * Cambia el modo de operación de un terminal Point ('PDV' o 'STANDALONE').
 * PATCH https://api.mercadopago.com/terminals/v1/setup
 */
export async function setupMercadoPagoTerminalMode(params: {
  accessToken: string;
  terminalId: string;
  operatingMode: MercadoPagoOperatingMode;
}): Promise<void> {
  await mpFetchJson("/terminals/v1/setup", {
    method: "PATCH",
    accessToken: params.accessToken,
    body: {
      terminals: [
        {
          id: params.terminalId,
          operating_mode: params.operatingMode,
        },
      ],
    },
  });
}

function extractOrderSnapshot(data: unknown): MercadoPagoPointOrderSnapshot {
  const obj = (data && typeof data === "object"
    ? (data as Record<string, unknown>)
    : {}) as Record<string, unknown>;

  const orderId = typeof obj.id === "string" ? obj.id : "";
  const rawOrderStatus =
    typeof obj.status === "string" ? obj.status.toLowerCase().trim() : "created";
  const statusDetail =
    typeof obj.status_detail === "string" ? obj.status_detail : null;
  const externalReference =
    typeof obj.external_reference === "string" ? obj.external_reference : null;

  let resolvedCardType: "debit" | "credit" | null = null;
  let paymentStatus: string | null = null;

  const tx =
    obj.transactions && typeof obj.transactions === "object"
      ? (obj.transactions as Record<string, unknown>)
      : null;
  const payments = tx && Array.isArray(tx.payments) ? tx.payments : [];
  if (payments.length > 0 && payments[0] && typeof payments[0] === "object") {
    const firstPayment = payments[0] as Record<string, unknown>;
    if (typeof firstPayment.status === "string" && firstPayment.status.trim()) {
      paymentStatus = firstPayment.status.toLowerCase().trim();
    }
    const pm =
      firstPayment.payment_method &&
      typeof firstPayment.payment_method === "object"
        ? (firstPayment.payment_method as Record<string, unknown>)
        : null;
    const pmType = typeof pm?.type === "string" ? pm.type.toLowerCase() : "";
    if (pmType.includes("debit")) resolvedCardType = "debit";
    else if (pmType.includes("credit")) resolvedCardType = "credit";
  }

  // Validación estricta: SOLO es pago aprobado real cuando TANTO la orden
  // como transactions.payments[0].status confirman explícitamente 'processed'.
  const isPaymentApproved =
    rawOrderStatus === "processed" && paymentStatus === "processed";

  // Si la orden figura 'processed' pero el pago interno falló o se canceló, jamás reportarla como aprobada
  let effectiveStatus = rawOrderStatus;
  if (rawOrderStatus === "processed" && !isPaymentApproved) {
    if (paymentStatus === "canceled" || paymentStatus === "cancelled") {
      effectiveStatus = "canceled";
    } else if (
      paymentStatus === "failed" ||
      paymentStatus === "rejected" ||
      paymentStatus === "refunded"
    ) {
      effectiveStatus = "failed";
    } else if (paymentStatus === "expired") {
      effectiveStatus = "expired";
    } else {
      // Aún procesándose en terminal: mantener en espera
      effectiveStatus = "action_required";
    }
  }

  return {
    orderId,
    apiMode: "order",
    status: effectiveStatus,
    paymentStatus,
    isPaymentApproved,
    statusDetail,
    externalReference,
    resolvedCardType,
  };
}

function mapPaymentIntentStateToOrderStatus(state: string): string {
  const upper = state.toUpperCase();
  if (upper === "FINISHED") return "processed";
  if (upper === "ON_TERMINAL" || upper === "PROCESSING") return "at_terminal";
  if (upper === "OPEN") return "created";
  if (upper === "CANCELED" || upper === "ABANDONED") return "canceled";
  if (upper === "ERROR") return "failed";
  return state.toLowerCase() || "created";
}

function extractPaymentIntentSnapshot(
  data: unknown
): MercadoPagoPointOrderSnapshot {
  const obj = (data && typeof data === "object"
    ? (data as Record<string, unknown>)
    : {}) as Record<string, unknown>;

  const orderId = typeof obj.id === "string" ? obj.id : "";
  const rawState = typeof obj.state === "string" ? obj.state : "OPEN";
  let status = mapPaymentIntentStateToOrderStatus(rawState);
  const additional =
    obj.additional_info && typeof obj.additional_info === "object"
      ? (obj.additional_info as Record<string, unknown>)
      : null;
  const externalReference =
    typeof additional?.external_reference === "string"
      ? additional.external_reference
      : null;

  let resolvedCardType: "debit" | "credit" | null = null;
  const paymentObj =
    obj.payment && typeof obj.payment === "object"
      ? (obj.payment as Record<string, unknown>)
      : null;
  const pType =
    typeof paymentObj?.type === "string" ? paymentObj.type.toLowerCase() : "";
  if (pType.includes("debit")) resolvedCardType = "debit";
  else if (pType.includes("credit")) resolvedCardType = "credit";

  const hasPaymentId =
    paymentObj?.id !== undefined &&
    paymentObj?.id !== null &&
    String(paymentObj.id).trim().length > 0;
  const rawPaymentStatus =
    typeof paymentObj?.status === "string"
      ? paymentObj.status.toLowerCase().trim()
      : null;

  // En Payment Intents, FINISHED solo cuenta como aprobado si existe un payment.id real
  // y su estado (cuando viene presente) es approved/processed.
  const isPaymentApproved =
    rawState.toUpperCase() === "FINISHED" &&
    hasPaymentId &&
    (rawPaymentStatus === null ||
      rawPaymentStatus === "approved" ||
      rawPaymentStatus === "processed");

  if (status === "processed" && !isPaymentApproved) {
    status = rawPaymentStatus === "canceled" ? "canceled" : "failed";
  }

  return {
    orderId,
    apiMode: "payment_intent",
    status,
    paymentStatus: isPaymentApproved ? "processed" : rawPaymentStatus,
    isPaymentApproved,
    statusDetail: rawState,
    externalReference,
    resolvedCardType,
  };
}

function shouldFallbackFromOrdersError(err: MercadoPagoApiError): boolean {
  // No hacer fallback si el Access Token es inválido, si la terminal está fuera de PDV
  // (debe re-activarse PDV primero) o si ya existe una orden en cola en la terminal.
  if (err.statusCode === 401 || err.statusCode === 403 || err.statusCode === 409) {
    return false;
  }
  if (isTerminalNotInPdvModeError(err)) {
    return false;
  }
  const combined = `${err.mpCode ?? ""} ${err.rawDetail ?? ""}`.toLowerCase();
  if (
    combined.includes("already_queued_order_on_terminal") ||
    combined.includes("already has an order") ||
    combined.includes("unauthorized") ||
    combined.includes("invalid_token")
  ) {
    return false;
  }
  // Para errores de formato (400/422) o incompatibilidad de terminal/cuenta (404/400/500), probar fallback
  return (
    err.statusCode === 400 ||
    err.statusCode === 404 ||
    err.statusCode === 422 ||
    err.statusCode === 500
  );
}

/**
 * Envía un cobro presencial a una máquina Mercado Pago Point Smart (ej. Newland N950 Chile):
 * - Monto siempre como string entero CLP sin decimales en transactions.payments[0].amount (sin total_amount en raíz).
 * - Si paymentType === "card": incluye default_type ('debit_card' | 'credit_card') para saltar directo a acercar/insertar
 *   tarjeta en la terminal, con fallback limpio sin payment/payment_method si la terminal rechazara ese campo.
 * - Si paymentType === "cash": envía la orden estándar SIN objeto payment para abrir el selector en pantalla y elegir Efectivo (Boleta SII).
 */
export async function createMercadoPagoPointOrder(params: {
  accessToken: string;
  terminalId: string;
  amountCLP: number;
  externalReference: string;
  description: string;
  paymentType?: MercadoPagoPointPaymentType;
  cardType?: "debit" | "credit";
}): Promise<MercadoPagoPointOrderSnapshot> {
  const intAmount = Math.round(params.amountCLP);
  if (!Number.isInteger(intAmount) || intAmount <= 0) {
    throw new MercadoPagoApiError(
      "El monto a cobrar debe ser mayor a $0 CLP.",
      400,
      "invalid_amount"
    );
  }

  const paymentType: MercadoPagoPointPaymentType =
    params.paymentType === "cash" ? "cash" : "card";
  const cardType = params.cardType === "credit" ? "credit" : "debit";
  const defaultCardType = cardType === "credit" ? "credit_card" : "debit_card";
  const integerAmountStr = String(intAmount);
  const cleanDescription = params.description.slice(0, 120);

  const attemptErrors: string[] = [];
  let primaryError: MercadoPagoApiError | null = null;

  type OrderVariant = {
    label: string;
    refSuffix: string;
    config: Record<string, unknown>;
    timeoutMs: number;
  };

  const orderVariants: OrderVariant[] =
    paymentType === "card"
      ? [
          {
            label: "v1/orders (point.payment default_type)",
            refSuffix: "",
            config: {
              point: {
                terminal_id: params.terminalId,
                payment: {
                  default_type: defaultCardType,
                },
              },
            },
            timeoutMs: 5_500,
          },
          {
            label: "v1/orders (payment_method default_type)",
            refSuffix: "-pm",
            config: {
              point: {
                terminal_id: params.terminalId,
              },
              payment_method: {
                default_type: defaultCardType,
              },
            },
            timeoutMs: 4_500,
          },
          {
            label: "v1/orders (estándar sin payment)",
            refSuffix: "-std",
            config: {
              point: {
                terminal_id: params.terminalId,
              },
            },
            timeoutMs: 4_500,
          },
        ]
      : [
          {
            label: "v1/orders (efectivo estándar sin payment)",
            refSuffix: "",
            config: {
              point: {
                terminal_id: params.terminalId,
              },
            },
            timeoutMs: 7_500,
          },
        ];

  for (const variant of orderVariants) {
    try {
      const { data } = await mpFetchJson("/v1/orders", {
        method: "POST",
        accessToken: params.accessToken,
        timeoutMs: variant.timeoutMs,
        extraHeaders: {
          "X-Idempotency-Key": crypto.randomUUID(),
        },
        body: {
          type: "point",
          external_reference: `${params.externalReference}${variant.refSuffix}`,
          expiration_time: "PT5M",
          description: cleanDescription,
          transactions: {
            payments: [
              {
                amount: integerAmountStr,
              },
            ],
          },
          config: variant.config,
        },
      });
      const snapshot = extractOrderSnapshot(data);
      if (snapshot.orderId) return snapshot;
    } catch (err) {
      if (err instanceof MercadoPagoApiError) {
        if (!primaryError) primaryError = err;
        attemptErrors.push(
          `${variant.label}: HTTP ${err.statusCode} [${err.mpCode ?? "error"}] ${err.rawDetail ?? err.message}`
        );
        if (!shouldFallbackFromOrdersError(err)) {
          throw err;
        }
      } else {
        throw err;
      }
    }
  }

  // Fallback automático final: Endpoint clásico Point Payment Intents
  // POST https://api.mercadopago.com/point/integration-api/devices/{terminal_id}/payment-intents
  try {
    const { data } = await mpFetchJson(
      `/point/integration-api/devices/${encodeURIComponent(params.terminalId)}/payment-intents`,
      {
        method: "POST",
        accessToken: params.accessToken,
        timeoutMs: 5_000,
        extraHeaders: {
          "X-Idempotency-Key": crypto.randomUUID(),
        },
        body: {
          amount: intAmount,
          description: cleanDescription,
          ...(paymentType === "card"
            ? {
                payment: {
                  type: defaultCardType,
                  ...(cardType === "credit" ? { installments: 1 } : {}),
                },
              }
            : {}),
          additional_info: {
            external_reference: params.externalReference,
            print_on_terminal: true,
          },
        },
      }
    );

    const snapshot = extractPaymentIntentSnapshot(data);
    if (snapshot.orderId) {
      return snapshot;
    }
  } catch (fallbackErr) {
    if (fallbackErr instanceof MercadoPagoApiError) {
      attemptErrors.push(
        `payment-intents: HTTP ${fallbackErr.statusCode} [${fallbackErr.mpCode ?? "error"}] ${fallbackErr.rawDetail ?? fallbackErr.message}`
      );
      const combinedDetail = attemptErrors.join(" | ");
      throw new MercadoPagoApiError(
        fallbackErr.message,
        fallbackErr.statusCode,
        fallbackErr.mpCode ?? primaryError?.mpCode ?? "point_error",
        combinedDetail
      );
    }
  }

  if (primaryError) {
    throw new MercadoPagoApiError(
      primaryError.message,
      primaryError.statusCode,
      primaryError.mpCode,
      attemptErrors.join(" | ")
    );
  }

  throw new MercadoPagoApiError(
    "Mercado Pago no devolvió un identificador de orden válido.",
    502,
    "invalid_response"
  );
}

/**
 * Consulta el estado en vivo de una orden Point (Orders API o Payment Intents fallback).
 */
export async function getMercadoPagoPointOrder(
  accessToken: string,
  orderId: string,
  apiMode: MercadoPagoOrderApiMode = "order"
): Promise<MercadoPagoPointOrderSnapshot> {
  if (apiMode === "payment_intent") {
    const { data } = await mpFetchJson(
      `/point/integration-api/payment-intents/${encodeURIComponent(orderId)}`,
      {
        method: "GET",
        accessToken,
        timeoutMs: 8_000,
      }
    );
    return extractPaymentIntentSnapshot(data);
  }

  const { data } = await mpFetchJson(
    `/v1/orders/${encodeURIComponent(orderId)}`,
    {
      method: "GET",
      accessToken,
      timeoutMs: 8_000,
    }
  );
  return extractOrderSnapshot(data);
}

/**
 * Cancela una orden activa en cola o desplegada en pantalla de la máquina Point
 * (soporta tanto POST /v1/orders/{id}/cancel como DELETE /point/integration-api/devices/{terminal}/payment-intents/{id}).
 */
export async function cancelMercadoPagoPointOrder(params: {
  accessToken: string;
  orderId: string;
  terminalId: string;
  apiMode?: MercadoPagoOrderApiMode;
}): Promise<{ status: string }> {
  if (params.apiMode === "payment_intent") {
    await mpFetchJson(
      `/point/integration-api/devices/${encodeURIComponent(params.terminalId)}/payment-intents/${encodeURIComponent(params.orderId)}`,
      {
        method: "DELETE",
        accessToken: params.accessToken,
        timeoutMs: 10_000,
      }
    );
    return { status: "canceled" };
  }

  const { data } = await mpFetchJson(
    `/v1/orders/${encodeURIComponent(params.orderId)}/cancel`,
    {
      method: "POST",
      accessToken: params.accessToken,
      timeoutMs: 10_000,
      extraHeaders: {
        "X-Idempotency-Key": crypto.randomUUID(),
        "x-allow-cancelable-status": "at_terminal",
      },
    }
  );

  const snapshot = extractOrderSnapshot(data);
  return { status: snapshot.status || "canceled" };
}
