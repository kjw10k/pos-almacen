export const STORE_SESSION_COOKIE = "pos_store_session";
export const MASTER_ADMIN_COOKIE = "pos_master_admin";

export const STORE_SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30; // 30 días
export const MASTER_ADMIN_MAX_AGE_SECONDS = 60 * 60 * 12; // 12 horas

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function getMasterAdminPassword(): string {
  return process.env.MASTER_ADMIN_PASSWORD?.trim() || "adminmaster2026";
}

function getSigningSecret(): string {
  return (
    process.env.SESSION_SECRET?.trim() ||
    `${getMasterAdminPassword()}::pos-almacen-saas-v1`
  );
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

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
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

export function isRequestHttps(headers: Headers, protocol?: string): boolean {
  const forwardedProto = headers.get("x-forwarded-proto");
  if (forwardedProto) {
    return forwardedProto.split(",")[0]?.trim() === "https";
  }
  return protocol === "https:";
}
