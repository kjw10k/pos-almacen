import crypto from "node:crypto";

const MP_API_BASE = "https://api.mercadopago.com";
const MP_REQUEST_TIMEOUT_MS = 15_000;
const TOKEN_ENC_PREFIX = "enc:v1:";

export type MercadoPagoOperatingMode = "PDV" | "STANDALONE";

export interface MercadoPagoTerminalItem {
  id: string;
  posId: string | null;
  storeId: string | null;
  externalPosId: string | null;
  operatingMode: string;
}

export interface MercadoPagoPointOrderSnapshot {
  orderId: string;
  status: string;
  statusDetail: string | null;
  externalReference: string | null;
  resolvedCardType: "debit" | "credit" | null;
}

export class MercadoPagoApiError extends Error {
  public readonly statusCode: number;
  public readonly mpCode: string | null;

  constructor(message: string, statusCode = 502, mpCode: string | null = null) {
    super(message);
    this.name = "MercadoPagoApiError";
    this.statusCode = statusCode;
    this.mpCode = mpCode;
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
export function decryptMpAccessToken(storedValue: string | null | undefined): string | null {
  if (!storedValue) return null;
  const trimmed = storedValue.trim();
  if (!trimmed) return null;

  if (!trimmed.startsWith(TOKEN_ENC_PREFIX)) {
    return trimmed;
  }

  const rest = trimmed.slice(TOKEN_ENC_PREFIX.length);
  const parts = rest.split(":");
  if (parts.length !== 3) {
    throw new Error("Formato de token guardado inválido. Vuelve a ingresar tu Access Token.");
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

function parseMpErrorPayload(body: unknown): { code: string | null; message: string | null } {
  if (!body || typeof body !== "object") {
    return { code: null, message: null };
  }
  const obj = body as Record<string, unknown>;
  if (Array.isArray(obj.errors) && obj.errors.length > 0) {
    const first = obj.errors[0] as Record<string, unknown>;
    const code = typeof first.code === "string" ? first.code : null;
    const msg = typeof first.message === "string" ? first.message : null;
    return { code, message: msg };
  }
  const code =
    typeof obj.error === "string"
      ? obj.error
      : typeof obj.code === "string"
        ? obj.code
        : null;
  const message = typeof obj.message === "string" ? obj.message : null;
  return { code, message };
}

function mapMercadoPagoErrorToSpanish(
  status: number,
  code: string | null,
  rawMessage: string | null
): string {
  const combined = `${code ?? ""} ${rawMessage ?? ""}`.toLowerCase();

  if (status === 401 || status === 403 || combined.includes("unauthorized") || combined.includes("invalid_token")) {
    return "Access Token de Mercado Pago inválido o sin permisos para Point. Verifica que sea un token de Producción válido.";
  }
  if (combined.includes("already_queued_order_on_terminal") || combined.includes("already has an order")) {
    return "La máquina Point ya tiene un cobro pendiente en pantalla. Cancélalo en la terminal e intenta nuevamente.";
  }
  if (combined.includes("operating_mode") || combined.includes("not in pdv") || combined.includes("standalone")) {
    return "La máquina Point no está en modo PDV. Actívala en Configuración > Terminal Mercado Pago Point.";
  }
  if (combined.includes("terminal") && (status === 404 || combined.includes("not_found") || combined.includes("invalid"))) {
    return "No se encontró el terminal Point configurado en tu cuenta de Mercado Pago. Vuelve a buscar tus máquinas en Configuración.";
  }
  if (status === 429) {
    return "Mercado Pago limitó temporalmente las peticiones. Espera unos segundos e intenta nuevamente.";
  }
  if (rawMessage && rawMessage.length <= 180) {
    return `Mercado Pago respondió: ${rawMessage}`;
  }
  return `No fue posible comunicarse con Mercado Pago (HTTP ${status}). Verifica la conexión y tus credenciales.`;
}

async function mpFetchJson(
  path: string,
  options: {
    method: "GET" | "POST" | "PATCH";
    accessToken: string;
    body?: Record<string, unknown>;
    extraHeaders?: Record<string, string>;
  }
): Promise<{ status: number; data: unknown }> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), MP_REQUEST_TIMEOUT_MS);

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
        data = { message: text.slice(0, 200) };
      }
    }

    if (!res.ok) {
      const parsedErr = parseMpErrorPayload(data);
      throw new MercadoPagoApiError(
        mapMercadoPagoErrorToSpanish(res.status, parsedErr.code, parsedErr.message),
        res.status,
        parsedErr.code
      );
    }

    return { status: res.status, data };
  } catch (err) {
    if (err instanceof MercadoPagoApiError) throw err;
    const isAbort =
      err instanceof Error &&
      (err.name === "AbortError" || err.message.toLowerCase().includes("aborted"));
    if (isAbort) {
      throw new MercadoPagoApiError(
        "Tiempo de espera agotado al contactar a Mercado Pago. Verifica tu conexión a internet.",
        504,
        "timeout"
      );
    }
    throw new MercadoPagoApiError(
      "Error de conexión con Mercado Pago. Verifica que tengas internet activo.",
      502,
      "network_error"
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
    status,
    statusDetail,
    externalReference,
    resolvedCardType,
  };
}

