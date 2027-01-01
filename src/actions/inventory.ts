"use server";

import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import {
  products,
  saleItems,
  stockMovements,
  supplierInvoiceItems,
} from "@/db/schema";
import { getActiveStore } from "@/db/store";
import { roundToTenCLP } from "@/lib/currency";
import type { LocalProduct } from "@/lib/offline/db";
import {
  FeatureDisabledError,
  requireFeature,
  requireTenant,
} from "@/lib/tenant";
import {
  bulkRenameProductsSchema,
  bulkUpdatePricesSchema,
  bulkUpdateQuickPricesSchema,
  clearStoreInventorySchema,
  createProductSchema,
  deleteProductsSchema,
  importCatalogProductsSchema,
  registerStockEntrySchema,
  setFamilyPriceAlertIgnoredSchema,
  toggleProductBulkModeSchema,
  updateProductSchema,
  type BulkRenameProductsInput,
  type BulkUpdatePricesInput,
  type BulkUpdateQuickPricesInput,
  type ClearStoreInventoryInput,
  type CreateProductInput,
  type DeleteProductsInput,
  type ImportCatalogProductsInput,
  type RegisterStockEntryInput,
  type SetFamilyPriceAlertIgnoredInput,
  type ToggleProductBulkModeInput,
  type UpdateProductInput,
} from "@/lib/validations";

export interface ActionResult<T> {
  ok: boolean;
  data?: T;
  error?: string;
}

export interface ProductMovementView {
  id: number;
  movementType: string;
  quantityDelta: number;
  stockAfter: number;
  unitCostNet: number | null;
  referenceType: string | null;
  referenceId: number | null;
  note: string | null;
  createdAt: string;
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
 * Crea un producto en Neon Postgres y, si stock > 0, registra su movimiento 'initial'
 * en una única transacción atómica ACID.
 */
export async function createProductAction(
  input: CreateProductInput
): Promise<ActionResult<LocalProduct>> {
  const parsed = createProductSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Datos de producto inválidos.",
    };
  }

  try {
    const store = await getActiveStore();
    const data = parsed.data;

    const created = await db.transaction(async (tx) => {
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
          referenceType: "product_creation",
          referenceId: inserted.id,
          note: "Stock inicial al crear producto",
        });
      }

      return inserted;
    });

    revalidatePath("/inventario");
    return { ok: true, data: serializeProduct(created) };
  } catch (err) {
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
            return {
              ok: false,
              error: `El código de barras ${cleanBarcode} ya pertenece a "${conflict.name}" en tu almacén.`,
            };
          }
        }
      } catch {
        // fallback al mensaje genérico
      }
      return {
        ok: false,
        error: "Ya existe un producto con ese código de barras en tu almacén.",
      };
    }
    console.error("[createProductAction] Error:", err);
    return {
      ok: false,
      error: "No fue posible crear el producto. Verifica tu conexión a internet.",
    };
  }
}

/**
 * Actualiza el maestro de producto en Neon (sin sobrescribir stock directamente).
 * Actualiza updated_at para propagarse vía delta sync a Dexie.js.
 */
export async function updateProductAction(
  input: UpdateProductInput
): Promise<ActionResult<LocalProduct>> {
  const parsed = updateProductSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Datos de actualización inválidos.",
    };
  }

  try {
    const store = await getActiveStore();
    const data = parsed.data;

    const [updated] = await db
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
      .where(and(eq(products.id, data.id), eq(products.storeId, store.id)))
      .returning();

    if (!updated) {
      return { ok: false, error: "Producto no encontrado en tu almacén." };
    }

    revalidatePath("/inventario");
    return { ok: true, data: serializeProduct(updated) };
  } catch (err) {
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
            return {
              ok: false,
              error: `El código de barras ${cleanBarcode} ya pertenece a "${conflict.name}".`,
            };
          }
        }
      } catch {
        // fallback al mensaje genérico
      }
      return {
        ok: false,
        error: "Ese código de barras ya pertenece a otro producto.",
      };
    }
    console.error("[updateProductAction] Error:", err);
    return {
      ok: false,
      error: "No fue posible guardar los cambios. Verifica tu conexión a internet.",
    };
  }
}

/**
 * Ingresa mercadería (+N) o registra un ajuste/merma (-N) en una única
 * transacción atómica SQL (UPDATE products + INSERT stock_movements) con
 * protección estricta contra stock negativo (WHERE stock + delta >= 0 + CHECK).
 */
