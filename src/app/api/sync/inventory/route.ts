import { and, eq, sql } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import {
  inventorySyncMutations,
  products,
  stockMovements,
} from "@/db/schema";
import { getActiveStore, StoreAuthError } from "@/db/store";
import type { LocalProduct } from "@/lib/offline/db";
import { syncInventoryMutationSchema } from "@/lib/validations";

export const dynamic = "force-dynamic";

class InventorySyncConflictError extends Error {
  public readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = "InventorySyncConflictError";
    this.code = code;
  }
}

function getPgErrorCode(err: unknown): string | undefined {
  if (typeof err !== "object" || err === null) return undefined;
  const e = err as { code?: string; cause?: { code?: string } };
  return e.code ?? e.cause?.code;
}

function serializeProduct(row: {
  id: number;
  storeId: string;
  barcode: string | null;
  name: string;
  department: string | null;
  familyGroup: string | null;
  costNet: number;
  salePriceGross: number;
  pricingMode: string;
  targetMarginPercent: number;
  stock: number;
  minStock: number;
  unlimitedStock: boolean;
  isBulk: boolean;
  ignorePriceAlert: boolean;
  metadata?: Record<string, unknown>;
  isActive: boolean;
  updatedAt: Date;
}): LocalProduct {
  return {
    id: row.id,
    storeId: row.storeId,
    barcode: row.barcode,
    name: row.name,
    department: row.department,
    familyGroup: row.familyGroup,
    costNet: row.costNet,
    salePriceGross: row.salePriceGross,
    pricingMode:
      row.pricingMode === "fixed_suggested" ? "fixed_suggested" : "margin",
    targetMarginPercent: row.targetMarginPercent,
    stock: row.stock,
    minStock: row.minStock,
    unlimitedStock: row.unlimitedStock,
    isBulk: row.isBulk,
    ignorePriceAlert: row.ignorePriceAlert,
    metadata: row.metadata ?? {},
    isActive: row.isActive,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Sincroniza mutaciones de inventario creadas offline (inventoryOutbox) en orden FIFO
 * dentro de una transacción ACID idempotente (por clientMutationId).
 */
export async function POST(request: NextRequest) {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: "JSON inválido en solicitud de sincronización de inventario." },
      { status: 400 }
    );
  }

  const parsed = syncInventoryMutationSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ??
          "Mutación de inventario inválida.",
      },
      { status: 400 }
    );
  }

  const mutation = parsed.data;

  try {
    const store = await getActiveStore();

    const result = await db.transaction(async (tx) => {
      // 1. Verificación estricta de idempotencia por (store_id, client_mutation_id)
      const [existingLog] = await tx
        .select({
          productId: inventorySyncMutations.productId,
          syncedAt: inventorySyncMutations.syncedAt,
        })
        .from(inventorySyncMutations)
        .where(
          and(
            eq(inventorySyncMutations.storeId, store.id),
            eq(
              inventorySyncMutations.clientMutationId,
              mutation.clientMutationId
            )
          )
        )
        .limit(1);

      if (existingLog) {
        const [existingProd] = await tx
          .select()
          .from(products)
          .where(
            and(
              eq(products.id, existingLog.productId),
              eq(products.storeId, store.id)
            )
          )
          .limit(1);

        return {
          status: "already_synced" as const,
          serverProductId: existingLog.productId,
          syncedAt: existingLog.syncedAt.toISOString(),
          product: existingProd ? serializeProduct(existingProd) : null,
        };
      }

      if (mutation.mutationType === "create_product") {
        // Resguardo adicional por clientProductId por si un reintento usó otro mutationId
        const [existingByClientProduct] = await tx
          .select({
            productId: inventorySyncMutations.productId,
            syncedAt: inventorySyncMutations.syncedAt,
          })
          .from(inventorySyncMutations)
          .where(
            and(
              eq(inventorySyncMutations.storeId, store.id),
              eq(
                inventorySyncMutations.clientProductId,
                mutation.clientProductId
              ),
              eq(inventorySyncMutations.mutationType, "create_product")
            )
          )
          .limit(1);

        if (existingByClientProduct) {
          const [existingProd] = await tx
            .select()
            .from(products)
            .where(
              and(
                eq(products.id, existingByClientProduct.productId),
                eq(products.storeId, store.id)
              )
            )
            .limit(1);

          return {
            status: "already_synced" as const,
            serverProductId: existingByClientProduct.productId,
            syncedAt: existingByClientProduct.syncedAt.toISOString(),
            product: existingProd ? serializeProduct(existingProd) : null,
          };
        }

        const data = mutation.payload;
        const [inserted] = await tx
          .insert(products)
          .values({
            storeId: store.id,
            barcode: data.barcode,
            name: data.name,
            department: data.department,
            familyGroup: data.familyGroup,
            costNet: data.costNet,
            salePriceGross: data.salePriceGross,
            pricingMode: data.pricingMode,
            targetMarginPercent: data.targetMarginPercent,
            stock: data.unlimitedStock ? 0 : data.stock,
            minStock: data.unlimitedStock ? 0 : data.minStock,
            unlimitedStock: data.unlimitedStock,
            isBulk: data.isBulk,
            metadata: data.metadata ?? {},
            isActive: true,
          })
          .returning();

        if (inserted.stock > 0) {
          await tx.insert(stockMovements).values({
            storeId: store.id,
            productId: inserted.id,
            movementType: "initial",
            quantityDelta: inserted.stock,
            stockAfter: inserted.stock,
            unitCostNet: inserted.costNet,
            referenceType: "product_creation_offline",
            referenceId: inserted.id,
            note: "Stock inicial al crear producto (sincronizado desde modo offline)",
          });
        }

        const [logRow] = await tx
          .insert(inventorySyncMutations)
          .values({
            storeId: store.id,
            clientMutationId: mutation.clientMutationId,
            clientProductId: mutation.clientProductId,
            mutationType: "create_product",
            productId: inserted.id,
          })
          .returning({ syncedAt: inventorySyncMutations.syncedAt });

        return {
          status: "synced" as const,
          serverProductId: inserted.id,
          syncedAt: logRow.syncedAt.toISOString(),
          product: serializeProduct(inserted),
        };
      }

      if (mutation.mutationType === "update_product") {
        const data = mutation.payload;
        const [updated] = await tx
          .update(products)
          .set({
            barcode: data.barcode,
            name: data.name,
            department: data.department,
            familyGroup: data.familyGroup,
            costNet: data.costNet,
            salePriceGross: data.salePriceGross,
            pricingMode: data.pricingMode,
            targetMarginPercent: data.targetMarginPercent,
            minStock: data.unlimitedStock ? 0 : data.minStock,
            unlimitedStock: data.unlimitedStock,
            isBulk: data.isBulk,
            ...(data.metadata !== undefined ? { metadata: data.metadata } : {}),
            ...(typeof data.isActive === "boolean"
              ? { isActive: data.isActive }
              : {}),
            updatedAt: sql`now()`,
          })
          .where(
            and(
              eq(products.id, mutation.productId),
              eq(products.storeId, store.id)
            )
          )
          .returning();

        if (!updated) {
          throw new InventorySyncConflictError(
            `Producto #${mutation.productId} no encontrado en tu almacén.`,
            "PRODUCT_NOT_FOUND"
          );
        }

        const [logRow] = await tx
          .insert(inventorySyncMutations)
          .values({
            storeId: store.id,
            clientMutationId: mutation.clientMutationId,
            clientProductId: mutation.clientProductId ?? null,
            mutationType: "update_product",
            productId: updated.id,
          })
          .returning({ syncedAt: inventorySyncMutations.syncedAt });

        return {
          status: "synced" as const,
          serverProductId: updated.id,
          syncedAt: logRow.syncedAt.toISOString(),
          product: serializeProduct(updated),
        };
      }

      // mutationType === "stock_entry" (siempre aplica delta, jamás sobrescribe stock absoluto)
      const data = mutation.payload;
      const hasNewCost =
        typeof data.unitCostNet === "number" && data.unitCostNet >= 0;

      const updatedRows = await tx
        .update(products)
        .set({
          stock: sql`${products.stock} + ${data.quantityDelta}`,
          ...(hasNewCost ? { costNet: data.unitCostNet! } : {}),
          updatedAt: sql`now()`,
        })
        .where(
          and(
            eq(products.id, mutation.productId),
            eq(products.storeId, store.id),
            sql`${products.stock} + ${data.quantityDelta} >= 0`
          )
        )
        .returning();

      const updated = updatedRows[0];
      if (!updated) {
        const [exists] = await tx
          .select({ id: products.id, stock: products.stock, name: products.name })
          .from(products)
          .where(
            and(
              eq(products.id, mutation.productId),
              eq(products.storeId, store.id)
            )
          )
          .limit(1);

        if (!exists) {
          throw new InventorySyncConflictError(
            `Producto #${mutation.productId} no encontrado en tu almacén.`,
            "PRODUCT_NOT_FOUND"
          );
        }

        throw new InventorySyncConflictError(
          `Stock insuficiente en Neon para "${exists.name}" (actual: ${exists.stock}, variación: ${data.quantityDelta}).`,
          "INSUFFICIENT_STOCK"
        );
      }

      await tx.insert(stockMovements).values({
        storeId: store.id,
        productId: updated.id,
        movementType: data.movementType,
        quantityDelta: data.quantityDelta,
        stockAfter: updated.stock,
        unitCostNet: hasNewCost ? data.unitCostNet! : updated.costNet,
        referenceType: "offline_inventory_sync",
        referenceId: null,
        note:
          data.note ??
          (data.movementType === "manual_entry"
            ? "Entrada manual de mercadería (offline)"
            : "Ajuste / merma de inventario (offline)"),
      });

      const [logRow] = await tx
        .insert(inventorySyncMutations)
        .values({
          storeId: store.id,
          clientMutationId: mutation.clientMutationId,
          clientProductId: mutation.clientProductId ?? null,
          mutationType: "stock_entry",
          productId: updated.id,
        })
        .returning({ syncedAt: inventorySyncMutations.syncedAt });

      return {
        status: "synced" as const,
        serverProductId: updated.id,
        syncedAt: logRow.syncedAt.toISOString(),
        product: serializeProduct(updated),
      };
    });

    return NextResponse.json(result, {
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
    if (err instanceof InventorySyncConflictError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 409, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (getPgErrorCode(err) === "23505") {
      return NextResponse.json(
        {
          error:
            "Conflicto de duplicado: ya existe otro producto con ese código de barras en Neon.",
          code: "DUPLICATE_BARCODE",
        },
        { status: 409, headers: { "Cache-Control": "no-store" } }
      );
    }
    console.error("[POST /api/sync/inventory] Error:", err);
    return NextResponse.json(
      { error: "Error interno al sincronizar mutación de inventario." },
      { status: 500 }
    );
  }
}
