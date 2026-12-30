import { NextRequest, NextResponse } from "next/server";
import { STORE_SESSION_COOKIE, verifyStoreSession } from "@/lib/auth";

const PROTECTED_PREFIXES = [
  "/caja",
  "/inventario",
  "/ventas",
  "/estadisticas",
  "/fiados",
  "/configuracion",
];

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  const isProtectedPage = PROTECTED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );

  if (!isProtectedPage) {
    return NextResponse.next();
  }

  const token = request.cookies.get(STORE_SESSION_COOKIE)?.value;
  const storeId = await verifyStoreSession(token);

  if (!storeId) {
    const loginUrl = new URL("/login", request.url);
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/caja/:path*",
    "/inventario/:path*",
    "/ventas/:path*",
    "/estadisticas/:path*",
    "/fiados/:path*",
    "/configuracion/:path*",
  ],
};