export async function registerStockEntryAction(
  input: RegisterStockEntryInput
): Promise<ActionResult<LocalProduct>> {
  const parsed = registerStockEntrySchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Movimiento de stock inválido.",
    };
  }

  try {
    const store = await getActiveStore();
    const data = parsed.data;

    const result = await db.transaction(async (tx) => {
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
            eq(products.id, data.productId),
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
              eq(products.id, data.productId),
              eq(products.storeId, store.id)
            )
          )
          .limit(1);

        if (!exists) {
          throw new Error("PRODUCT_NOT_FOUND");
        }
        throw new Error(`NEGATIVE_STOCK:${exists.stock}`);
      }

      await tx.insert(stockMovements).values({
        storeId: store.id,
        productId: updated.id,
        movementType: data.movementType,
        quantityDelta: data.quantityDelta,
        stockAfter: updated.stock,
        unitCostNet: hasNewCost ? data.unitCostNet! : updated.costNet,
        referenceType: "manual",
        note:
          data.note ??
          (data.quantityDelta > 0
            ? "Entrada manual de mercadería"
            : "Ajuste negativo / merma"),
      });

      return updated;
    });

    revalidatePath("/inventario");
    return { ok: true, data: serializeProduct(result) };
  } catch (err) {
    if (err instanceof Error) {
      if (err.message === "PRODUCT_NOT_FOUND") {
        return { ok: false, error: "Producto no encontrado." };
      }
      if (err.message.startsWith("NEGATIVE_STOCK:")) {
        const currentStock = err.message.split(":")[1];
        return {
          ok: false,
          error: `Operación rechazada: el stock no puede quedar negativo (stock actual en Neon: ${currentStock}).`,
        };
      }
    }
    console.error("[registerStockEntryAction] Error:", err);
    return {
      ok: false,
      error: "No fue posible registrar el movimiento de stock. Verifica tu conexión.",
    };
  }
}

/**
 * Obtiene el historial reciente de Kardex para un producto desde Neon.
 */
export async function getProductMovementsAction(
  productId: number
): Promise<ActionResult<ProductMovementView[]>> {
  if (!Number.isInteger(productId) || productId <= 0) {
    return { ok: false, error: "ID de producto inválido." };
  }

  try {
    const store = await getActiveStore();
    const rows = await db
      .select({
        id: stockMovements.id,
        movementType: stockMovements.movementType,
        quantityDelta: stockMovements.quantityDelta,
        stockAfter: stockMovements.stockAfter,
        unitCostNet: stockMovements.unitCostNet,
        referenceType: stockMovements.referenceType,
        referenceId: stockMovements.referenceId,
        note: stockMovements.note,
        createdAt: stockMovements.createdAt,
      })
      .from(stockMovements)
      .where(
        and(
          eq(stockMovements.storeId, store.id),
          eq(stockMovements.productId, productId)
        )
      )
      .orderBy(desc(stockMovements.createdAt))
      .limit(30);

    return {
      ok: true,
      data: rows.map((r) => ({
        ...r,
        createdAt: r.createdAt.toISOString(),
      })),
    };
  } catch (err) {
    console.error("[getProductMovementsAction] Error:", err);
    return {
      ok: false,
      error: "No fue posible cargar el historial de movimientos (Kardex).",
    };
  }
}

/**
 * Actualiza precios de venta con IVA 19% en lote dentro de una única
 * transacción atómica en Neon Postgres (ordenando product_id ASC).
 * Soporta:
 *  - set_exact: fija un precio exacto CLP para todos los seleccionados
 *  - adjust_fixed: suma o resta un monto fijo CLP
 *  - adjust_percent: aplica un porcentaje (+X% / -X%) redondeando a múltiplos de $10 CLP
 */
