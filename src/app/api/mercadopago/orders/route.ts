import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getActiveStore, StoreAuthError } from "@/db/store";
import {
  createMercadoPagoPointOrder,
  decryptMpAccessToken,
  MercadoPagoApiError,
} from "@/lib/mercadopago-point";
import { sanitizeOptionalText } from "@/lib/sanitize";

export const dynamic = "force-dynamic";

const createOrderSchema = z.object({
  amountCLP: z
    .number()
    .int("El monto debe ser un número entero CLP.")
    .min(1, "El monto debe ser mayor a $0 CLP.")
    .max(50_000_000, "Monto fuera de rango."),
  payment_type: z.enum(["card", "cash"]).optional(),
  paymentType: z.enum(["card", "cash"]).optional(),
  cardType: z.enum(["debit", "credit"]).default("debit"),
  description: z
    .string()
    .optional()
    .nullable()
    .transform((v) => sanitizeOptionalText(v, 120)),
});

/**
 * POST /api/mercadopago/orders
 * Envía un cobro directo a la máquina Mercado Pago Point Smart de la tienda activa
 * (con soporte v1/orders y fallback automático a payment-intents).
 */
export async function POST(request: NextRequest) {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "JSON inválido." }, { status: 400 });
  }

  const parsed = createOrderSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ??
          "Monto o tipo de tarjeta inválido para Mercado Pago Point.",
        code: "validation_error",
      },
      { status: 400 }
    );
  }

  try {
    const store = await getActiveStore();
    const accessToken = decryptMpAccessToken(store.mpAccessToken);

    if (!accessToken || !store.mpTerminalId) {
      return NextResponse.json(
        {
          error:
            "Esta tienda no tiene un terminal Mercado Pago Point configurado. Configúralo en /configuracion.",
          code: "terminal_not_configured",
        },
        { status: 400 }
      );
    }

    if (store.mpOperatingMode === "STANDALONE") {
      return NextResponse.json(
        {
          error:
            "Tu terminal Point está en modo STANDALONE. Activa el Modo PDV en /configuracion para enviar cobros desde Caja.",
          code: "terminal_standalone",
        },
        { status: 400 }
      );
    }

    const paymentType =
      parsed.data.payment_type ?? parsed.data.paymentType ?? "card";
    const externalReference = `pos-${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const description =
      parsed.data.description ||
      (paymentType === "cash"
        ? `Venta efectivo ${store.name}`
        : `Venta ${store.name}`
      ).slice(0, 120);

    const order = await createMercadoPagoPointOrder({
      accessToken,
      terminalId: store.mpTerminalId,
      amountCLP: parsed.data.amountCLP,
      externalReference,
      description,
      paymentType,
      cardType: parsed.data.cardType,
    });

    return NextResponse.json(
      {
        orderId: order.orderId,
        apiMode: order.apiMode,
        paymentType,
        status: order.status,
        statusDetail: order.statusDetail,
        externalReference: order.externalReference ?? externalReference,
        amountCLP: parsed.data.amountCLP,
        terminalId: store.mpTerminalId,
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
    if (err instanceof MercadoPagoApiError) {
      console.error("[POST /api/mercadopago/orders] MP Error:", {
        statusCode: err.statusCode,
        mpCode: err.mpCode,
        rawDetail: err.rawDetail,
      });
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
    console.error("[POST /api/mercadopago/orders] Error:", err);
    return NextResponse.json(
      {
        error: "No fue posible enviar el cobro a Mercado Pago Point.",
        code: "internal_error",
      },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
