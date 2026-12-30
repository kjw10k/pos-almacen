export const STORE_SESSION_COOKIE = "pos_store_session";
export const MASTER_ADMIN_COOKIE = "pos_master_admin";

export const STORE_SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30; // 30 días
export const MASTER_ADMIN_MAX_AGE_SECONDS = 60 * 60 * 12; // 12 horas

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function getMasterAdminPassword(): string {
  return process.env.MASTER_ADMIN_PASSWORD?.trim() || "adminmaster2026";
}

/**
 * Secreto criptográfico para firmar cookies HMAC-SHA256.
 * Usa SESSION_SECRET si está definido; de lo contrario deriva de DATABASE_URL
 * (disponible en producción/Vercel y único por proyecto Neon).
 */
function getSigningSecret(): string {
  const explicit = process.env.SESSION_SECRET?.trim();
  if (explicit) return explicit;

  const dbUrl = process.env.DATABASE_URL?.trim();
  if (dbUrl) return `pos-almacen-hmac-v2::${dbUrl}`;

  return `pos-almacen-hmac-fallback::${getMasterAdminPassword()}`;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

export function constantTimeEqual(a: string, b: string): boolean {
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i++) {
    const ca = i < a.length ? a.charCodeAt(i) : 0;
    const cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

async function computeHmacSignature(payload: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(getSigningSecret()),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBuffer = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(payload)
  );
  return bytesToBase64Url(new Uint8Array(sigBuffer));
}

export async function signStoreSession(storeId: string): Promise<string> {
  const payload = `store:${storeId}`;
  const sig = await computeHmacSignature(payload);
  return `${storeId}.${sig}`;
}

export async function verifyStoreSession(
  cookieValue: string | undefined | null
): Promise<string | null> {
  if (!cookieValue) return null;
  const dotIdx = cookieValue.indexOf(".");
  if (dotIdx <= 0) return null;

  const storeId = cookieValue.slice(0, dotIdx);
  const providedSig = cookieValue.slice(dotIdx + 1);
  if (!UUID_REGEX.test(storeId) || !providedSig) return null;

  const expectedSig = await computeHmacSignature(`store:${storeId}`);
  return constantTimeEqual(providedSig, expectedSig) ? storeId : null;
}

export async function signMasterAdminSession(): Promise<string> {
  const issuedAt = String(Date.now());
  const payload = `master:${issuedAt}`;
  const sig = await computeHmacSignature(payload);
  return `${issuedAt}.${sig}`;
}

export async function verifyMasterAdminSession(
  cookieValue: string | undefined | null
): Promise<boolean> {
  if (!cookieValue) return false;
  const dotIdx = cookieValue.indexOf(".");
  if (dotIdx <= 0) return false;

  const issuedAt = cookieValue.slice(0, dotIdx);
  const providedSig = cookieValue.slice(dotIdx + 1);
  const ts = Number.parseInt(issuedAt, 10);
  if (!Number.isFinite(ts) || !providedSig) return false;

  if (Date.now() - ts > MASTER_ADMIN_MAX_AGE_SECONDS * 1000) {
    return false;
  }

  const expectedSig = await computeHmacSignature(`master:${issuedAt}`);
  return constantTimeEqual(providedSig, expectedSig);
}

/**
 * Determina si la cookie debe marcarse con `secure: true`.
 * En Vercel / HTTPS siempre devuelve `true`; en desarrollo local HTTP (localhost)
 * permite pruebas sin romper el login.
 */
export function isRequestHttps(headers: Headers, protocol?: string): boolean {
  if (process.env.VERCEL === "1") return true;
  const forwardedProto = headers.get("x-forwarded-proto");
  if (forwardedProto) {
    return forwardedProto.split(",")[0]?.trim() === "https";
  }
  return protocol === "https:";
}
