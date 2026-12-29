import { sql } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { stores } from "@/db/schema";
import {
  isRequestHttps,
  signStoreSession,
  STORE_SESSION_COOKIE,
  STORE_SESSION_MAX_AGE_SECONDS,
} from "@/lib/auth";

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
    const normalizedCode = parsed.data.accessCode.trim();
    const [store] = await db
      .select()
      .from(stores)
      .where(sql`lower(trim(${stores.accessCode})) = lower(${normalizedCode})`)
      .limit(1);

    if (!store) {
      return NextResponse.json(
        { error: "Clave de acceso incorrecta. Revisa y vuelve a intentar." },
        { status: 401 }
      );
    }

    if (!store.isActive) {
      return NextResponse.json(
        {
          error:
            "El acceso de este local se encuentra desactivado. Contacta al administrador.",
        },
        { status: 403 }
      );
    }

    const signedCookie = await signStoreSession(store.id);
    const secureCookie = isRequestHttps(
      request.headers,
      request.nextUrl.protocol
    );

    const response = NextResponse.json(
      {
        store: {
          id: store.id,
          name: store.name,
          accessCode: store.accessCode,
          rut: store.rut,
          address: store.address,
          logoUrl: store.logoUrl,
          primaryColor: store.primaryColor || "#10b981",
          ticketFooter: store.ticketFooter,
          ticketWidthMm: store.ticketWidthMm === 58 ? 58 : 80,
          taxRate: store.taxRate,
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
      { error: "No fue posible verificar la clave en Neon Postgres." },
      { status: 500 }
    );
  }
}
