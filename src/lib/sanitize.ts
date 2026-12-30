/**
 * Utilidades de sanitización de texto plano y validación de seguridad en servidor
 * (Anti-XSS, control de caracteres nulos/control, RUT chileno Módulo 11,
 * validación estricta de logos base64 y blindaje de errores Postgres).
 */

export const MAX_LOGO_BINARY_BYTES = 150 * 1024; // 150 KB reales decodificados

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
 * Limpia un string de RUT dejando únicamente dígitos (0-9) y la letra K solo
 * como último carácter, con máximo 9 caracteres limpios (8 cuerpo + 1 DV).
 */
export function cleanChileanRutInput(rawInput: string): string {
  if (typeof rawInput !== "string") return "";
  const rawAlnum = rawInput.toUpperCase().replace(/[^0-9K]/g, "");
  if (!rawAlnum) return "";

  const endsWithK = rawAlnum.endsWith("K");
  const digitsOnly = rawAlnum.replace(/K/g, "");
  if (digitsOnly.length === 0) return "";

  return endsWithK
    ? `${digitsOnly.slice(0, 8)}K`
    : digitsOnly.slice(0, 9);
}

/**
 * Formatea automáticamente en tiempo real mientras el usuario escribe o pega un RUT:
 * - Solo acepta dígitos (0-9) y K como último carácter (máximo 9 caracteres limpios)
 * - Agrega puntos de miles y guion antes del último dígito según el largo
 *   (ej. 76543210k -> 76.543.210-K, 12345678 -> 1.234.567-8)
 */
