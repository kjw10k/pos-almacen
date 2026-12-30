import { NextRequest, NextResponse } from "next/server";
import { getActiveStore, StoreAuthError } from "@/db/store";
import {
  cancelMercadoPagoPointOrder,
  decryptMpAccessToken,
  MercadoPagoApiError,
} from "@/lib/mercadopago-point";

export const dynamic = "force-dynamic";

const ORDER_ID_REGEX = /^[A-Za-z0-9_-]{4,80}$/;

/**
 * POST /api/mercadopago/orders/[id]/cancel
 * Cancela un cobro pendiente o ya desplegado en la pantalla de la máquina Point.
 */
export async function POST(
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

    const result = await cancelMercadoPagoPointOrder(accessToken, id);

    return NextResponse.json(
      { ok: true, status: result.status },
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
        { error: err.message, code: err.mpCode },
        { status: err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 502 }
      );
    }
    console.error("[POST /api/mercadopago/orders/[id]/cancel] Error:", err);
    return NextResponse.json(
      { error: "No fue posible cancelar la orden en la máquina Point." },
      { status: 500 }
    );
  }
}
