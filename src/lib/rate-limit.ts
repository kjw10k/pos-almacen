import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { authRateLimits } from "@/db/schema";

export const MAX_FAILED_LOGIN_ATTEMPTS = 5;
export const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000; // 10 minutos

export type AuthRateLimitScope = "store_login" | "admin_login";

export interface RateLimitStatus {
  blocked: boolean;
  retryAfterSeconds: number;
  remainingAttempts: number;
}

/**
 * Extrae una huella anonimizada (SHA-256) de la IP del cliente + scope
 * para aplicar rate limiting distribuido en Neon sin almacenar IPs en texto plano.
 */
export function buildRateLimitKey(
  scope: AuthRateLimitScope,
  headers: Headers
): string {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const realIp =
    headers.get("x-real-ip")?.trim() ||
    headers.get("cf-connecting-ip")?.trim() ||
    forwarded ||
    "unknown-client";
  const ua = (headers.get("user-agent") ?? "").slice(0, 80);
  const digest = crypto
    .createHash("sha256")
    .update(`${scope}::${realIp}::${ua}`)
    .digest("hex")
    .slice(0, 32);
  return `${scope}:${digest}`;
}

export async function checkAuthRateLimit(
  scope: AuthRateLimitScope,
  headers: Headers
): Promise<RateLimitStatus> {
  const key = buildRateLimitKey(scope, headers);
  const now = Date.now();

  try {
    const [row] = await db
      .select()
      .from(authRateLimits)
      .where(eq(authRateLimits.scopeKey, key))
      .limit(1);

    if (!row) {
      return {
        blocked: false,
        retryAfterSeconds: 0,
        remainingAttempts: MAX_FAILED_LOGIN_ATTEMPTS,
      };
    }

    const windowEnd = row.windowStartedAt.getTime() + RATE_LIMIT_WINDOW_MS;
    if (now >= windowEnd) {
      // Ventana expirada: permitir nuevamente
      return {
        blocked: false,
        retryAfterSeconds: 0,
        remainingAttempts: MAX_FAILED_LOGIN_ATTEMPTS,
      };
    }

    if (row.failedCount >= MAX_FAILED_LOGIN_ATTEMPTS) {
      return {
        blocked: true,
        retryAfterSeconds: Math.max(1, Math.ceil((windowEnd - now) / 1000)),
        remainingAttempts: 0,
      };
    }

    return {
      blocked: false,
      retryAfterSeconds: 0,
      remainingAttempts: Math.max(
        0,
        MAX_FAILED_LOGIN_ATTEMPTS - row.failedCount
      ),
    };
  } catch (err) {
    console.error("[checkAuthRateLimit] Error:", err);
    return {
      blocked: false,
      retryAfterSeconds: 0,
      remainingAttempts: MAX_FAILED_LOGIN_ATTEMPTS,
    };
  }
}

export async function recordFailedAuthAttempt(
  scope: AuthRateLimitScope,
  headers: Headers
): Promise<RateLimitStatus> {
  const key = buildRateLimitKey(scope, headers);
  const now = new Date();
  const nowMs = now.getTime();

  try {
    const [row] = await db
      .select()
      .from(authRateLimits)
      .where(eq(authRateLimits.scopeKey, key))
      .limit(1);

    if (!row || nowMs >= row.windowStartedAt.getTime() + RATE_LIMIT_WINDOW_MS) {
      await db
        .insert(authRateLimits)
        .values({
          scopeKey: key,
          failedCount: 1,
          windowStartedAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: authRateLimits.scopeKey,
          set: {
            failedCount: 1,
            windowStartedAt: now,
            updatedAt: now,
          },
        });

      return {
        blocked: false,
        retryAfterSeconds: 0,
        remainingAttempts: MAX_FAILED_LOGIN_ATTEMPTS - 1,
      };
    }

    const nextCount = row.failedCount + 1;
    await db
      .update(authRateLimits)
      .set({
        failedCount: nextCount,
        updatedAt: now,
      })
      .where(eq(authRateLimits.scopeKey, key));

    const windowEnd = row.windowStartedAt.getTime() + RATE_LIMIT_WINDOW_MS;
    if (nextCount >= MAX_FAILED_LOGIN_ATTEMPTS) {
      return {
        blocked: true,
        retryAfterSeconds: Math.max(1, Math.ceil((windowEnd - nowMs) / 1000)),
        remainingAttempts: 0,
      };
    }

    return {
      blocked: false,
      retryAfterSeconds: 0,
      remainingAttempts: MAX_FAILED_LOGIN_ATTEMPTS - nextCount,
    };
  } catch (err) {
    console.error("[recordFailedAuthAttempt] Error:", err);
    return {
      blocked: false,
      retryAfterSeconds: 0,
      remainingAttempts: MAX_FAILED_LOGIN_ATTEMPTS,
    };
  }
}

export async function clearAuthRateLimit(
  scope: AuthRateLimitScope,
  headers: Headers
): Promise<void> {
  const key = buildRateLimitKey(scope, headers);
  try {
    await db.delete(authRateLimits).where(eq(authRateLimits.scopeKey, key));
  } catch (err) {
    console.error("[clearAuthRateLimit] Error:", err);
  }
}

export function formatRetryMinutes(seconds: number): string {
  const mins = Math.max(1, Math.ceil(seconds / 60));
  return mins === 1 ? "1 minuto" : `${mins} minutos`;
}