export function formatChileanRutLive(rawInput: string): string {
  const clean = cleanChileanRutInput(rawInput);
  if (clean.length <= 1) return clean;

  const body = clean.slice(0, -1);
  const dv = clean.slice(-1);
  const withDots = body.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${withDots}-${dv}`;
}

export interface ChileanRutValidationResult {
  valid: boolean;
  formatted: string | null;
  error?: string;
}

/**
 * Valida estrictamente un RUT chileno:
 * - Normaliza puntos/guiones/espacios
 * - Exige cuerpo numérico entre 1.000.000 y 99.999.999
 * - Rechaza explícitamente RUTs con dígitos repetidos (1.111.111-1, 11.111.111-1, 2.222.222-2, etc.)
 * - Verifica dígito verificador Módulo 11
 */
export function validateChileanRut(rawInput: string): ChileanRutValidationResult {
  const sanitized = sanitizeText(rawInput, 30).toUpperCase();
  if (!sanitized) {
    return { valid: false, formatted: null, error: "RUT inválido" };
  }

  if (!/^[0-9.\-K]+$/.test(sanitized)) {
    return {
      valid: false,
      formatted: null,
      error: "RUT inválido",
    };
  }

  const compact = sanitized.replace(/[.\-]/g, "");
  if (!/^\d{7,8}[0-9K]$/.test(compact)) {
    return {
      valid: false,
      formatted: null,
      error: "RUT inválido",
    };
  }

  const body = compact.slice(0, -1);
  const dv = compact.slice(-1);
  const bodyNumber = Number.parseInt(body, 10);

  if (
    !Number.isFinite(bodyNumber) ||
    bodyNumber < 1_000_000 ||
    bodyNumber > 99_999_999
  ) {
    return {
      valid: false,
      formatted: null,
      error: "RUT inválido",
    };
  }

  // Rechazar RUTs irreales o de prueba con todos los dígitos iguales (ej. 1.111.111-1, 11.111.111-1, 2.222.222-2)
  if (new Set(body.split("")).size === 1 || new Set(compact.split("")).size === 1) {
    return {
      valid: false,
      formatted: null,
      error: "RUT inválido",
    };
  }

  let sum = 0;
  let multiplier = 2;
  for (let i = body.length - 1; i >= 0; i -= 1) {
    sum += Number.parseInt(body[i], 10) * multiplier;
    multiplier = multiplier === 7 ? 2 : multiplier + 1;
  }

  const remainder = 11 - (sum % 11);
  const expectedDv =
    remainder === 11 ? "0" : remainder === 10 ? "K" : String(remainder);

  if (dv !== expectedDv) {
    return {
      valid: false,
      formatted: null,
      error: "RUT inválido",
    };
  }

  return {
    valid: true,
    formatted: formatChileanRutLive(compact),
  };
}

/**
 * Valida formato, rango, no-repetición y dígito verificador (Módulo 11) de un RUT chileno.
 */
export function isValidChileanRut(rawInput: string): boolean {
  return validateChileanRut(rawInput).valid;
}

/**
 * Normaliza un RUT chileno válido al formato estándar "XX.XXX.XXX-D".
 */
export function formatChileanRut(rawInput: string): string {
  return formatChileanRutLive(rawInput);
}

const SAFE_LOGO_DATA_URL_REGEX =
  /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/;

const BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/**
 * Decodifica hasta `maxBytes` iniciales de una cadena base64 estándar sin depender
 * de `Buffer` ni `atob` (compatible con Server Actions, Edge y navegador).
 */
function decodeBase64PrefixBytes(
  base64Body: string,
  maxBytes = 16
): Uint8Array | null {
  if (!base64Body || base64Body.length % 4 !== 0) return null;

  const out: number[] = [];
  for (let i = 0; i < base64Body.length && out.length < maxBytes; i += 4) {
    const c1 = base64Body[i];
    const c2 = base64Body[i + 1];
    const c3 = base64Body[i + 2];
    const c4 = base64Body[i + 3];

    const v1 = BASE64_ALPHABET.indexOf(c1);
    const v2 = BASE64_ALPHABET.indexOf(c2);
    const v3 = c3 === "=" ? 0 : BASE64_ALPHABET.indexOf(c3);
    const v4 = c4 === "=" ? 0 : BASE64_ALPHABET.indexOf(c4);

    if (v1 < 0 || v2 < 0 || v3 < 0 || v4 < 0) return null;

    const triple = (v1 << 18) | (v2 << 12) | (v3 << 6) | v4;
    out.push((triple >> 16) & 0xff);
    if (c3 !== "=" && out.length < maxBytes) {
      out.push((triple >> 8) & 0xff);
    }
    if (c4 !== "=" && out.length < maxBytes) {
      out.push(triple & 0xff);
    }
  }

  return new Uint8Array(out);
}

/**
 * Inspecciona la firma binaria real (magic bytes) de un archivo de imagen.
 * Rechaza archivos falsos renombrados a .png/.jpg/.webp (ej. texto, HTML, SVG, PDF, EXE).
 */
export function detectImageMimeFromMagicBytes(
  bytes: Uint8Array
): "image/png" | "image/jpeg" | "image/webp" | null {
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }

  // JPEG: FF D8 FF
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return "image/jpeg";
  }

  // WEBP: "RIFF" (0..3) + "WEBP" (8..11)
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }

  return null;
}

/**
 * Valida estrictamente que logo_url sea un data URL base64 de imagen PNG, JPEG o WEBP
 * con firma binaria real (magic bytes) coincidente y tamaño binario estrictamente
 * menor a 150 KB. Bloquea SVG, HTML, javascript:, URLs externas y archivos falsos.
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
      error: "Formato de logo inválido",
    };
  }

  const match = trimmed.match(SAFE_LOGO_DATA_URL_REGEX);
  if (!match) {
    return {
      ok: false,
      error: "Formato de logo inválido (usa PNG, JPG o WEBP)",
    };
  }

  const declaredSubtype = match[1] as "png" | "jpeg" | "webp";
  const base64Body = match[2];
  if (base64Body.length < 16 || base64Body.length % 4 !== 0) {
    return {
      ok: false,
      error: "Imagen de logo inválida",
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
      error: "El logo debe pesar menos de 150 KB",
    };
  }

  const headerBytes = decodeBase64PrefixBytes(base64Body, 16);
  if (!headerBytes) {
    return {
      ok: false,
      error: "Imagen de logo inválida",
    };
  }

  const detectedMime = detectImageMimeFromMagicBytes(headerBytes);
  const expectedMime = `image/${declaredSubtype}` as const;
  if (!detectedMime || detectedMime !== expectedMime) {
    return {
      ok: false,
      error: "El archivo del logo no corresponde a una imagen PNG, JPG o WEBP válida",
    };
  }

  const minBytesByType =
    declaredSubtype === "png" ? 24 : declaredSubtype === "webp" ? 16 : 12;
  if (decodedBytes < minBytesByType) {
    return {
      ok: false,
      error: "Imagen de logo incompleta o dañada",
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
