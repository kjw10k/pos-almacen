import { and, eq, inArray, sql } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import {
  creditCustomers,
  creditTransactions,
  products,
  saleItems,
  sales,
  stockMovements,
} from "@/db/schema";
import { getActiveStore, StoreAuthError } from "@/db/store";
import type { SaleConflictItem } from "@/lib/offline/db";
import { syncSalePayloadSchema } from "@/lib/validations";

export const dynamic = "force-dynamic";

class InsufficientStockConflictError extends Error {
  public readonly conflicts: SaleConflictItem[];

  constructor(conflicts: SaleConflictItem[]) {
    super(
      "Stock insuficiente en Neon Postgres para completar la sincronización de esta venta."
    );
    this.name = "InsufficientStockConflictError";
    this.conflicts = conflicts;
  }
}

function isUniqueViolation(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const maybePg = err as { code?: string; cause?: { code?: string } };
  return maybePg.code === "23505" || maybePg.cause?.code === "23505";
}

export async function POST(request: NextRequest) {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: "JSON inválido en solicitud de sincronización" },
      { status: 400 }
    );
  }

  const parsed = syncSalePayloadSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Datos de venta inválidos",
        details: parsed.error.issues.map((i) => ({
          path: i.path.join("."),
          message: i.message,
        })),
      },
      { status: 400 }
    );
  }

  const payload = parsed.data;

  try {
    const store = await getActiveStore();

    const result = await db.transaction(async (tx) => {
      // 1. Verificación de idempotencia por (store_id, client_sale_id)
      const [existingSale] = await tx
        .select({
          id: sales.id,
          syncedAt: sales.syncedAt,
        })
        .from(sales)
        .where(
          and(
            eq(sales.storeId, store.id),
            eq(sales.clientSaleId, payload.clientSaleId)
          )
        )
        .limit(1);

      if (existingSale) {
        return {
          status: "already_synced" as const,
          serverSaleId: existingSale.id,
          syncedAt: existingSale.syncedAt.toISOString(),
        };
      }

      // 2. Agrupar cantidades por product_id y ordenar ASC para prevenir deadlocks
      const qtyByProduct = new Map<
        number,
        { qty: number; fallbackName: string; unitCostNet: number }
      >();

      for (const item of payload.items) {
        const current = qtyByProduct.get(item.productId);
        if (current) {
          current.qty += item.quantity;
        } else {
          qtyByProduct.set(item.productId, {
            qty: item.quantity,
            fallbackName: item.productNameSnapshot,
            unitCostNet: item.unitCostNetSnapshot,
          });
        }
      }

      const orderedProductIds = Array.from(qtyByProduct.keys()).sort(
        (a, b) => a - b
      );

      // 3. Consultar productos involucrados y descontar stock atómicamente solo si unlimited_stock = false
      const targetRows = await tx
        .select({
          id: products.id,
          name: products.name,
          department: products.department,
          stock: products.stock,
          unlimitedStock: products.unlimitedStock,
          isBulk: products.isBulk,
        })
        .from(products)
        .where(
          and(
            eq(products.storeId, store.id),
            inArray(products.id, orderedProductIds)
          )
        );

      const targetMap = new Map(targetRows.map((p) => [p.id, p]));
      const stockAfterByProduct = new Map<number, number>();
      const trackedStockMovements: Array<{
        productId: number;
        stockDelta: number;
        stockAfter: number;
        unitCostNet: number;
      }> = [];
      const failedProductIds: number[] = [];

      for (const productId of orderedProductIds) {
        const entry = qtyByProduct.get(productId);
        if (!entry) continue;

        const targetProd = targetMap.get(productId);
        if (!targetProd) {
          failedProductIds.push(productId);
          continue;
        }

        // Productos con Stock Ilimitado (perecibles / granel): nunca bloquean ni descuentan stock
        if (targetProd.unlimitedStock) {
          continue;
        }

        const stockDelta = targetProd.isBulk
          ? Math.max(1, Math.round(entry.qty))
          : Math.round(entry.qty);

        const updatedRows = await tx
          .update(products)
          .set({
            stock: sql`${products.stock} - ${stockDelta}`,
            updatedAt: sql`now()`,
          })
          .where(
            and(
              eq(products.id, productId),
              eq(products.storeId, store.id),
              sql`${products.stock} >= ${stockDelta}`
            )
          )
          .returning({
            id: products.id,
            stock: products.stock,
          });

        if (updatedRows.length === 0) {
          failedProductIds.push(productId);
        } else {
          stockAfterByProduct.set(productId, updatedRows[0].stock);
          trackedStockMovements.push({
            productId,
            stockDelta,
            stockAfter: updatedRows[0].stock,
            unitCostNet: entry.unitCostNet,
          });
        }
      }

      if (failedProductIds.length > 0) {
        // Inspeccionar stock real en servidor para informar al cajero el conflicto exacto
        const serverProducts = await tx
          .select({
            id: products.id,
            name: products.name,
            stock: products.stock,
          })
          .from(products)
          .where(
            and(
              eq(products.storeId, store.id),
              inArray(products.id, orderedProductIds)
            )
          );

        const serverMap = new Map(serverProducts.map((p) => [p.id, p]));
        const conflicts: SaleConflictItem[] = [];

        for (const productId of orderedProductIds) {
          const entry = qtyByProduct.get(productId);
          if (!entry) continue;

          if (failedProductIds.includes(productId)) {
            const serverRow = serverMap.get(productId);
            conflicts.push({
              productId,
              productName: serverRow?.name ?? entry.fallbackName,
              requestedQty: entry.qty,
              availableStock: serverRow?.stock ?? 0,
            });
          }
        }

        // Lanza error para disparar ROLLBACK automático de toda la transacción
        throw new InsufficientStockConflictError(conflicts);
      }

      // 3b. Si es venta Fiada, asegurar existencia del cliente (soporta creación 100% offline por UUID)
      let resolvedCreditCustomerId: string | null = null;
      if (payload.paymentMethod === "credit" && payload.creditCustomerId) {
        const [existingCustomer] = await tx
          .select({ id: creditCustomers.id })
          .from(creditCustomers)
          .where(
            and(
              eq(creditCustomers.id, payload.creditCustomerId),
              eq(creditCustomers.storeId, store.id)
            )
          )
          .limit(1);

        if (existingCustomer) {
          resolvedCreditCustomerId = existingCustomer.id;
        } else {
          const [createdCustomer] = await tx
            .insert(creditCustomers)
            .values({
              id: payload.creditCustomerId,
              storeId: store.id,
              name: payload.creditCustomerNameSnapshot || "Cliente Fiado",
              phone: payload.creditCustomerPhoneSnapshot ?? null,
              notes: payload.creditCustomerNotesSnapshot ?? null,
              creditLimit: 0,
              currentBalance: 0,
              isActive: true,
            })
            .returning({ id: creditCustomers.id });
          resolvedCreditCustomerId = createdCustomer.id;
        }
      }

      // 4. Insertar cabecera de venta
      const [insertedSale] = await tx
        .insert(sales)
        .values({
          storeId: store.id,
          clientSaleId: payload.clientSaleId,
          netAmount: payload.netAmount,
          taxAmount: payload.taxAmount,
          totalAmount: payload.totalAmount,
          taxRate: payload.taxRate,
          paymentMethod: payload.paymentMethod,
          cardType: payload.cardType,
          cashAmount: payload.cashAmount,
          cardAmount: payload.cardAmount,
          creditAmount: payload.creditAmount,
          creditCustomerId: resolvedCreditCustomerId,
          cashReceived: payload.cashReceived,
          changeGiven: payload.changeGiven,
          status: "completed",
          soldAt: new Date(payload.soldAt),
          syncedAt: new Date(),
        })
        .returning({
          id: sales.id,
          syncedAt: sales.syncedAt,
        });

      // 5. Insertar detalle histórico de venta (sale_items) incluyendo costo neto y departamento histórico
      await tx.insert(saleItems).values(
        payload.items.map((item) => ({
          saleId: insertedSale.id,
          productId: item.productId,
          productNameSnapshot: item.productNameSnapshot,
          barcodeSnapshot: item.barcodeSnapshot,
          departmentSnapshot:
            item.departmentSnapshot ??
            targetMap.get(item.productId)?.department ??
            null,
          unitCostNetSnapshot: item.unitCostNetSnapshot,
          unitPriceGross: item.unitPriceGross,
          quantity: item.quantity.toFixed(3),
          lineTotalGross: item.lineTotalGross,
        }))
      );

      // 5b. Si es venta Fiada, sumar la deuda al cliente y registrar movimiento 'charge' en credit_transactions
      if (
        payload.paymentMethod === "credit" &&
        resolvedCreditCustomerId &&
        payload.creditAmount > 0
      ) {
        await tx
          .update(creditCustomers)
          .set({
            currentBalance: sql`${creditCustomers.currentBalance} + ${payload.creditAmount}`,
            updatedAt: sql`now()`,
          })
          .where(
            and(
              eq(creditCustomers.id, resolvedCreditCustomerId),
              eq(creditCustomers.storeId, store.id)
            )
          );

        await tx.insert(creditTransactions).values({
          storeId: store.id,
          customerId: resolvedCreditCustomerId,
          type: "charge",
          amount: payload.creditAmount,
          paymentMethod: null,
          cardType: null,
          saleId: insertedSale.id,
          note: `Compra fiada POS #${insertedSale.id}`,
          createdAt: new Date(payload.soldAt),
        });
      }

      // 6. Registrar movimientos inmutables en Kardex (solo para productos con stock controlado)
      if (trackedStockMovements.length > 0) {
        await tx.insert(stockMovements).values(
          trackedStockMovements.map((mov) => ({
            storeId: store.id,
            productId: mov.productId,
            movementType: "sale" as const,
            quantityDelta: -mov.stockDelta,
            stockAfter: mov.stockAfter,
            unitCostNet: mov.unitCostNet,
            referenceType: "sale",
            referenceId: insertedSale.id,
            note: `Venta POS #${insertedSale.id}`,
          }))
        );
      }

      return {
        status: "synced" as const,
        serverSaleId: insertedSale.id,
        syncedAt: insertedSale.syncedAt.toISOString(),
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
    if (err instanceof InsufficientStockConflictError) {
      return NextResponse.json(
        {
          error: err.message,
          code: "INSUFFICIENT_STOCK",
          conflicts: err.conflicts,
        },
        {
          status: 409,
          headers: { "Cache-Control": "no-store" },
        }
      );
    }

    // Condición de carrera simultánea sobre client_sale_id -> resolver idempotentemente
    if (isUniqueViolation(err)) {
      try {
        const store = await getActiveStore();
        const [existing] = await db
          .select({ id: sales.id, syncedAt: sales.syncedAt })
          .from(sales)
          .where(
            and(
              eq(sales.storeId, store.id),
              eq(sales.clientSaleId, payload.clientSaleId)
            )
          )
          .limit(1);

        if (existing) {
          return NextResponse.json(
            {
              status: "already_synced",
              serverSaleId: existing.id,
              syncedAt: existing.syncedAt.toISOString(),
            },
            { status: 200 }
          );
        }
      } catch {
        // Fall through to 500
      }
    }

    console.error("[POST /api/sync/sales] Error:", err);
    return NextResponse.json(
      { error: "Error interno sincronizando la venta con Neon Postgres." },
      { status: 500 }
    );
  }
}