export async function bulkUpdatePricesAction(
  input: BulkUpdatePricesInput
): Promise<ActionResult<{ updatedCount: number }>> {
  const parsed = bulkUpdatePricesSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error:
        parsed.error.issues[0]?.message ??
        "Datos inválidos para el cambio de precio en lote.",
    };
  }

  try {
    const store = await getActiveStore();
    const data = parsed.data;
    const uniqueOrderedIds = Array.from(new Set(data.productIds)).sort(
      (a, b) => a - b
    );

    const updatedCount = await db.transaction(async (tx) => {
      if (data.mode === "set_exact") {
        const nextPrice = Math.max(1, data.exactPriceGross);
        const updatedRows = await tx
          .update(products)
          .set({
            salePriceGross: nextPrice,
            updatedAt: sql`now()`,
          })
          .where(
            and(
              eq(products.storeId, store.id),
              inArray(products.id, uniqueOrderedIds)
            )
          )
          .returning({ id: products.id });

        return updatedRows.length;
      }

      const currentRows = await tx
        .select({
          id: products.id,
          salePriceGross: products.salePriceGross,
        })
        .from(products)
        .where(
          and(
            eq(products.storeId, store.id),
            inArray(products.id, uniqueOrderedIds)
          )
        );

      const currentMap = new Map(currentRows.map((r) => [r.id, r.salePriceGross]));
      let count = 0;

      for (const productId of uniqueOrderedIds) {
        const currentPrice = currentMap.get(productId);
        if (currentPrice === undefined) continue;

        let nextPrice = currentPrice;
        if (data.mode === "adjust_fixed") {
          nextPrice = Math.max(1, currentPrice + data.deltaAmount);
        } else {
          const raw = currentPrice * (1 + data.percentDelta / 100);
          nextPrice = Math.max(1, roundToTenCLP(raw));
        }

        await tx
          .update(products)
          .set({
            salePriceGross: nextPrice,
            updatedAt: sql`now()`,
          })
          .where(and(eq(products.id, productId), eq(products.storeId, store.id)));

        count += 1;
      }

      return count;
    });

    revalidatePath("/inventario");
    revalidatePath("/caja");
    return { ok: true, data: { updatedCount } };
  } catch (err) {
    console.error("[bulkUpdatePricesAction] Error:", err);
    return {
      ok: false,
      error:
        "No fue posible actualizar los precios en lote. Verifica tu conexión a internet.",
    };
  }
}

/**
 * Importa hasta 5.000 productos desde Excel/CSV (eleventa) usando BULK UPSERT SQL
 * en lotes de 250 filas dentro de una única transacción atómica ACID en Neon Postgres
 * (INSERT ... ON CONFLICT DO UPDATE + UPDATE ... FROM VALUES + bulk INSERT stock_movements).
 */
export async function importCatalogProductsAction(
  input: ImportCatalogProductsInput
): Promise<
  ActionResult<{
    createdCount: number;
    updatedCount: number;
    skippedCount: number;
  }>
