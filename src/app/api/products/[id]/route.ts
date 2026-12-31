import { and, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { lightweightMetadataSchema } from "@/config/verticals";
import { db } from "@/db";
import { products, stockMovements } from "@/db/schema";
import { getActiveStore, StoreAuthError } from "@/db/store";
import type { LocalProduct } from "@/lib/offline/db";
import { sanitizeOptionalText, sanitizeText } from "@/lib/sanitize";

export const dynamic = "force-dynamic";

const patchProductSchema = z
  .object({
    name: z
      .string()
      .transform((v) => sanitizeText(v, 160))
      .pipe(z.string().min(1, "Nombre obligatorio"))
      .optional(),
    barcode: z
      .string()
      .nullable()
      .transform((v) => sanitizeOptionalText(v, 80))
      .optional(),
    department: z
      .string()
      .nullable()
      .transform((v) => sanitizeOptionalText(v, 80))
      .optional(),
    familyGroup: z
      .string()
      .nullable()
      .transform((v) => sanitizeOptionalText(v, 120))
      .optional(),
    costNet: z.number().int("Costo inválido").min(0, "Costo inválido").optional(),
    salePriceGross: z
      .number()
      .int("Precio inválido")
      .min(1, "Precio mínimo: $1")
      .optional(),
    pricingMode: z.enum(["margin", "fixed_suggested"]).optional(),
    targetMarginPercent: z
      .number()
      .int("Recargo inválido")
      .min(0, "Recargo entre 0% y 500%")
      .max(500, "Recargo entre 0% y 500%")
      .optional(),
    stock: z.number().int("Stock inválido").min(0, "Stock inválido").optional(),
    minStock: z
      .number()
      .int("Stock mínimo inválido")
      .min(0, "Stock mínimo inválido")
      .optional(),
    unlimitedStock: z.boolean().optional(),
    isBulk: z.boolean().optional(),
    isActive: z.boolean().optional(),
    metadata: lightweightMetadataSchema.optional(),
  })
  .refine((obj) => Object.keys(obj).length > 0, {
    message: "Debes enviar al menos un campo para actualizar.",
  });

function getPgErrorCode(err: unknown): string | undefined {
  if (typeof err !== "object" || err === null) return undefined;
  const e = err as { code?: string; cause?: { code?: string } };
  return e.code ?? e.cause?.code;
}

function serializeProduct(row: typeof products.$inferSelect): LocalProduct {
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
 * PATCH /api/products/[id]
 * Actualiza de forma atómica un producto en Neon Postgres (aislado al store_id de la sesión):
 * - Soporta edición completa desde /inventario (incluyendo stock con registro en stock_movements)
 * - Soporta cambio rápido de 1 clic de is_bulk (Por Kilo ↔ Por Unidad)
 */
export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id: rawId } = await context.params;
  const productId = Number.parseInt(rawId, 10);
  if (!Number.isInteger(productId) || productId <= 0) {
    return NextResponse.json(
      { ok: false, error: "ID de producto inválido." },
      { status: 400 }
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "JSON inválido al actualizar producto." },
      { status: 400 }
    );
  }

  const parsed = patchProductSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        ok: false,
        error:
          parsed.error.issues[0]?.message ?? "Datos inválidos al actualizar producto.",
      },
      { status: 400 }
    );
  }

  try {
    const store = await getActiveStore();
    const data = parsed.data;

    const updated = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(products)
        .where(
          and(eq(products.id, productId), eq(products.storeId, store.id))
        )
        .limit(1);

      if (!existing) {
        return null;
      }

      const nextIsBulk =
        data.isBulk !== undefined ? data.isBulk : existing.isBulk;
      // Si se cambia a Por Kilo (is_bulk = true), activar siempre stock ilimitado
      const nextUnlimitedStock =
        data.unlimitedStock !== undefined
          ? nextIsBulk
            ? true
            : data.unlimitedStock
          : nextIsBulk
            ? true
            : existing.unlimitedStock;

      const nextMinStock = nextUnlimitedStock
        ? 0
        : data.minStock !== undefined
          ? data.minStock
          : existing.minStock;

      const nextStock = nextUnlimitedStock
        ? 0
        : data.stock !== undefined
          ? data.stock
          : existing.stock;

      const nextCostNet =
        data.costNet !== undefined ? data.costNet : existing.costNet;

      const [saved] = await tx
        .update(products)
        .set({
          ...(data.name !== undefined ? { name: data.name } : {}),
          ...(data.barcode !== undefined ? { barcode: data.barcode } : {}),
          ...(data.department !== undefined
            ? { department: data.department }
            : {}),
          ...(data.familyGroup !== undefined
            ? { familyGroup: data.familyGroup }
            : {}),
          ...(data.costNet !== undefined ? { costNet: data.costNet } : {}),
          ...(data.salePriceGross !== undefined
            ? { salePriceGross: data.salePriceGross }
            : {}),
          ...(data.pricingMode !== undefined
            ? { pricingMode: data.pricingMode }
            : {}),
          ...(data.targetMarginPercent !== undefined
            ? { targetMarginPercent: data.targetMarginPercent }
            : {}),
          ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
          ...(data.metadata !== undefined ? { metadata: data.metadata } : {}),
          stock: nextStock,
          minStock: nextMinStock,
          unlimitedStock: nextUnlimitedStock,
          isBulk: nextIsBulk,
          updatedAt: sql`now()`,
        })
        .where(
          and(eq(products.id, productId), eq(products.storeId, store.id))
        )
        .returning();

      if (!saved) return null;

      // Si el stock controlado cambió manualmente al editar, registrar ajuste en Kardex
      if (
        !nextUnlimitedStock &&
        data.stock !== undefined &&
        data.stock !== existing.stock
      ) {
        const delta = data.stock - existing.stock;
        await tx.insert(stockMovements).values({
          storeId: store.id,
          productId: saved.id,
          movementType: "adjustment",
          quantityDelta: delta,
          stockAfter: saved.stock,
          unitCostNet: nextCostNet,
          referenceType: "product_edit",
          referenceId: saved.id,
          note: `Edición de producto en /inventario (${existing.stock} → ${saved.stock})`,
        });
      }

      return saved;
    });

    if (!updated) {
      return NextResponse.json(
        { ok: false, error: "Producto no encontrado en tu almacén." },
        { status: 404 }
      );
    }

    revalidatePath("/inventario");
    revalidatePath("/caja");

    return NextResponse.json(
      { ok: true, product: serializeProduct(updated) },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    if (err instanceof StoreAuthError) {
      return NextResponse.json(
        { ok: false, error: err.message },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (getPgErrorCode(err) === "23505") {
      try {
        const store = await getActiveStore();
        const cleanBarcode = parsed.data.barcode?.trim();
        if (cleanBarcode) {
          const [conflict] = await db
            .select({ name: products.name })
            .from(products)
            .where(
              and(
                eq(products.storeId, store.id),
                eq(products.barcode, cleanBarcode)
              )
            )
            .limit(1);
          if (conflict) {
            return NextResponse.json(
              {
                ok: false,
                error: `El código de barras ${cleanBarcode} ya pertenece a "${conflict.name}".`,
              },
              { status: 409 }
            );
          }
        }
      } catch {
        // Fallback genérico
      }
      return NextResponse.json(
        {
          ok: false,
          error: "Ese código de barras ya pertenece a otro producto.",
        },
        { status: 409 }
      );
    }
    console.error("[PATCH /api/products/[id]] Error:", err);
    return NextResponse.json(
      {
        ok: false,
        error: "No fue posible guardar los cambios en Neon Postgres.",
      },
      { status: 500 }
    );
  }
}
