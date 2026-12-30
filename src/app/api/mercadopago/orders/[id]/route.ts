import { NextRequest, NextResponse } from "next/server";
import { getActiveStore, StoreAuthError } from "@/db/store";
import {
  decryptMpAccessToken,
  getMercadoPagoPointOrder,
  MercadoPagoApiError,
} from "@/lib/mercadopago-point";

export const dynamic = "force-dynamic";

const ORDER_ID_REGEX = /^[A-Za-z0-9_-]{4,80}$/;

/**
 * GET /api/mercadopago/orders/[id]
 * Consulta el estado actual de una orden Point (created, at_terminal, processed, canceled, failed, expired).
 */
export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  if (!id || !ORDER_ID_REGEX.test(id)) {
    return NextResponse.json(
      { error: "Identificador de orden inválido." },
      { status: 400 }
    );
  }

  try {
    const store = await getActiveStore();
    const accessToken = decryptMpAccessToken(store.mpAccessToken);

    if (!accessToken) {
      return NextResponse.json(
        { error: "Mercado Pago no está configurado en esta tienda." },
        { status: 400 }
      );
    }

    const order = await getMercadoPagoPointOrder(accessToken, id);

    return NextResponse.json(order, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    if (err instanceof StoreAuthError) {
      return NextResponse.json(
        { error: err.message },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (err instanceof MercadoPagoApiError) {
      return NextResponse.json(
        { error: err.message, code: err.mpCode },
        { status: err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 502 }
      );
    }
    console.error("[GET /api/mercadopago/orders/[id]] Error:", err);
    return NextResponse.json(
      { error: "No fue posible consultar el estado del pago en Mercado Pago." },
      { status: 500 }
    );
  }
}