> {
  const parsed = importCatalogProductsSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error:
        parsed.error.issues[0]?.message ??
        "Los datos del archivo a importar son inválidos.",
    };
  }

  try {
    const tenant = await requireTenant();
    const { store } = tenant;
    const { duplicatePolicy, rows } = parsed.data;
    const SQL_CHUNK_SIZE = 250;

    // Deduplicar filas dentro del mismo archivo por código de barras (última gana)
    const seenBarcodesInFile = new Map<string, number>();
    const dedupedRows: typeof rows = [];
    for (const row of rows) {
      if (row.barcode) {
        const key = row.barcode.trim();
        const prevIdx = seenBarcodesInFile.get(key);
        if (prevIdx !== undefined) {
          dedupedRows[prevIdx] = row;
          continue;
        }
        seenBarcodesInFile.set(key, dedupedRows.length);
      }
      dedupedRows.push(row);
    }

    const result = await db.transaction(async (tx) => {
      const existingProducts = await tx
        .select({
          id: products.id,
          barcode: products.barcode,
          stock: products.stock,
        })
        .from(products)
        .where(eq(products.storeId, store.id));

      const existingByBarcode = new Map<
        string,
        { id: number; stock: number; barcode: string | null }
      >();
      const existingById = new Map<
        number,
        { id: number; stock: number; barcode: string | null }
      >();
      for (const p of existingProducts) {
        const entry = { id: p.id, stock: p.stock, barcode: p.barcode };
        existingById.set(p.id, entry);
        if (p.barcode) {
          existingByBarcode.set(p.barcode.trim(), entry);
        }
      }

      let createdCount = 0;
      let updatedCount = 0;
      let skippedCount = 0;

      const updatesByProductId = new Map<
        number,
        {
          productId: number;
          existingBarcode: string | null;
          row: (typeof dedupedRows)[number];
        }
      >();
      const newWithBarcode: Array<(typeof dedupedRows)[number]> = [];
      const newWithoutBarcode: Array<(typeof dedupedRows)[number]> = [];

      for (const row of dedupedRows) {
        const matchedById =
          row.action === "update_existing" && row.matchedProductId
            ? existingById.get(row.matchedProductId)
            : undefined;
        const matchedByBarcode = row.barcode
          ? existingByBarcode.get(row.barcode.trim())
          : undefined;
        const existing = matchedById ?? matchedByBarcode;

        if (existing) {
          if (duplicatePolicy === "skip") {
            skippedCount += 1;
            continue;
          }
          updatesByProductId.set(existing.id, {
            productId: existing.id,
            existingBarcode: existing.barcode,
            row,
          });
        } else if (row.barcode) {
          newWithBarcode.push(row);
        } else {
          newWithoutBarcode.push(row);
        }
      }

      const movementsToInsert: Array<{
        storeId: string;
        productId: number;
        movementType: "initial" | "manual_entry";
        quantityDelta: number;
        stockAfter: number;
        unitCostNet: number;
        referenceType: string;
        referenceId: number;
        note: string;
      }> = [];

      // 1. BULK UPSERT (INSERT ... ON CONFLICT (store_id, barcode) DO UPDATE) en lotes de 250
      for (let i = 0; i < newWithBarcode.length; i += SQL_CHUNK_SIZE) {
        const chunk = newWithBarcode.slice(i, i + SQL_CHUNK_SIZE);
        const insertedChunk = await tx
          .insert(products)
          .values(
            chunk.map((row) => ({
              storeId: store.id,
              barcode: row.barcode,
              name: row.name,
              department: row.department,
              familyGroup: row.familyGroup,
              costNet: row.costNet,
              salePriceGross: row.salePriceGross,
              pricingMode: row.pricingMode,
              targetMarginPercent: row.targetMarginPercent,
              stock: row.unlimitedStock ? 0 : row.stock,
              minStock: row.unlimitedStock ? 0 : row.minStock,
              unlimitedStock: row.unlimitedStock,
              isBulk: row.isBulk,
              ignorePriceAlert: row.ignorePriceAlert,
              metadata: row.metadata ?? {},
              isActive: true,
            }))
          )
          .onConflictDoUpdate({
            target: [products.storeId, products.barcode],
            set: {
              name: sql`excluded.name`,
              department: sql`COALESCE(excluded.department, ${products.department})`,
              familyGroup: sql`COALESCE(excluded.family_group, ${products.familyGroup})`,
              costNet: sql`excluded.cost_net`,
              salePriceGross: sql`excluded.sale_price_gross`,
              unlimitedStock: sql`excluded.unlimited_stock`,
              isBulk: sql`excluded.is_bulk`,
              ignorePriceAlert: sql`excluded.ignore_price_alert OR ${products.ignorePriceAlert}`,
              minStock: sql`CASE WHEN excluded.unlimited_stock THEN 0 ELSE ${products.minStock} END`,
              isActive: true,
              stock:
                duplicatePolicy === "update_add_stock"
                  ? sql`CASE WHEN excluded.unlimited_stock THEN 0 ELSE ${products.stock} + excluded.stock END`
                  : sql`${products.stock}`,
              updatedAt: sql`now()`,
            },
          })
          .returning({
            id: products.id,
            stock: products.stock,
            costNet: products.costNet,
            barcode: products.barcode,
            unlimitedStock: products.unlimitedStock,
          });

        for (const inserted of insertedChunk) {
          if (inserted.barcode) {
            existingByBarcode.set(inserted.barcode.trim(), {
              id: inserted.id,
              stock: inserted.stock,
              barcode: inserted.barcode,
            });
          }
          if (!inserted.unlimitedStock && inserted.stock > 0) {
            movementsToInsert.push({
              storeId: store.id,
              productId: inserted.id,
              movementType: "initial",
              quantityDelta: inserted.stock,
              stockAfter: inserted.stock,
              unitCostNet: inserted.costNet,
              referenceType: "excel_import",
              referenceId: inserted.id,
              note: "Importación masiva Excel / CSV",
            });
          }
        }
        createdCount += insertedChunk.length;
      }

      // 2. BULK INSERT para productos nuevos sin código de barras (granel / perecibles) en lotes de 250
      for (let i = 0; i < newWithoutBarcode.length; i += SQL_CHUNK_SIZE) {
        const chunk = newWithoutBarcode.slice(i, i + SQL_CHUNK_SIZE);
        const insertedChunk = await tx
          .insert(products)
          .values(
            chunk.map((row) => ({
              storeId: store.id,
              barcode: null,
              name: row.name,
              department: row.department,
              familyGroup: row.familyGroup,
              costNet: row.costNet,
              salePriceGross: row.salePriceGross,
              pricingMode: row.pricingMode,
              targetMarginPercent: row.targetMarginPercent,
              stock: row.unlimitedStock ? 0 : row.stock,
              minStock: row.unlimitedStock ? 0 : row.minStock,
              unlimitedStock: row.unlimitedStock,
              isBulk: row.isBulk,
              ignorePriceAlert: row.ignorePriceAlert,
              metadata: row.metadata ?? {},
              isActive: true,
            }))
          )
          .returning({
            id: products.id,
            stock: products.stock,
            costNet: products.costNet,
            unlimitedStock: products.unlimitedStock,
          });

        for (const inserted of insertedChunk) {
          if (!inserted.unlimitedStock && inserted.stock > 0) {
            movementsToInsert.push({
              storeId: store.id,
              productId: inserted.id,
              movementType: "initial",
              quantityDelta: inserted.stock,
              stockAfter: inserted.stock,
              unitCostNet: inserted.costNet,
              referenceType: "excel_import",
              referenceId: inserted.id,
              note: "Importación masiva Excel / CSV",
            });
          }
        }
        createdCount += insertedChunk.length;
      }

      // 3. BULK UPDATE para productos existentes cruzados (ordenados por product_id ASC para evitar deadlocks)
      const updatesToApply = Array.from(updatesByProductId.values()).sort(
        (a, b) => a.productId - b.productId
      );

      for (let i = 0; i < updatesToApply.length; i += SQL_CHUNK_SIZE) {
        const chunk = updatesToApply.slice(i, i + SQL_CHUNK_SIZE);
        const valueTuples = chunk.map(({ productId, existingBarcode, row }) => {
          const addStock =
            !row.unlimitedStock &&
            duplicatePolicy === "update_add_stock" &&
            row.stock > 0
              ? row.stock
              : 0;
          const canAssignBarcode =
            !existingBarcode &&
            row.barcode !== null &&
            !existingByBarcode.has(row.barcode.trim());
          const nextBarcode = canAssignBarcode ? row.barcode : null;
          if (canAssignBarcode && nextBarcode) {
            existingByBarcode.set(nextBarcode.trim(), {
              id: productId,
              stock: addStock,
              barcode: nextBarcode,
            });
          }

          return sql`(${productId}::bigint, ${row.name}::text, ${row.department}::text, ${row.familyGroup}::text, ${nextBarcode}::text, ${row.costNet}::int, ${row.salePriceGross}::int, ${row.unlimitedStock}::boolean, ${row.isBulk}::boolean, ${row.ignorePriceAlert}::boolean, ${addStock}::int)`;
        });

        const updatedRes = await tx.execute<{
          id: string | number;
          stock: number;
          cost_net: number;
          add_stock: number;
        }>(sql`
          UPDATE products AS p
          SET
            name = v.name,
            department = COALESCE(v.department, p.department),
            family_group = COALESCE(v.family_group, p.family_group),
            barcode = COALESCE(p.barcode, v.new_barcode),
            cost_net = v.cost_net,
            sale_price_gross = v.sale_price_gross,
            unlimited_stock = v.unlimited_stock,
            is_bulk = v.is_bulk,
            ignore_price_alert = v.ignore_price_alert OR p.ignore_price_alert,
            min_stock = CASE WHEN v.unlimited_stock THEN 0 ELSE p.min_stock END,
            is_active = true,
            stock = CASE
              WHEN v.unlimited_stock THEN 0
              WHEN v.add_stock > 0 THEN p.stock + v.add_stock
              ELSE p.stock
            END,
            updated_at = now()
          FROM (VALUES ${sql.join(valueTuples, sql`, `)}) AS v(
            id,
            name,
            department,
            family_group,
            new_barcode,
            cost_net,
            sale_price_gross,
            unlimited_stock,
            is_bulk,
            ignore_price_alert,
            add_stock
          )
          WHERE p.id = v.id
            AND p.store_id = ${store.id}::uuid
          RETURNING p.id, p.stock, p.cost_net, v.add_stock
        `);

        for (const row of updatedRes.rows) {
          const addStock = Number(row.add_stock);
          if (addStock > 0) {
            const pid = Number(row.id);
            movementsToInsert.push({
              storeId: store.id,
              productId: pid,
              movementType: "manual_entry",
              quantityDelta: addStock,
              stockAfter: Number(row.stock),
              unitCostNet: Number(row.cost_net),
              referenceType: "excel_import",
              referenceId: pid,
              note: "Stock sumado desde importación masiva Excel / CSV",
            });
          }
        }
        updatedCount += updatedRes.rows.length;
      }

      // 4. BULK INSERT de movimientos Kardex en lotes de 250
      for (let i = 0; i < movementsToInsert.length; i += SQL_CHUNK_SIZE) {
        await tx
          .insert(stockMovements)
          .values(movementsToInsert.slice(i, i + SQL_CHUNK_SIZE));
      }

      return { createdCount, updatedCount, skippedCount };
    });

    revalidatePath("/inventario");
    revalidatePath("/caja");
    return { ok: true, data: result };
  } catch (err) {
    if (err instanceof FeatureDisabledError) {
      return { ok: false, error: "MODULE_DISABLED" };
    }
    console.error("[importCatalogProductsAction] Error:", err);
    return {
      ok: false,
      error:
        "No fue posible importar los productos en Neon. No se realizaron cambios parciales.",
    };
  }
}

