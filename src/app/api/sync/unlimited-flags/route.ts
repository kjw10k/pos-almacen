import { sql } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { getActiveStore, StoreAuthError } from "@/db/store";

export const dynamic = "force-dynamic";

const syncUnlimitedFlagsSchema = z.object({
  items: z
    .array(
      z.object({
        productId: z.number().int().positive(),
        isBulk: z.boolean(),
      })
    )
    .max(5000),
});

const BATCH_SIZE = 400;

/**
 * Sincroniza masivamente hacia Neon Postgres todos los productos que tienen
 * unlimited_stock = true en Dexie.js local (junto a su bandera is_bulk actual),
 * evitando bloqueos CHECK (stock >= 0) al drenar ventas pendientes en salesOutbox.
 *
 * Aislado estrictamente al store_id de la sesión firmada (cookie HTTP-only).
 */
export async function POST(request: NextRequest) {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: "JSON inválido en solicitud de sincronización de stock ilimitado." },
      { status: 400 }
    );
  }

  const parsed = syncUnlimitedFlagsSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Datos inválidos para sincronizar banderas de stock ilimitado." },
      { status: 400 }
    );
  }

  // Deduplicar por productId conservando el último valor recibido
  const dedupMap = new Map<number, boolean>();
  for (const item of parsed.data.items) {
    dedupMap.set(item.productId, item.isBulk);
  }

  const uniqueItems = Array.from(dedupMap.entries()).map(
    ([productId, isBulk]) => ({ productId, isBulk })
  );

  try {
    const store = await getActiveStore();

    if (uniqueItems.length === 0) {
      return NextResponse.json(
        { ok: true, updatedCount: 0 },
        { status: 200, headers: { "Cache-Control": "no-store" } }
      );
    }

    const updatedCount = await db.transaction(async (tx) => {
      let totalUpdated = 0;

      for (let i = 0; i < uniqueItems.length; i += BATCH_SIZE) {
        const chunk = uniqueItems.slice(i, i + BATCH_SIZE);
        const valuesSql = sql.join(
          chunk.map(
            (item) => sql`(${item.productId}::int, ${item.isBulk}::boolean)`
          ),
          sql`, `
        );

        const res = await tx.execute(sql`
          UPDATE products AS p
          SET
            unlimited_stock = true,
            is_bulk = v.is_bulk,
            min_stock = 0,
            updated_at = now()
          FROM (VALUES ${valuesSql}) AS v(id, is_bulk)
          WHERE p.store_id = ${store.id}::uuid
            AND p.id = v.id
            AND (p.unlimited_stock = false OR p.is_bulk IS DISTINCT FROM v.is_bulk)
          RETURNING p.id
        `);

        totalUpdated += res.rows.length;
      }

      return totalUpdated;
    });

    return NextResponse.json(
      { ok: true, updatedCount },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    if (err instanceof StoreAuthError) {
      return NextResponse.json(
        { error: err.message },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );
    }
    console.error("[POST /api/sync/unlimited-flags] Error:", err);
    return NextResponse.json(
      { error: "No fue posible sincronizar las banderas de stock ilimitado." },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
