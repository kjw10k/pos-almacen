import { and, eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { resolveStoreConfig } from "@/config/verticals";
import { db } from "@/db";
import { invoiceUploadSessions, stores } from "@/db/schema";
import { isSupportedInvoiceMime } from "@/lib/gemini-invoice";
import { sanitizeText } from "@/lib/sanitize";
import {
  FeatureDisabledError,
  featureDisabledResponse,
  requireFeature,
  requireTenant,
  StoreAuthError,
} from "@/lib/tenant";

export const dynamic = "force-dynamic";

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB

const tokenSchema = z.string().uuid();

const uploadBodySchema = z.object({
  fileName: z
    .string()
    .optional()
    .default("factura.jpg")
    .transform((v) => sanitizeText(v, 200) || "factura.jpg"),
  mimeType: z.string().trim().min(1).max(100),
  base64Data: z.string().min(10),
});

interface RouteContext {
  params: Promise<{ token: string }>;
}

/**
 * Polling del PC para revisar si el celular ya subió la foto.
 * Requiere sesión activa de tienda y valida pertenencia por storeId.
 * Si ?consume=1 y status === 'uploaded', entrega el archivo y marca 'consumed'
 * liberando el peso de base64 en Neon.
 */
export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const tenant = await requireTenant();
    requireFeature(tenant, "aiInvoiceScanner");
    const { store } = tenant;

    const { token } = await context.params;
    if (!tokenSchema.safeParse(token).success) {
      return NextResponse.json(
        { error: "Código QR inválido." },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const sessionFilter = and(
      eq(invoiceUploadSessions.token, token),
      eq(invoiceUploadSessions.storeId, store.id)
    );

    const [session] = await db
      .select()
      .from(invoiceUploadSessions)
      .where(sessionFilter)
      .limit(1);

    if (!session) {
      return NextResponse.json(
        { status: "expired", error: "Sesión QR no encontrada o expirada." },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }

    const now = new Date();
    if (session.expiresAt < now && session.status === "waiting") {
      await db
        .update(invoiceUploadSessions)
        .set({ status: "expired" })
        .where(sessionFilter);

      return NextResponse.json(
        { status: "expired" },
        { status: 200, headers: { "Cache-Control": "no-store" } }
      );
    }

    const shouldConsume = request.nextUrl.searchParams.get("consume") === "1";

    if (session.status === "uploaded" && shouldConsume) {
      await db
        .update(invoiceUploadSessions)
        .set({
          status: "consumed",
          fileBase64: null,
        })
        .where(sessionFilter);

      return NextResponse.json(
        {
          status: "uploaded",
          fileName: session.fileName ?? "factura.jpg",
          mimeType: session.mimeType ?? "image/jpeg",
          base64Data: session.fileBase64,
        },
        { status: 200, headers: { "Cache-Control": "no-store" } }
      );
    }

    return NextResponse.json(
      {
        status: session.status,
        fileName: session.fileName,
        mimeType: session.mimeType,
        expiresAt: session.expiresAt.toISOString(),
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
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
    console.error("[GET /api/invoices/qr-session/[token]] Error:", err);
    return NextResponse.json(
      { error: "Error consultando el estado de la sesión QR." },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}

/**
 * Endpoint llamado por el celular al tomar la foto de la factura.
 * No requiere inicio de sesión: el token UUID de un solo uso y 15 min autoriza la subida.
 */
export async function POST(request: NextRequest, context: RouteContext) {
  const { token } = await context.params;
  if (!tokenSchema.safeParse(token).success) {
    return NextResponse.json(
      { error: "Enlace QR inválido." },
      { status: 400 }
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: "No se pudo leer la imagen enviada." },
      { status: 400 }
    );
  }

  const parsed = uploadBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Archivo inválido." },
      { status: 400 }
    );
  }

  const { fileName, mimeType, base64Data: rawData } = parsed.data;
  if (!isSupportedInvoiceMime(mimeType)) {
    return NextResponse.json(
      { error: "Solo se aceptan fotos (JPG, PNG, WEBP, HEIC) o PDF." },
      { status: 400 }
    );
  }

  const cleanBase64 = rawData.includes(",")
    ? rawData.slice(rawData.indexOf(",") + 1)
    : rawData;

  const approxBytes = Math.ceil((cleanBase64.length * 3) / 4);
  if (approxBytes === 0 || approxBytes > MAX_UPLOAD_BYTES) {
    return NextResponse.json(
      { error: "La imagen es demasiado pesada (máximo 10 MB)." },
      { status: 400 }
    );
  }

  try {
    const [session] = await db
      .select({
        token: invoiceUploadSessions.token,
        storeId: invoiceUploadSessions.storeId,
        status: invoiceUploadSessions.status,
        expiresAt: invoiceUploadSessions.expiresAt,
      })
      .from(invoiceUploadSessions)
      .where(eq(invoiceUploadSessions.token, token))
      .limit(1);

    if (!session) {
      return NextResponse.json(
        { error: "Este código QR ya no existe. Genera uno nuevo en el PC." },
        { status: 404 }
      );
    }

    const [ownerStore] = await db
      .select()
      .from(stores)
      .where(eq(stores.id, session.storeId))
      .limit(1);

    if (!ownerStore || !ownerStore.isActive) {
      return NextResponse.json(
        { error: "El local asociado a este QR no está activo." },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    const ownerConfig = resolveStoreConfig(ownerStore);
    if (!ownerConfig.features.aiInvoiceScanner) {
      return NextResponse.json(
        {
          error: "MODULE_DISABLED",
          module: "aiInvoiceScanner",
          message: "El módulo de Facturas IA está desactivado para este local.",
        },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    if (session.expiresAt < new Date() || session.status === "expired") {
      return NextResponse.json(
        { error: "Este código QR expiró. Genera uno nuevo en el computador." },
        { status: 410 }
      );
    }

    if (session.status === "consumed") {
      return NextResponse.json(
        { error: "Este código QR ya fue utilizado. Genera uno nuevo en el PC." },
        { status: 409 }
      );
    }

    await db
      .update(invoiceUploadSessions)
      .set({
        status: "uploaded",
        fileName,
        mimeType,
        fileBase64: cleanBase64,
      })
      .where(eq(invoiceUploadSessions.token, token));

    return NextResponse.json(
      { ok: true },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("[POST /api/invoices/qr-session/[token]] Error:", err);
    return NextResponse.json(
      { error: "Error enviando la foto al computador. Intenta nuevamente." },
      { status: 500 }
    );
  }
}