/**
 * Guarda en lote los nombres estandarizados aprobados por el usuario
 * dentro de una única transacción atómica en Neon Postgres (ordenados por id ASC).
 */
export async function bulkRenameProductsAction(
  input: BulkRenameProductsInput
): Promise<ActionResult<{ updatedCount: number }>> {
  const parsed = bulkRenameProductsSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error:
        parsed.error.issues[0]?.message ??
        "Datos inválidos al guardar nombres estandarizados.",
    };
  }

  try {
    const tenant = await requireTenant();
    requireFeature(tenant, "aiCatalogTools");
    const { store } = tenant;
    const ordered = [...parsed.data.updates].sort((a, b) => a.id - b.id);

    const updatedCount = await db.transaction(async (tx) => {
      let count = 0;
      for (const item of ordered) {
        const res = await tx
          .update(products)
          .set({
            name: item.name,
            ...(item.familyGroup !== undefined
              ? { familyGroup: item.familyGroup }
              : {}),
            updatedAt: sql`now()`,
          })
          .where(and(eq(products.id, item.id), eq(products.storeId, store.id)))
          .returning({ id: products.id });

        if (res.length > 0) {
          count += 1;
        }
      }
      return count;
    });

    revalidatePath("/inventario");
    revalidatePath("/caja");
    return { ok: true, data: { updatedCount } };
  } catch (err) {
    if (err instanceof FeatureDisabledError) {
      return { ok: false, error: "MODULE_DISABLED" };
    }
    console.error("[bulkRenameProductsAction] Error:", err);
    return {
      ok: false,
      error:
        "No fue posible guardar los nombres estandarizados. Verifica tu conexión.",
    };
  }
}

