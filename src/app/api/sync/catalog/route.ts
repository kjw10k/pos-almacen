import { and, asc, eq, gte, sql } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { creditCustomers, products } from "@/db/schema";
import { getActiveStore, StoreAuthError } from "@/db/store";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const store = await getActiveStore(true);
    const sinceParam = request.nextUrl.searchParams.get("since");

    let sinceDate: Date | null = null;
    if (sinceParam) {
      const parsedDate = new Date(sinceParam);
      if (!Number.isNaN(parsedDate.getTime())) {
        // Margen de 1 segundo para evitar perder filas por redondeo de microsegundos
        sinceDate = new Date(parsedDate.getTime() - 1000);
      }
    }

    // Obtener timestamp canónico del servidor Postgres antes de leer filas
    const nowResult = await db.execute<{ server_now: string }>(
      sql`SELECT now()::text AS server_now`
    );
    const serverTimestamp = nowResult.rows[0]?.server_now
      ? new Date(nowResult.rows[0].server_now).toISOString()
      : new Date().toISOString();

    const whereClause = sinceDate
      ? and(eq(products.storeId, store.id), gte(products.updatedAt, sinceDate))
      : eq(products.storeId, store.id);

    const [rows, customerRows] = await Promise.all([
      db
        .select({
          id: products.id,
          storeId: products.storeId,
          barcode: products.barcode,
          name: products.name,
          department: products.department,
          familyGroup: products.familyGroup,
          costNet: products.costNet,
          salePriceGross: products.salePriceGross,
          pricingMode: products.pricingMode,
          targetMarginPercent: products.targetMarginPercent,
          stock: products.stock,
          minStock: products.minStock,
          unlimitedStock: products.unlimitedStock,
          isBulk: products.isBulk,
          ignorePriceAlert: products.ignorePriceAlert,
          isActive: products.isActive,
          updatedAt: products.updatedAt,
        })
        .from(products)
        .where(whereClause)
        .orderBy(asc(products.name)),
      db
        .select({
          id: creditCustomers.id,
          storeId: creditCustomers.storeId,
          name: creditCustomers.name,
          phone: creditCustomers.phone,
          notes: creditCustomers.notes,
          creditLimit: creditCustomers.creditLimit,
          currentBalance: creditCustomers.currentBalance,
          isActive: creditCustomers.isActive,
          createdAt: creditCustomers.createdAt,
          updatedAt: creditCustomers.updatedAt,
        })
        .from(creditCustomers)
        .where(eq(creditCustomers.storeId, store.id))
        .orderBy(asc(creditCustomers.name)),
    ]);

    return NextResponse.json(
      {
        store: {
          id: store.id,
          name: store.name,
          accessCodeHint: store.accessCodeHint,
          rut: store.rut,
          address: store.address,
          logoUrl: store.logoUrl,
          primaryColor: store.primaryColor || "#10b981",
          ticketFooter: store.ticketFooter,
          ticketWidthMm: store.ticketWidthMm === 58 ? 58 : 80,
          taxRate: store.taxRate,
          mpHasAccessToken: Boolean(
            store.mpAccessToken && store.mpAccessToken.trim().length > 0
          ),
          mpTerminalId: store.mpTerminalId ?? null,
          mpOperatingMode:
            store.mpOperatingMode === "PDV" ||
            store.mpOperatingMode === "STANDALONE"
              ? store.mpOperatingMode
              : null,
        },
        products: rows.map((row) => ({
          ...row,
          pricingMode:
            row.pricingMode === "fixed_suggested"
              ? ("fixed_suggested" as const)
              : ("margin" as const),
          updatedAt: row.updatedAt.toISOString(),
        })),
        creditCustomers: customerRows.map((c) => ({
          ...c,
          createdAt: c.createdAt.toISOString(),
          updatedAt: c.updatedAt.toISOString(),
        })),
        serverTimestamp,
        fullSync: sinceDate === null,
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
    console.error("[GET /api/sync/catalog] Error:", err);
    return NextResponse.json(
      { error: "No fue posible consultar el catálogo en Neon Postgres." },
      { status: 500 }
    );
  }
}
