import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  constantTimeEqual,
  getMasterAdminPassword,
  isRequestHttps,
  MASTER_ADMIN_COOKIE,
  MASTER_ADMIN_MAX_AGE_SECONDS,
  signMasterAdminSession,
  verifyMasterAdminSession,
} from "@/lib/auth";
import {
  checkAuthRateLimit,
  clearAuthRateLimit,
  formatRetryMinutes,
  recordFailedAuthAttempt,
} from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const adminLoginSchema = z.object({
  password: z.string().min(1, "Ingresa la contraseña maestra").max(200),
});

export async function GET(request: NextRequest) {
  const token = request.cookies.get(MASTER_ADMIN_COOKIE)?.value;
  const authenticated = await verifyMasterAdminSession(token);
  return NextResponse.json(
    { authenticated },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(request: NextRequest) {
  const rateStatus = await checkAuthRateLimit("admin_login", request.headers);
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

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "JSON inválido." }, { status: 400 });
  }

  const parsed = adminLoginSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Ingresa la contraseña maestra." },
      { status: 400 }
    );
  }

  const expected = getMasterAdminPassword();
  if (!constantTimeEqual(parsed.data.password, expected)) {
    const afterFail = await recordFailedAuthAttempt(
      "admin_login",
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
            ? `Contraseña de administrador incorrecta. Te quedan ${afterFail.remainingAttempts} ${afterFail.remainingAttempts === 1 ? "intento" : "intentos"}.`
            : "Contraseña de administrador incorrecta.",
      },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  await clearAuthRateLimit("admin_login", request.headers);

  const signed = await signMasterAdminSession();
  const secure = isRequestHttps(request.headers, request.nextUrl.protocol);

  const response = NextResponse.json(
    { authenticated: true },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );

  response.cookies.set(MASTER_ADMIN_COOKIE, signed, {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    maxAge: MASTER_ADMIN_MAX_AGE_SECONDS,
  });

  return response;
}

export async function DELETE(request: NextRequest) {
  const secure = isRequestHttps(request.headers, request.nextUrl.protocol);
  const response = NextResponse.json(
    { authenticated: false },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
  response.cookies.set(MASTER_ADMIN_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    maxAge: 0,
  });
  return response;
}