export interface DeleteInventoryResult {
  deletedIds: number[];
  deactivatedIds: number[];
  totalAffected: number;
}

async function applyAccountingSafeDelete(
  storeId: string,
  targetIds: number[]
): Promise<DeleteInventoryResult> {
  if (targetIds.length === 0) {
    return { deletedIds: [], deactivatedIds: [], totalAffected: 0 };
  }

  return db.transaction(async (tx) => {
    const ownedRows = await tx
      .select({ id: products.id })
      .from(products)
      .where(
        and(eq(products.storeId, storeId), inArray(products.id, targetIds))
      );

    const ownedIds = ownedRows.map((r) => r.id).sort((a, b) => a - b);
    if (ownedIds.length === 0) {
      return { deletedIds: [], deactivatedIds: [], totalAffected: 0 };
    }

    // Verificar integridad contable: productos con ventas, movimientos de Kardex o facturas
    const [withSales, withMovements, withInvoices] = await Promise.all([
      tx
        .selectDistinct({ productId: saleItems.productId })
        .from(saleItems)
        .where(inArray(saleItems.productId, ownedIds)),
      tx
        .selectDistinct({ productId: stockMovements.productId })
        .from(stockMovements)
        .where(
          and(
            eq(stockMovements.storeId, storeId),
            inArray(stockMovements.productId, ownedIds)
          )
        ),
      tx
        .selectDistinct({ productId: supplierInvoiceItems.productId })
        .from(supplierInvoiceItems)
        .where(inArray(supplierInvoiceItems.productId, ownedIds)),
    ]);

    const protectedSet = new Set<number>([
      ...withSales
        .map((r) => r.productId)
        .filter((id): id is number => id !== null),
      ...withMovements.map((r) => r.productId),
      ...withInvoices.map((r) => r.productId),
    ]);

    const toDeactivate = ownedIds.filter((id) => protectedSet.has(id));
    const toHardDelete = ownedIds.filter((id) => !protectedSet.has(id));

    if (toDeactivate.length > 0) {
      // Soft-delete: quita el producto de /caja y de /inventario activo,
      // libera su código de barras para futuras altas y preserva 100% del historial de /ventas
      await tx
        .update(products)
        .set({
          isActive: false,
          barcode: null,
          updatedAt: sql`now()`,
        })
        .where(
          and(eq(products.storeId, storeId), inArray(products.id, toDeactivate))
        );
    }

    if (toHardDelete.length > 0) {
      await tx
        .delete(products)
        .where(
          and(eq(products.storeId, storeId), inArray(products.id, toHardDelete))
        );
    }

    return {
      deletedIds: toHardDelete,
      deactivatedIds: toDeactivate,
      totalAffected: toHardDelete.length + toDeactivate.length,
    };
  });
}

