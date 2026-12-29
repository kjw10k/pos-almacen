import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  getMasterAdminPassword,
  isRequestHttps,
  MASTER_ADMIN_COOKIE,
  MASTER_ADMIN_MAX_AGE_SECONDS,
  signMasterAdminSession,
  verifyMasterAdminSession,
} from "@/lib/auth";

export const dynamic = "force-dynamic";

const adminLoginSchema = z.object({
  password: z.string().min(1, "Ingresa la contraseña maestra"),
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
  if (parsed.data.password !== expected) {
    return NextResponse.json(
      { error: "Contraseña de administrador incorrecta." },
      { status: 401 }
    );
  }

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

export async function DELETE() {
  const response = NextResponse.json(
    { authenticated: false },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
  response.cookies.set(MASTER_ADMIN_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  return response;
}
