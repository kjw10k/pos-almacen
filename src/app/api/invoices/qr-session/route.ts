import os from "node:os";
import { lt } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import QRCode from "qrcode";
import { db } from "@/db";
import { invoiceUploadSessions } from "@/db/schema";
import {
  FeatureDisabledError,
  featureDisabledResponse,
  requireFeature,
  requireTenant,
  StoreAuthError,
} from "@/lib/tenant";

export const dynamic = "force-dynamic";

const SESSION_TTL_MINUTES = 15;

/**
 * Detecta una IPv4 de red local (Wi-Fi/Ethernet) cuando el usuario abre el POS
 * desde localhost en el PC, para que el celular en la misma red pueda abrir el QR.
 */
function detectLanIpv4(): string | null {
  const interfaces = os.networkInterfaces();
  const candidates: string[] = [];

  for (const [name, entries] of Object.entries(interfaces)) {
    if (!entries) continue;
    const lowerName = name.toLowerCase();
    // Evitar adaptadores virtuales si hay una red real
    const isVirtual =
      lowerName.includes("vethernet") ||
      lowerName.includes("docker") ||
      lowerName.includes("wsl") ||
      lowerName.includes("virtual") ||
      lowerName.includes("tailscale");

    for (const entry of entries) {
      if (entry.family === "IPv4" && !entry.internal) {
        if (!isVirtual) {
          return entry.address;
        }
        candidates.push(entry.address);
      }
    }
  }

  return candidates[0] ?? null;
}

function buildMobileCaptureBaseUrl(request: NextRequest): {
  baseUrl: string;
  usedLanFallback: boolean;
} {
  const forwardedProto = request.headers.get("x-forwarded-proto");
  const forwardedHost = request.headers.get("x-forwarded-host");
  const hostHeader = forwardedHost ?? request.headers.get("host") ?? request.nextUrl.host;
  const proto = forwardedProto ?? request.nextUrl.protocol.replace(":", "");

  const isLocalhost =
    hostHeader.startsWith("localhost") ||
    hostHeader.startsWith("127.0.0.1") ||
    hostHeader.startsWith("[::1]");

  if (isLocalhost) {
    const lanIp = detectLanIpv4();
    if (lanIp) {
      const portPart = hostHeader.includes(":")
        ? hostHeader.slice(hostHeader.lastIndexOf(":"))
        : "";
      return {
        baseUrl: `${proto}://${lanIp}${portPart}`,
        usedLanFallback: true,
      };
    }
  }

  return {
    baseUrl: `${proto}://${hostHeader}`,
    usedLanFallback: false,
  };
}

export async function POST(request: NextRequest) {
  try {
    const tenant = await requireTenant();
    requireFeature(tenant, "aiInvoiceScanner");
    const { store } = tenant;

    // Limpiar sesiones antiguas expiradas para mantener ligera la tabla en Neon
    await db
      .delete(invoiceUploadSessions)
      .where(lt(invoiceUploadSessions.expiresAt, new Date()))
      .catch(() => undefined);

    const expiresAt = new Date(Date.now() + SESSION_TTL_MINUTES * 60 * 1000);

    const [session] = await db
      .insert(invoiceUploadSessions)
      .values({
        storeId: store.id,
        status: "waiting",
        expiresAt,
      })
      .returning({
        token: invoiceUploadSessions.token,
        expiresAt: invoiceUploadSessions.expiresAt,
      });

    const { baseUrl, usedLanFallback } = buildMobileCaptureBaseUrl(request);
    const uploadUrl = `${baseUrl}/subir-factura/${session.token}`;

    const qrDataUrl = await QRCode.toDataURL(uploadUrl, {
      errorCorrectionLevel: "M",
      margin: 2,
      width: 320,
      color: {
        dark: "#0f172a",
        light: "#ffffff",
      },
    });

    return NextResponse.json(
      {
        token: session.token,
        uploadUrl,
        qrDataUrl,
        expiresAt: session.expiresAt.toISOString(),
        usedLanFallback,
      },
      {
        status: 200,
        headers: { "Cache-Control": "no-store" },
      }
    );
  } catch (err) {
    if (err instanceof StoreAuthError) {
      return NextResponse.json(
        { error: err.message },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (err instanceof FeatureDisabledError) {
      return featureDisabledResponse(err);
    }
    console.error("[POST /api/invoices/qr-session] Error:", err);
    return NextResponse.json(
      { error: "No fue posible crear el código QR temporal." },
      { status: 500 }
    );
  }
}