/**
 * Elimina uno o varios productos respetando la integridad contable:
 * - Si tiene ventas, movimientos o facturas -> is_active = false (preserva /ventas).
 * - Si no tiene historial -> DELETE definitivo en Neon.
 */
export async function deleteProductsAction(
  input: DeleteProductsInput
): Promise<ActionResult<DeleteInventoryResult>> {
  const parsed = deleteProductsSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error:
        parsed.error.issues[0]?.message ??
        "Selección de productos inválida para eliminar.",
    };
  }

  try {
    const store = await getActiveStore();
    const res = await applyAccountingSafeDelete(
      store.id,
      parsed.data.productIds
    );
    revalidatePath("/inventario");
    revalidatePath("/caja");
    return { ok: true, data: res };
  } catch (err) {
    console.error("[deleteProductsAction] Error:", err);
    return {
      ok: false,
      error:
        "No fue posible eliminar los productos. Verifica tu conexión a internet.",
    };
  }
}

/**
 * Vacía el inventario activo completo de la tienda tras doble confirmación reforzada ('VACIAR').
 * Productos con historial quedan inactivos (is_active = false); sin historial se borran.
 */
export async function clearStoreInventoryAction(
  input: ClearStoreInventoryInput
): Promise<ActionResult<DeleteInventoryResult>> {
  const parsed = clearStoreInventorySchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error:
        parsed.error.issues[0]?.message ??
        "Debes escribir exactamente VACIAR para confirmar.",
    };
  }

  try {
    const store = await getActiveStore();
    const activeRows = await db
      .select({ id: products.id })
      .from(products)
      .where(and(eq(products.storeId, store.id), eq(products.isActive, true)));

    const res = await applyAccountingSafeDelete(
      store.id,
      activeRows.map((r) => r.id)
    );
    revalidatePath("/inventario");
    revalidatePath("/caja");
    return { ok: true, data: res };
  } catch (err) {
    console.error("[clearStoreInventoryAction] Error:", err);
    return {
      ok: false,
      error:
        "No fue posible vaciar el inventario. Verifica tu conexión a internet.",
    };
  }
}

/**
 * Actualiza en lote múltiples precios individuales (Lista Rápida de Precios Granel / Perecibles)
 * dentro de una única transacción atómica en Neon Postgres (ordenados por id ASC).
 */
