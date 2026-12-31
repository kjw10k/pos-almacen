import crypto from "node:crypto";
import { eq } from "drizzle-orm";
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
  createMercadoPagoPointOrder,
  isTerminalNotInPdvModeError,
  MercadoPagoApiError,
  resolveStoreMpAccessToken,
  setupMercadoPagoTerminalMode,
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
    const tenant = await requireTenant();
    requireFeature(tenant, "mercadoPagoPoint");
    const { store } = tenant;
    const accessToken = resolveStoreMpAccessToken(store);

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

    const paymentType =
      parsed.data.payment_type ?? parsed.data.paymentType ?? "card";
    const externalReference = `pos-${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const description =
      parsed.data.description || `Venta ${store.name}`.slice(0, 120);

    let reactivatedPdv = false;

    const tryActivatePdvMode = async (): Promise<boolean> => {
      try {
        await setupMercadoPagoTerminalMode({
          accessToken,
          terminalId: store.mpTerminalId!,
          operatingMode: "PDV",
        });
        await db
          .update(stores)
          .set({ mpOperatingMode: "PDV" })
          .where(eq(stores.id, store.id));
        reactivatedPdv = true;
        return true;
      } catch (pdvErr) {
        console.error("[POST /api/mercadopago/orders] Error activando PDV:", pdvErr);
        return false;
      }
    };

    // Si en Neon figuraba STANDALONE, intentar reactivar Modo PDV automáticamente antes de cobrar
    if (store.mpOperatingMode === "STANDALONE") {
      await tryActivatePdvMode();
    }

    let order;
    try {
      order = await createMercadoPagoPointOrder({
        accessToken,
        terminalId: store.mpTerminalId,
        amountCLP: parsed.data.amountCLP,
        externalReference,
        description,
        paymentType,
        cardType: parsed.data.cardType,
      });
    } catch (firstErr) {
      // Si Mercado Pago indica que la máquina física salió de Modo PDV, activar PDV y reintentar 1 vez
      if (!reactivatedPdv && isTerminalNotInPdvModeError(firstErr)) {
        const activated = await tryActivatePdvMode();
        if (activated) {
          await new Promise((resolve) => setTimeout(resolve, 600));
          order = await createMercadoPagoPointOrder({
            accessToken,
            terminalId: store.mpTerminalId,
            amountCLP: parsed.data.amountCLP,
            externalReference: `pos-${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
            description,
            paymentType,
            cardType: parsed.data.cardType,
          });
        } else {
          throw firstErr;
        }
      } else {
        throw firstErr;
      }
    }

    return NextResponse.json(
      {
        orderId: order.orderId,
        apiMode: order.apiMode,
        paymentType,
        status: order.status,
        paymentStatus: order.paymentStatus,
        isPaymentApproved: order.isPaymentApproved,
        statusDetail: order.statusDetail,
        externalReference: order.externalReference ?? externalReference,
        amountCLP: parsed.data.amountCLP,
        terminalId: store.mpTerminalId,
        reactivatedPdv,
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
