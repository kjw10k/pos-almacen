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
}

export interface MercadoPagoPointOrderSnapshot {
  orderId: string;
  apiMode: MercadoPagoOrderApiMode;
  status: string;
  statusDetail: string | null;
  externalReference: string | null;
  resolvedCardType: "debit" | "credit" | null;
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
 * Encripta el Access Token de Mercado Pago con AES-256-GCM antes de guardarlo en Neon.
 * Jamás se devuelve en texto plano al navegador.
 */
export function encryptMpAccessToken(plainToken: string): string {
  const trimmed = plainToken.trim();
  if (!trimmed) {
    throw new Error("El Access Token de Mercado Pago no puede estar vacío.");
  }
  const key = getTokenEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([
    cipher.update(trimmed, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `${TOKEN_ENC_PREFIX}${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

/**
 * Desencripta el Access Token almacenado en Neon solo dentro del servidor.
 */
export function decryptMpAccessToken(
  storedValue: string | null | undefined
): string | null {
  if (!storedValue) return null;
  const trimmed = storedValue.trim();
  if (!trimmed) return null;

  if (!trimmed.startsWith(TOKEN_ENC_PREFIX)) {
    return trimmed;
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
  return decrypted.toString("utf8").trim();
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

  if (Array.isArray(obj.errors) && obj.errors.length > 0) {
    const first = obj.errors[0] as Record<string, unknown>;
    const code = typeof first.code === "string" ? first.code : null;
    const msg = typeof first.message === "string" ? first.message : null;
    const detailsArr = Array.isArray(first.details)
      ? first.details.filter((d): d is string => typeof d === "string")
      : [];
    const detail = [msg, ...detailsArr].filter(Boolean).join(" — ") || null;
    return { code, message: msg, detail };
  }

  if (Array.isArray(obj.cause) && obj.cause.length > 0) {
    const first = obj.cause[0] as Record<string, unknown>;
    const code =
      first.code !== undefined && first.code !== null
        ? String(first.code)
        : typeof obj.error === "string"
          ? obj.error
          : null;
    const desc =
      typeof first.description === "string"
        ? first.description
        : typeof obj.message === "string"
          ? obj.message
          : null;
    return { code, message: desc, detail: desc };
  }

  const code =
    typeof obj.error === "string"
      ? obj.error
      : typeof obj.code === "string"
        ? obj.code
        : null;
  const message = typeof obj.message === "string" ? obj.message : null;
  return { code, message, detail: message };
}

function mapMercadoPagoErrorToSpanish(
  status: number,
  code: string | null,
  rawMessage: string | null
): string {
  const combined = `${code ?? ""} ${rawMessage ?? ""}`.toLowerCase();

  if (
    status === 401 ||
    status === 403 ||
    combined.includes("unauthorized") ||
    combined.includes("invalid_token")
  ) {
    return "Access Token de Mercado Pago inválido o sin permisos para Point. Verifica tus credenciales de Producción.";
  }
  if (
    combined.includes("already_queued_order_on_terminal") ||
    combined.includes("already has an order") ||
    combined.includes("queued") ||
    status === 409
  ) {
    return "La máquina Point ya tiene un cobro pendiente en pantalla. Cancélalo en la terminal e intenta nuevamente.";
  }
  if (
    combined.includes("operating_mode") ||
    combined.includes("not in pdv") ||
    combined.includes("standalone")
  ) {
    return "La máquina Point no está en modo PDV. Actívala en Configuración > Terminal Mercado Pago Point.";
  }
  if (
    combined.includes("terminal") &&
    (status === 404 ||
      combined.includes("not_found") ||
      combined.includes("invalid"))
  ) {
    return "No se encontró la terminal Point configurada en tu cuenta de Mercado Pago.";
  }
  if (status === 429) {
    return "Mercado Pago limitó temporalmente las peticiones. Espera unos segundos e intenta nuevamente.";
  }
  if (rawMessage && rawMessage.length <= 240) {
    return `Mercado Pago (HTTP ${status}${code ? ` · ${code}` : ""}): ${rawMessage}`;
  }
  return `Error de Mercado Pago (HTTP ${status}${code ? ` · ${code}` : ""}). Verifica la conexión y la máquina Point.`;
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
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? MP_DEFAULT_TIMEOUT_MS;
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(`${MP_API_BASE}${path}`, {
      method: options.method,
      headers: {
        Authorization: `Bearer ${options.accessToken}`,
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
  const status = typeof obj.status === "string" ? obj.status : "created";
  const statusDetail =
    typeof obj.status_detail === "string" ? obj.status_detail : null;
  const externalReference =
    typeof obj.external_reference === "string" ? obj.external_reference : null;

  let resolvedCardType: "debit" | "credit" | null = null;
  const tx =
    obj.transactions && typeof obj.transactions === "object"
      ? (obj.transactions as Record<string, unknown>)
      : null;
  const payments = tx && Array.isArray(tx.payments) ? tx.payments : [];
  if (payments.length > 0 && payments[0] && typeof payments[0] === "object") {
    const firstPayment = payments[0] as Record<string, unknown>;
    const pm =
      firstPayment.payment_method &&
      typeof firstPayment.payment_method === "object"
        ? (firstPayment.payment_method as Record<string, unknown>)
        : null;
    const pmType = typeof pm?.type === "string" ? pm.type.toLowerCase() : "";
    if (pmType.includes("debit")) resolvedCardType = "debit";
    else if (pmType.includes("credit")) resolvedCardType = "credit";
  }

  return {
    orderId,
    apiMode: "order",
    status,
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
  const status = mapPaymentIntentStateToOrderStatus(rawState);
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

  return {
    orderId,
    apiMode: "payment_intent",
    status,
    statusDetail: rawState,
    externalReference,
    resolvedCardType,
  };
}

function shouldFallbackFromOrdersError(err: MercadoPagoApiError): boolean {
  // No hacer fallback si el Access Token es inválido o si ya existe una orden en cola en la terminal
  if (err.statusCode === 401 || err.statusCode === 403 || err.statusCode === 409) {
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
 * - Soporta paymentType: 'card' (cobro con tarjeta) y 'cash' (efectivo con emisión de boleta SII en terminal).
 * 1° Intenta API oficial POST /v1/orders con total_amount y amount con 2 decimales ("500.00").
 * 2° Si devuelve 400 por formato decimal en CLP, reintenta POST /v1/orders con entero ("500").
 * 3° Si v1/orders falla por formato o incompatibilidad con la terminal/cuenta, hace fallback automático
 *    al endpoint clásico POST /point/integration-api/devices/{terminal_id}/payment-intents ({ amount: 500 }).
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

  const decimalAmountStr = `${intAmount}.00`;
  const integerAmountStr = String(intAmount);
  const cleanDescription = params.description.slice(0, 120);

  const buildOrderConfig = () => ({
    point: {
      terminal_id: params.terminalId,
    },
    ...(paymentType === "cash"
      ? {
          payment_method: {
            default_type: "cash",
          },
        }
      : {}),
  });

  const attemptErrors: string[] = [];
  let primaryError: MercadoPagoApiError | null = null;

  // Intento 1: POST /v1/orders con formato decimal "500.00" (estándar Orders API)
  try {
    const { data } = await mpFetchJson("/v1/orders", {
      method: "POST",
      accessToken: params.accessToken,
      timeoutMs: 6_500,
      extraHeaders: {
        "X-Idempotency-Key": crypto.randomUUID(),
      },
      body: {
        type: "point",
        external_reference: params.externalReference,
        expiration_time: "PT5M",
        total_amount: decimalAmountStr,
        description: cleanDescription,
        transactions: {
          payments: [
            {
              amount: decimalAmountStr,
            },
          ],
        },
        config: buildOrderConfig(),
      },
    });
    const snapshot = extractOrderSnapshot(data);
    if (snapshot.orderId) return snapshot;
  } catch (err) {
    if (err instanceof MercadoPagoApiError) {
      primaryError = err;
      attemptErrors.push(
        `v1/orders (${paymentType}, decimal): HTTP ${err.statusCode} [${err.mpCode ?? "error"}] ${err.rawDetail ?? err.message}`
      );
      if (!shouldFallbackFromOrdersError(err)) {
        throw err;
      }
    } else {
      throw err;
    }
  }

  // Intento 2: POST /v1/orders con formato entero CLP "500" (si rechazó decimales en MLC)
  if (
    primaryError &&
    (primaryError.statusCode === 400 || primaryError.statusCode === 422)
  ) {
    try {
      const { data } = await mpFetchJson("/v1/orders", {
        method: "POST",
        accessToken: params.accessToken,
        timeoutMs: 5_000,
        extraHeaders: {
          "X-Idempotency-Key": crypto.randomUUID(),
        },
        body: {
          type: "point",
          external_reference: `${params.externalReference}-i`,
          expiration_time: "PT5M",
          total_amount: integerAmountStr,
          description: cleanDescription,
          transactions: {
            payments: [
              {
                amount: integerAmountStr,
              },
            ],
          },
          config: buildOrderConfig(),
        },
      });
      const snapshot = extractOrderSnapshot(data);
      if (snapshot.orderId) return snapshot;
    } catch (err) {
      if (err instanceof MercadoPagoApiError) {
        attemptErrors.push(
          `v1/orders (${paymentType}, entero): HTTP ${err.statusCode} [${err.mpCode ?? "error"}] ${err.rawDetail ?? err.message}`
        );
        if (!shouldFallbackFromOrdersError(err)) {
          throw err;
        }
      }
    }
  }

  // Intento 3 (Fallback automático): Endpoint clásico Point Payment Intents
  // POST https://api.mercadopago.com/point/integration-api/devices/{terminal_id}/payment-intents
  try {
    const legacyPayment =
      paymentType === "cash"
        ? { type: "cash" }
        : {
            type: cardType === "credit" ? "credit_card" : "debit_card",
            ...(cardType === "credit" ? { installments: 1 } : {}),
          };

    const { data } = await mpFetchJson(
      `/point/integration-api/devices/${encodeURIComponent(params.terminalId)}/payment-intents`,
      {
        method: "POST",
        accessToken: params.accessToken,
        timeoutMs: 6_500,
        extraHeaders: {
          "X-Idempotency-Key": crypto.randomUUID(),
        },
        body: {
          amount: intAmount,
          description: cleanDescription,
          payment: legacyPayment,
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
        `payment-intents (${paymentType}): HTTP ${fallbackErr.statusCode} [${fallbackErr.mpCode ?? "error"}] ${fallbackErr.rawDetail ?? fallbackErr.message}`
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
