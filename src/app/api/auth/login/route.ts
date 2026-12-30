import { eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { stores } from "@/db/schema";
import {
  buildAccessCodeHint,
  runDummyAccessCodeScrypt,
  verifyAccessCode,
} from "@/lib/access-code";
import {
  isRequestHttps,
  signStoreSession,
  STORE_SESSION_COOKIE,
  STORE_SESSION_MAX_AGE_SECONDS,
} from "@/lib/auth";
import {
  checkAuthRateLimit,
  clearAuthRateLimit,
  formatRetryMinutes,
  recordFailedAuthAttempt,
} from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const loginSchema = z.object({
  accessCode: z
    .string()
    .trim()
    .min(1, "Ingresa la clave de acceso de tu almacén")
    .max(80),
});

export async function POST(request: NextRequest) {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Solicitud inválida." },
      { status: 400 }
    );
  }

  const parsed = loginSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Clave de acceso requerida." },
      { status: 400 }
    );
  }

  try {
    // 1. Protección Anti-Fuerza Bruta (máx. 5 intentos fallidos / 10 min)
    const rateStatus = await checkAuthRateLimit("store_login", request.headers);
    if (rateStatus.blocked) {
      return NextResponse.json(
        {
          error: `Demasiados intentos fallidos. Espera ${formatRetryMinutes(rateStatus.retryAfterSeconds)} antes de volver a intentar.`,
        },
        {
          status: 429,
          headers: {
            "Cache-Control": "no-store",
            "Retry-After": String(rateStatus.retryAfterSeconds),
          },
        }
      );
    }

    const rawCode = parsed.data.accessCode;
    const expectedHint = buildAccessCodeHint(rawCode);

    // Pre-filtrar por pista indexada (últimos 2 caracteres) y verificar con scrypt + timingSafeEqual
    const candidates = await db
      .select()
      .from(stores)
      .where(eq(stores.accessCodeHint, expectedHint));

    let matchedStore: (typeof candidates)[number] | null = null;
    for (const candidate of candidates) {
      if (verifyAccessCode(rawCode, candidate.accessCodeHash)) {
        matchedStore = candidate;
        break;
      }
    }

    if (!matchedStore) {
      if (candidates.length === 0) {
        runDummyAccessCodeScrypt();
      }
      const afterFail = await recordFailedAuthAttempt(
        "store_login",
        request.headers
      );
      if (afterFail.blocked) {
        return NextResponse.json(
          {
            error: `Demasiados intentos fallidos. Acceso bloqueado temporalmente por ${formatRetryMinutes(afterFail.retryAfterSeconds)}.`,
          },
          {
            status: 429,
            headers: {
              "Cache-Control": "no-store",
              "Retry-After": String(afterFail.retryAfterSeconds),
            },
          }
        );
      }
      return NextResponse.json(
        {
          error:
            afterFail.remainingAttempts <= 2
              ? `Clave de acceso incorrecta. Te quedan ${afterFail.remainingAttempts} ${afterFail.remainingAttempts === 1 ? "intento" : "intentos"}.`
              : "Clave de acceso incorrecta. Revisa y vuelve a intentar.",
        },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );
    }

    if (!matchedStore.isActive) {
      return NextResponse.json(
        {
          error:
            "El acceso de este local se encuentra desactivado. Contacta al administrador.",
        },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    await clearAuthRateLimit("store_login", request.headers);

    const signedCookie = await signStoreSession(matchedStore.id);
    const secureCookie = isRequestHttps(
      request.headers,
      request.nextUrl.protocol
    );

    const response = NextResponse.json(
      {
        store: {
          id: matchedStore.id,
          name: matchedStore.name,
          accessCodeHint: matchedStore.accessCodeHint,
          rut: matchedStore.rut,
          address: matchedStore.address,
          logoUrl: matchedStore.logoUrl,
          primaryColor: matchedStore.primaryColor || "#10b981",
          ticketFooter: matchedStore.ticketFooter,
          ticketWidthMm: matchedStore.ticketWidthMm === 58 ? 58 : 80,
          taxRate: matchedStore.taxRate,
          mpHasAccessToken: Boolean(
            matchedStore.mpAccessToken &&
              matchedStore.mpAccessToken.trim().length > 0
          ),
          mpTerminalId: matchedStore.mpTerminalId ?? null,
          mpOperatingMode:
            matchedStore.mpOperatingMode === "PDV" ||
            matchedStore.mpOperatingMode === "STANDALONE"
              ? matchedStore.mpOperatingMode
              : null,
        },
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );

    response.cookies.set(STORE_SESSION_COOKIE, signedCookie, {
      httpOnly: true,
      sameSite: "lax",
      secure: secureCookie,
      path: "/",
      maxAge: STORE_SESSION_MAX_AGE_SECONDS,
    });

    return response;
  } catch (err) {
    console.error("[POST /api/auth/login] Error:", err);
    return NextResponse.json(
      { error: "No fue posible verificar la clave de acceso." },
      { status: 500 }
    );
  }
}
