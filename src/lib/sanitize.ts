/**
 * Utilidades de sanitización de texto plano y validación de seguridad en servidor
 * (Anti-XSS, control de caracteres nulos/control, RUT chileno Módulo 11,
 * validación estricta de logos base64 y blindaje de errores Postgres).
 */

export const MAX_LOGO_BINARY_BYTES = 250 * 1024; // 250 KB reales decodificados

/**
 * Sanitiza texto plano antes de persistirlo en Neon Postgres:
 * - Elimina bloques <script>/<style> y cualquier etiqueta HTML (<...>)
 * - Elimina delimitadores HTML sueltos (< y >)
 * - Elimina bytes nulos (\0) y caracteres de control C0/C1
 * - Normaliza espacios sobrantes y recorta a maxLength
 */
export function sanitizeText(input: string, maxLength = 200): string {
  if (typeof input !== "string") return "";

  const cleaned = input
    // Eliminar contenido de etiquetas peligrosas completas
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    // Eliminar cualquier etiqueta HTML/XML
    .replace(/<[^>]*>/g, " ")
    // Eliminar cualquier carácter < o > residual
    .replace(/[<>]/g, "")
    // Eliminar caracteres nulos y de control (C0 y C1)
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, " ")
    // Colapsar espacios múltiples y recortar extremos
    .replace(/\s+/g, " ")
    .trim();

  if (maxLength > 0 && cleaned.length > maxLength) {
    return cleaned.slice(0, maxLength).trim();
  }
  return cleaned;
}

/**
 * Variante opcional que retorna null si el texto sanitizado queda vacío.
 */
export function sanitizeOptionalText(
  input: string | null | undefined,
  maxLength = 200
): string | null {
  if (typeof input !== "string") return null;
  const cleaned = sanitizeText(input, maxLength);
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * Valida formato y dígito verificador (Módulo 11) de un RUT chileno.
 * Acepta con o sin puntos y guion (ej: "76.123.456-7", "76123456-7", "12345678K").
 */
export function isValidChileanRut(rawInput: string): boolean {
  const sanitized = sanitizeText(rawInput, 30).toUpperCase();
  if (!sanitized) return false;

  // Solo permitir dígitos, puntos, guion y K
  if (!/^[0-9.\-K]+$/.test(sanitized)) return false;

  const compact = sanitized.replace(/[.\-]/g, "");
  if (!/^\d{7,8}[0-9K]$/.test(compact)) return false;

  const body = compact.slice(0, -1);
  const dv = compact.slice(-1);

  let sum = 0;
  let multiplier = 2;
  for (let i = body.length - 1; i >= 0; i -= 1) {
    sum += Number.parseInt(body[i], 10) * multiplier;
    multiplier = multiplier === 7 ? 2 : multiplier + 1;
  }

  const remainder = 11 - (sum % 11);
  const expectedDv =
    remainder === 11 ? "0" : remainder === 10 ? "K" : String(remainder);

  return dv === expectedDv;
}

/**
 * Normaliza un RUT chileno válido al formato estándar "XX.XXX.XXX-D".
 */
export function formatChileanRut(rawInput: string): string {
  const compact = sanitizeText(rawInput, 30)
    .toUpperCase()
    .replace(/[.\-]/g, "");
  if (compact.length < 2) return compact;

  const body = compact.slice(0, -1);
  const dv = compact.slice(-1);
  const withDots = body.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${withDots}-${dv}`;
}

const SAFE_LOGO_DATA_URL_REGEX =
  /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/;

/**
 * Valida estrictamente que logo_url sea un data URL base64 de imagen PNG, JPEG o WEBP
 * con tamaño binario real menor a 250 KB. Bloquea SVG, HTML, javascript: y URLs externas.
 */
export function validateSafeLogoDataUrl(input: string): {
  ok: boolean;
  error?: string;
} {
  const trimmed = input.trim();
  if (!trimmed) return { ok: true };

  // Rechazar explícitamente caracteres de control o etiquetas
  if (/[\u0000-\u001F\u007F<>]/.test(trimmed)) {
    return {
      ok: false,
      error: "Formato de logo inválido.",
    };
  }

  const match = trimmed.match(SAFE_LOGO_DATA_URL_REGEX);
  if (!match) {
    return {
      ok: false,
      error:
        "El logo debe ser una imagen PNG, JPG o WEBP válida (no se permiten SVG ni enlaces externos).",
    };
  }

  const base64Body = match[2];
  if (base64Body.length % 4 !== 0) {
    return {
      ok: false,
      error: "La imagen del logo está corrupta (base64 inválido).",
    };
  }

  const padding = base64Body.endsWith("==")
    ? 2
    : base64Body.endsWith("=")
      ? 1
      : 0;
  const decodedBytes = Math.floor((base64Body.length * 3) / 4) - padding;

  if (decodedBytes <= 0 || decodedBytes >= MAX_LOGO_BINARY_BYTES) {
    return {
      ok: false,
      error:
        "El logo supera el límite permitido de 250 KB. Sube una imagen más liviana.",
    };
  }

  return { ok: true };
}

/**
 * Detecta si un error proviene del motor Postgres / Drizzle para impedir
 * que nombres de tablas, columnas, constraints o SQL se expongan al cliente.
 */
export function looksLikeDatabaseError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as {
    code?: unknown;
    severity?: unknown;
    routine?: unknown;
    table?: unknown;
    column?: unknown;
    constraint?: unknown;
    cause?: { code?: unknown; severity?: unknown };
    message?: unknown;
  };

  if (
    typeof e.severity === "string" ||
    typeof e.routine === "string" ||
    typeof e.table === "string" ||
    typeof e.column === "string" ||
    typeof e.constraint === "string"
  ) {
    return true;
  }

  const code =
    typeof e.code === "string"
      ? e.code
      : typeof e.cause?.code === "string"
        ? e.cause.code
        : "";
  if (/^[0-9A-Z]{5}$/.test(code)) {
    return true;
  }

  const msg = typeof e.message === "string" ? e.message.toLowerCase() : "";
  return (
    msg.includes("relation ") ||
    msg.includes("column ") ||
    msg.includes("constraint ") ||
    msg.includes("violates ") ||
    msg.includes("syntax error at or near") ||
    msg.includes("duplicate key value") ||
    msg.includes("failed query:") ||
    msg.includes("postgres") ||
    msg.includes("neondb")
  );
}

/**
 * Retorna un mensaje seguro para el cliente: si detecta rastros de DB/SQL,
 * sustituye siempre por fallbackMessage; registra el detalle solo en console.error.
 */
export function toSafeClientErrorMessage(
  err: unknown,
  fallbackMessage: string
): string {
  if (looksLikeDatabaseError(err)) {
    return fallbackMessage;
  }
  if (err instanceof Error) {
    const clean = sanitizeText(err.message, 220);
    if (clean.length > 0) return clean;
  }
  return fallbackMessage;
}
