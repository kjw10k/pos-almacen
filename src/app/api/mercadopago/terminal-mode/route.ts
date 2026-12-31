import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { stores } from "@/db/schema";
import {
  FeatureDisabledError,
  featureDisabledResponse,
  requireFeature,
  requireTenant,
  StoreAuthError,
} from "@/lib/tenant";
import {
  encryptMpAccessToken,
  MercadoPagoApiError,
  normalizeMpAccessTokenInput,
  resolveStoreMpAccessToken,
  setupMercadoPagoTerminalMode,
} from "@/lib/mercadopago-point";
import { sanitizeOptionalText } from "@/lib/sanitize";

export const dynamic = "force-dynamic";

const terminalModeSchema = z.object({
  terminalId: z
    .string()
    .optional()
    .nullable()
    .transform((v) => sanitizeOptionalText(v, 160)),
  operatingMode: z.enum(["PDV", "STANDALONE"]),
  accessToken: z
    .string()
    .optional()
    .nullable()
    .transform((v) => sanitizeOptionalText(v, 300)),
});

async function handleSetTerminalMode(request: NextRequest) {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "JSON inválido." }, { status: 400 });
  }

  const parsed = terminalModeSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ??
          "Modo operativo de terminal inválido.",
      },
      { status: 400 }
    );
  }

  try {
    const tenant = await requireTenant();
    requireFeature(tenant, "mercadoPagoPoint");
    const { store } = tenant;
    const {
      terminalId: providedTerminalId,
      operatingMode,
      accessToken: rawProvidedToken,
    } = parsed.data;

    const resolvedTerminalId = (providedTerminalId || store.mpTerminalId || "").trim();
    if (!resolvedTerminalId) {
      return NextResponse.json(
        {
          error: "No hay ninguna terminal Mercado Pago Point vinculada a esta tienda.",
          code: "missing_terminal_id",
        },
        { status: 400 }
      );
    }

    // Nunca sobrescribir mp_access_token si viene vacío, null o enmascarado
    const providedToken = normalizeMpAccessTokenInput(rawProvidedToken);
    const resolvedToken = providedToken || resolveStoreMpAccessToken(store);

    if (!resolvedToken) {
      return NextResponse.json(
        {
          error: "No hay un Access Token de Mercado Pago configurado para esta tienda.",
          code: "missing_access_token",
        },
        { status: 400 }
      );
    }

    // 1° Cambiar modo operativo directamente en la API oficial de Mercado Pago Point
    await setupMercadoPagoTerminalMode({
      accessToken: resolvedToken,
      terminalId: resolvedTerminalId,
      operatingMode,
    });

    // 2° Guardar estado en Neon aislado al store_id de la sesión
    await db
      .update(stores)
      .set({
        ...(providedToken
          ? { mpAccessToken: encryptMpAccessToken(providedToken) }
          : {}),
        mpTerminalId: resolvedTerminalId,
        mpOperatingMode: operatingMode,
      })
      .where(eq(stores.id, store.id));

    revalidatePath("/configuracion");
    revalidatePath("/caja");

    return NextResponse.json(
      {
        ok: true,
        mpHasAccessToken: true,
        mpTerminalId: resolvedTerminalId,
        mpOperatingMode: operatingMode,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    if (err instanceof StoreAuthError) {
      return NextResponse.json(
        { error: err.message, code: "unauthorized_session" },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (err instanceof FeatureDisabledError) {
      return featureDisabledResponse(err);
    }
    if (err instanceof MercadoPagoApiError) {
      return NextResponse.json(
        {
          error: err.message,
          httpStatus: err.statusCode,
          code: err.mpCode ?? `http_${err.statusCode}`,
          rawDetail: err.rawDetail,
        },
        {
          status:
            err.statusCode >= 400 && err.statusCode < 600
              ? err.statusCode
              : 502,
          headers: { "Cache-Control": "no-store" },
        }
      );
    }
    console.error("[/api/mercadopago/terminal-mode] Error:", err);
    return NextResponse.json(
      { error: "No fue posible cambiar el modo de la terminal Mercado Pago Point." },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}

export async function POST(request: NextRequest) {
  return handleSetTerminalMode(request);
}

export async function PATCH(request: NextRequest) {
  return handleSetTerminalMode(request);
}