/**
 * Crea una orden de cobro presencial en una máquina Point en modo PDV.
 * POST https://api.mercadopago.com/v1/orders
 */
export async function createMercadoPagoPointOrder(params: {
  accessToken: string;
  terminalId: string;
  amountCLP: number;
  externalReference: string;
  description: string;
  cardType: "debit" | "credit";
}): Promise<MercadoPagoPointOrderSnapshot> {
  const intAmount = Math.round(params.amountCLP);
  if (!Number.isInteger(intAmount) || intAmount <= 0) {
    throw new MercadoPagoApiError("El monto a cobrar debe ser mayor a $0 CLP.", 400);
  }

  const { data } = await mpFetchJson("/v1/orders", {
    method: "POST",
    accessToken: params.accessToken,
    extraHeaders: {
      "X-Idempotency-Key": crypto.randomUUID(),
    },
    body: {
      type: "point",
      external_reference: params.externalReference,
      expiration_time: "PT5M",
      description: params.description.slice(0, 120),
      transactions: {
        payments: [
          {
            amount: String(intAmount),
          },
        ],
      },
      config: {
        point: {
          terminal_id: params.terminalId,
          print_on_terminal: "no_ticket",
        },
        payment_method: {
          default_type:
            params.cardType === "credit" ? "credit_card" : "debit_card",
        },
      },
    },
  });

  const snapshot = extractOrderSnapshot(data);
  if (!snapshot.orderId) {
    throw new MercadoPagoApiError(
      "Mercado Pago no devolvió un identificador de orden válido.",
      502
    );
  }

  return snapshot;
}

/**
 * Consulta el estado en vivo de una orden Point.
 * GET https://api.mercadopago.com/v1/orders/{order_id}
 */
export async function getMercadoPagoPointOrder(
  accessToken: string,
  orderId: string
): Promise<MercadoPagoPointOrderSnapshot> {
  const { data } = await mpFetchJson(
    `/v1/orders/${encodeURIComponent(orderId)}`,
    {
      method: "GET",
      accessToken,
    }
  );
  return extractOrderSnapshot(data);
}

/**
 * Cancela una orden activa en cola o ya enviada en pantalla del terminal Point.
 * POST https://api.mercadopago.com/v1/orders/{order_id}/cancel
 */
export async function cancelMercadoPagoPointOrder(
  accessToken: string,
  orderId: string
): Promise<{ status: string }> {
  const { data } = await mpFetchJson(
    `/v1/orders/${encodeURIComponent(orderId)}/cancel`,
    {
      method: "POST",
      accessToken,
      extraHeaders: {
        "X-Idempotency-Key": crypto.randomUUID(),
        "x-allow-cancelable-status": "at_terminal",
      },
    }
  );

  const snapshot = extractOrderSnapshot(data);
  return { status: snapshot.status || "canceled" };
}