export async function bulkUpdateQuickPricesAction(
  input: BulkUpdateQuickPricesInput
): Promise<ActionResult<{ updatedCount: number }>> {
  const parsed = bulkUpdateQuickPricesSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error:
        parsed.error.issues[0]?.message ??
        "Datos inválidos en la lista rápida de precios.",
    };
  }

  try {
    const tenant = await requireTenant();
    requireFeature(tenant, "perishablesQuickList");
    const { store } = tenant;
    const ordered = [...parsed.data.updates].sort((a, b) => a.id - b.id);

    const updatedCount = await db.transaction(async (tx) => {
      let count = 0;
      for (const item of ordered) {
        const res = await tx
          .update(products)
          .set({
            salePriceGross: item.salePriceGross,
            ...(typeof item.isBulk === "boolean"
              ? { isBulk: item.isBulk }
              : {}),
            updatedAt: sql`now()`,
          })
          .where(and(eq(products.id, item.id), eq(products.storeId, store.id)))
          .returning({ id: products.id });

        if (res.length > 0) {
          count += 1;
        }
      }
      return count;
    });

    revalidatePath("/inventario");
    revalidatePath("/caja");
    return { ok: true, data: { updatedCount } };
  } catch (err) {
    if (err instanceof FeatureDisabledError) {
      return { ok: false, error: "MODULE_DISABLED" };
    }
    console.error("[bulkUpdateQuickPricesAction] Error:", err);
    return {
      ok: false,
      error:
        "No fue posible guardar los precios en Neon. Verifica tu conexión.",
    };
  }
}

/**
 * Marca o desmarca ignore_price_alert en un grupo de productos (familia) para
 * silenciar alertas de nivelación de precios cuando la diferencia sea intencional.
 */
export async function setFamilyPriceAlertIgnoredAction(
  input: SetFamilyPriceAlertIgnoredInput
): Promise<ActionResult<{ updatedCount: number }>> {
  const parsed = setFamilyPriceAlertIgnoredSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error:
        parsed.error.issues[0]?.message ??
        "Datos inválidos al ignorar alerta de familia.",
    };
  }

  try {
    const tenant = await requireTenant();
    requireFeature(tenant, "familyPriceAlerts");
    const { store } = tenant;
    const uniqueIds = Array.from(new Set(parsed.data.productIds)).sort(
      (a, b) => a - b
    );

    const updated = await db
      .update(products)
      .set({
        ignorePriceAlert: parsed.data.ignore,
        updatedAt: sql`now()`,
      })
      .where(
        and(eq(products.storeId, store.id), inArray(products.id, uniqueIds))
      )
      .returning({ id: products.id });

    revalidatePath("/inventario");
    return { ok: true, data: { updatedCount: updated.length } };
  } catch (err) {
    if (err instanceof FeatureDisabledError) {
      return { ok: false, error: "MODULE_DISABLED" };
    }
    console.error("[setFamilyPriceAlertIgnoredAction] Error:", err);
    return {
      ok: false,
      error: "No fue posible ignorar la alerta de precio en Neon.",
    };
  }
}

/**
 * Alterna con 1 clic el modo de venta Por Kilo (is_bulk = true) vs Por Unidad Entera
 * (is_bulk = false) directamente desde la tabla de /inventario.
 */
export async function toggleProductBulkModeAction(
  input: ToggleProductBulkModeInput
): Promise<ActionResult<LocalProduct>> {
  const parsed = toggleProductBulkModeSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: "Datos inválidos al cambiar modo de venta.",
    };
  }

  try {
    const tenant = await requireTenant();
    requireFeature(tenant, "bulkWeight");
    const { store } = tenant;
    const { id, isBulk } = parsed.data;

    const [updated] = await db
      .update(products)
      .set({
        isBulk,
        ...(isBulk ? { unlimitedStock: true, minStock: 0 } : {}),
        updatedAt: sql`now()`,
      })
      .where(and(eq(products.id, id), eq(products.storeId, store.id)))
      .returning();

    if (!updated) {
      return { ok: false, error: "Producto no encontrado en tu almacén." };
    }

    revalidatePath("/inventario");
    revalidatePath("/caja");
    return { ok: true, data: serializeProduct(updated) };
  } catch (err) {
    if (err instanceof FeatureDisabledError) {
      return { ok: false, error: "MODULE_DISABLED" };
    }
    console.error("[toggleProductBulkModeAction] Error:", err);
    return {
      ok: false,
      error: "No fue posible cambiar el modo de venta en Neon.",
    };
  }
}
