import crypto from "node:crypto";

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const SALT_BYTES = 16;

/**
 * Normaliza la clave de acceso para verificación consistente (sin espacios extremos, insensible a mayúsculas).
 */
export function normalizeAccessCode(raw: string): string {
  return raw.trim().toLowerCase();
}

/**
 * Genera la pista visual segura mostrando SOLO los últimos 2 caracteres (ej. "••••26").
 */
export function buildAccessCodeHint(raw: string): string {
  const clean = normalizeAccessCode(raw);
  const lastTwo = clean.slice(-2);
  return `••••${lastTwo}`;
}

/**
 * Encripta/hashea una clave de acceso usando crypto.scryptSync nativo de Node.js
 * con salt aleatorio de 16 bytes por tienda.
 * Formato persistido: scrypt$<N>$<r>$<p>$<saltHex>$<derivedHex>
 */
export function hashAccessCode(raw: string): { hash: string; hint: string } {
  const normalized = normalizeAccessCode(raw);
  if (normalized.length < 3) {
    throw new Error("La clave de acceso debe tener al menos 3 caracteres.");
  }

  const saltHex = crypto.randomBytes(SALT_BYTES).toString("hex");
  const derivedHex = crypto
    .scryptSync(normalized, saltHex, SCRYPT_KEYLEN, {
      N: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
    })
    .toString("hex");

  return {
    hash: `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${saltHex}$${derivedHex}`,
    hint: buildAccessCodeHint(normalized),
  };
}

/**
 * Verifica una clave en texto plano contra un hash scrypt almacenado en Neon
 * usando comparación en tiempo constante (crypto.timingSafeEqual).
 */
export function verifyAccessCode(raw: string, storedHash: string): boolean {
  if (!raw || !storedHash) return false;
  const parts = storedHash.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") {
    return false;
  }

  const n = Number.parseInt(parts[1], 10);
  const r = Number.parseInt(parts[2], 10);
  const p = Number.parseInt(parts[3], 10);
  const saltHex = parts[4];
  const expectedHex = parts[5];

  if (
    !Number.isFinite(n) ||
    !Number.isFinite(r) ||
    !Number.isFinite(p) ||
    !saltHex ||
    !expectedHex
  ) {
    return false;
  }

  try {
    const expectedBuf = Buffer.from(expectedHex, "hex");
    if (expectedBuf.length === 0) return false;

    const normalized = normalizeAccessCode(raw);
    const actualBuf = crypto.scryptSync(normalized, saltHex, expectedBuf.length, {
      N: n,
      r,
      p,
    });

    if (actualBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(actualBuf, expectedBuf);
  } catch {
    return false;
  }
}

/**
 * Ejecuta una derivación scrypt ficticia para mantener tiempos de respuesta uniformes
 * cuando ninguna tienda coincide con la pista de los últimos 2 caracteres.
 */
export function runDummyAccessCodeScrypt(): void {
  try {
    crypto.scryptSync("dummy-access-check", "00112233445566778899aabbccddeeff", SCRYPT_KEYLEN, {
      N: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
    });
  } catch {
    // ignorar
  }
}
