import { and, desc, eq, gte, inArray, lt } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { saleItems, sales } from "@/db/schema";
import { getActiveStore, StoreAuthError } from "@/db/store";

export const dynamic = "force-dynamic";

/**
 * Devuelve rango UTC [start, end) correspondiente a una fecha calendario YYYY-MM-DD
 * en zona horaria America/Santiago.
 */
function getChileDayBounds(dateStr: string): { start: Date; end: Date } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  // Calcular offset real de America/Santiago para esa fecha usando Intl
  const probeUtc = new Date(`${dateStr}T12:00:00Z`);
  if (Number.isNaN(probeUtc.getTime())) return null;

  const tzParts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Santiago",
    timeZoneName: "longOffset",
  }).formatToParts(probeUtc);

  const offsetText =
    tzParts.find((p) => p.type === "timeZoneName")?.value ?? "GMT-03:00";
  const match = offsetText.match(/GMT([+-]\d{2}:\d{2})/);
  const offset = match ? match[1] : "-03:00";

  const start = new Date(`${dateStr}T00:00:00${offset}`);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start, end };
}

export async function GET(request: NextRequest) {
  try {
    const store = await getActiveStore();
    const dateParam = request.nextUrl.searchParams.get("date");

    const conditions = [eq(sales.storeId, store.id)];
    if (dateParam && dateParam !== "all") {
      const bounds = getChileDayBounds(dateParam);
      if (bounds) {
        conditions.push(gte(sales.soldAt, bounds.start));
        conditions.push(lt(sales.soldAt, bounds.end));
      }
    }

    const salesRows = await db
      .select({
        id: sales.id,
        storeId: sales.storeId,
        clientSaleId: sales.clientSaleId,
        netAmount: sales.netAmount,
        taxAmount: sales.taxAmount,
        totalAmount: sales.totalAmount,
        taxRate: sales.taxRate,
        paymentMethod: sales.paymentMethod,
        cashReceived: sales.cashReceived,
        changeGiven: sales.changeGiven,
        status: sales.status,
        soldAt: sales.soldAt,
        syncedAt: sales.syncedAt,
      })
      .from(sales)
      .where(and(...conditions))
      .orderBy(desc(sales.soldAt))
      .limit(200);

    const saleIds = salesRows.map((s) => s.id);
    const itemsRows =
      saleIds.length > 0
        ? await db
            .select({
              id: saleItems.id,
              saleId: saleItems.saleId,
              productId: saleItems.productId,
              productNameSnapshot: saleItems.productNameSnapshot,
              barcodeSnapshot: saleItems.barcodeSnapshot,
              unitCostNetSnapshot: saleItems.unitCostNetSnapshot,
              unitPriceGross: saleItems.unitPriceGross,
              quantity: saleItems.quantity,
              lineTotalGross: saleItems.lineTotalGross,
            })
            .from(saleItems)
            .where(inArray(saleItems.saleId, saleIds))
        : [];

    const itemsBySaleId = new Map<number, typeof itemsRows>();
    for (const item of itemsRows) {
      const list = itemsBySaleId.get(item.saleId) ?? [];
      list.push(item);
      itemsBySaleId.set(item.saleId, list);
    }

    return NextResponse.json(
      {
        sales: salesRows.map((sale) => ({
          ...sale,
          soldAt: sale.soldAt.toISOString(),
          syncedAt: sale.syncedAt.toISOString(),
          items: itemsBySaleId.get(sale.id) ?? [],
        })),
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
    console.error("[GET /api/sales] Error:", err);
    return NextResponse.json(
      { error: "No fue posible obtener el historial de ventas desde Neon." },
      { status: 500 }
    );
  }
}
