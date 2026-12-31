import { NextRequest, NextResponse } from "next/server";
import {
  FeatureDisabledError,
  featureDisabledResponse,
  requireFeature,
  requireTenant,
  StoreAuthError,
} from "@/lib/tenant";
import {
  getMercadoPagoPointOrder,
  MercadoPagoApiError,
  resolveStoreMpAccessToken,
  type MercadoPagoOrderApiMode,
} from "@/lib/mercadopago-point";

export const dynamic = "force-dynamic";

const ORDER_ID_REGEX = /^[A-Za-z0-9_-]{4,80}$/;

/**
 * GET /api/mercadopago/orders/[id]?mode=order|payment_intent
 * Consulta el estado actual de una orden Point (created, at_terminal, processed, canceled, failed, expired).
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  if (!id || !ORDER_ID_REGEX.test(id)) {
    return NextResponse.json(
      { error: "Identificador de orden inválido.", code: "invalid_order_id" },
      { status: 400 }
    );
  }

  const rawMode = request.nextUrl.searchParams.get("mode");
  const apiMode: MercadoPagoOrderApiMode =
    rawMode === "payment_intent" ? "payment_intent" : "order";

  try {
    const tenant = await requireTenant();
    requireFeature(tenant, "mercadoPagoPoint");
    const { store } = tenant;
    const accessToken = resolveStoreMpAccessToken(store);

    if (!accessToken) {
      return NextResponse.json(
        {
          error: "Mercado Pago no está configurado en esta tienda.",
          code: "not_configured",
        },
        { status: 400 }
      );
    }

    const order = await getMercadoPagoPointOrder(accessToken, id, apiMode);

    return NextResponse.json(order, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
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
    console.error("[GET /api/mercadopago/orders/[id]] Error:", err);
    return NextResponse.json(
      {
        error: "No fue posible consultar el estado del pago en Mercado Pago.",
        code: "internal_error",
      },
      { status: 500 }
    );
  }
}
