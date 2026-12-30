import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { stores } from "@/db/schema";
import { getActiveStore, StoreAuthError } from "@/db/store";
import {
  decryptMpAccessToken,
  encryptMpAccessToken,
  listMercadoPagoTerminals,
  MercadoPagoApiError,
  setupMercadoPagoTerminalMode,
} from "@/lib/mercadopago-point";
import { sanitizeOptionalText, sanitizeText } from "@/lib/sanitize";

export const dynamic = "force-dynamic";

const searchTerminalsSchema = z.object({
  accessToken: z
    .string()
    .optional()
    .nullable()
    .transform((v) => sanitizeOptionalText(v, 300)),
});

const setupTerminalSchema = z.object({
  terminalId: z
    .string()
    .transform((v) => sanitizeText(v, 160))
    .pipe(z.string().min(3, "Selecciona un terminal Point válido.")),
  operatingMode: z.enum(["PDV", "STANDALONE"]).default("PDV"),
  accessToken: z
    .string()
    .optional()
    .nullable()
    .transform((v) => sanitizeOptionalText(v, 300)),
});

/**
 * POST /api/mercadopago/terminals
 * Busca las máquinas Mercado Pago Point asociadas al Access Token ingresado o guardado.
 * Nunca devuelve el Access Token al navegador.
 */
export async function POST(request: NextRequest) {
  let rawBody: unknown = {};
  try {
    rawBody = await request.json();
  } catch {
    rawBody = {};
  }

  const parsed = searchTerminalsSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Access Token inválido." },
      { status: 400 }
    );
  }

  try {
    const store = await getActiveStore();
    const providedToken = parsed.data.accessToken;
    const resolvedToken =
      providedToken || decryptMpAccessToken(store.mpAccessToken);

    if (!resolvedToken) {
      return NextResponse.json(
        {
          error:
            "Pega tu Access Token de Producción de Mercado Pago para buscar tus máquinas Point.",
        },
        { status: 400 }
      );
    }

    const terminals = await listMercadoPagoTerminals(resolvedToken);

    return NextResponse.json(
      {
        terminals,
        mpHasAccessToken: Boolean(store.mpAccessToken),
        mpTerminalId: store.mpTerminalId ?? null,
        mpOperatingMode: store.mpOperatingMode ?? null,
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
    if (err instanceof MercadoPagoApiError) {
      return NextResponse.json(
        { error: err.message },
        { status: err.statusCode >= 400 && err.statusCode < 500 ? 400 : 502 }
      );
    }
    console.error("[POST /api/mercadopago/terminals] Error:", err);
    return NextResponse.json(
      { error: "No fue posible buscar tus máquinas Point en Mercado Pago." },
      { status: 500 }
    );
  }
}

/**
 * PATCH /api/mercadopago/terminals
 * Configura el modo operativo (PDV o STANDALONE) de la terminal seleccionada en Mercado Pago
 * y guarda de forma segura el token encriptado + terminal_id en Neon para la tienda activa.
 */
export async function PATCH(request: NextRequest) {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "JSON inválido." }, { status: 400 });
  }

  const parsed = setupTerminalSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ??
          "Datos inválidos para configurar la terminal Point.",
      },
      { status: 400 }
    );
  }

  try {
    const store = await getActiveStore();
    const { terminalId, operatingMode, accessToken: providedToken } =
      parsed.data;

    const resolvedToken =
      providedToken || decryptMpAccessToken(store.mpAccessToken);

    if (!resolvedToken) {
      return NextResponse.json(
        {
          error:
            "Ingresa tu Access Token de Mercado Pago antes de activar la máquina Point.",
        },
        { status: 400 }
      );
    }

    // 1° Cambiar modo operativo directamente en la API oficial de Mercado Pago Point
    await setupMercadoPagoTerminalMode({
      accessToken: resolvedToken,
      terminalId,
      operatingMode,
    });

    // 2° Guardar credenciales encriptadas y terminal_id aislados por store_id en Neon
    const encryptedToken = providedToken
      ? encryptMpAccessToken(providedToken)
      : store.mpAccessToken;

    await db
      .update(stores)
      .set({
        mpAccessToken: encryptedToken,
        mpTerminalId: terminalId,
        mpOperatingMode: operatingMode,
      })
      .where(eq(stores.id, store.id));

    revalidatePath("/configuracion");
    revalidatePath("/caja");

    return NextResponse.json(
      {
        ok: true,
        mpHasAccessToken: true,
        mpTerminalId: terminalId,
        mpOperatingMode: operatingMode,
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
    if (err instanceof MercadoPagoApiError) {
      return NextResponse.json(
        { error: err.message },
        { status: err.statusCode >= 400 && err.statusCode < 500 ? 400 : 502 }
      );
    }
    console.error("[PATCH /api/mercadopago/terminals] Error:", err);
    return NextResponse.json(
      { error: "No fue posible actualizar el modo de la terminal Point." },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/mercadopago/terminals
 * Desvincula el terminal y borra el Access Token guardado de la tienda activa.
 * Intenta devolver la máquina a STANDALONE antes de borrar las credenciales.
 */
export async function DELETE() {
  try {
    const store = await getActiveStore();
    const resolvedToken = decryptMpAccessToken(store.mpAccessToken);

    if (resolvedToken && store.mpTerminalId) {
      try {
        await setupMercadoPagoTerminalMode({
          accessToken: resolvedToken,
          terminalId: store.mpTerminalId,
          operatingMode: "STANDALONE",
        });
      } catch {
        // Si el token expiró o la terminal ya no existe, igual permitimos limpiar en Neon
      }
    }

    await db
      .update(stores)
      .set({
        mpAccessToken: null,
        mpTerminalId: null,
        mpOperatingMode: null,
      })
      .where(eq(stores.id, store.id));

    revalidatePath("/configuracion");
    revalidatePath("/caja");

    return NextResponse.json(
      {
        ok: true,
        mpHasAccessToken: false,
        mpTerminalId: null,
        mpOperatingMode: null,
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
    console.error("[DELETE /api/mercadopago/terminals] Error:", err);
    return NextResponse.json(
      { error: "No fue posible desvincular Mercado Pago Point." },
      { status: 500 }
    );
  }
}
