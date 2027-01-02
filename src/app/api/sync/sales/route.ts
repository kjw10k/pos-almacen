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
import { getActiveStore } from "@/db/store";
import type { SaleConflictItem } from "@/lib/offline/db";
import {
  normalizeSaleItemType,
  SALE_ITEM_DEFAULT_DEPARTMENTS,
} from "@/lib/sale-item-types";
import {
  FeatureDisabledError,
  featureDisabledResponse,
  requireFeature,
  requireTenant,
  StoreAuthError,
} from "@/lib/tenant";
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

function normalizeLookupText(value: string | null | undefined): string {
  if (!value) return "";
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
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
    const tenant = await requireTenant();
    const { store } = tenant;

    if (payload.paymentMethod === "credit") {
      requireFeature(tenant, "fiados");
    }

    if (
      payload.items.some(
        (item) =>
          item.productId === null ||
          (item.itemType !== undefined && item.itemType !== "CATALOG")
      )
    ) {
      requireFeature(tenant, "commonProducts");
    }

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

      // 2. Resolver cada ítem contra Neon:
      //    - Ítems de Producto Común (productId === null): no consultan catálogo ni descuentan stock
      //    - Primero por product_id dentro del store_id activo
      //    - Fallback por código de barras o nombre si el product_id cambió tras una
      //      reimportación CSV, quedó inactivo o ya existe un producto activo con unlimited_stock = true
      const rawProductIds = Array.from(
        new Set(
          payload.items
            .map((i) => i.productId)
            .filter((id): id is number => id !== null)
        )
      ).sort((a, b) => a - b);

      const directRows =
        rawProductIds.length > 0
          ? await tx
              .select({
                id: products.id,
                name: products.name,
                barcode: products.barcode,
                department: products.department,
                stock: products.stock,
                unlimitedStock: products.unlimitedStock,
                isBulk: products.isBulk,
                isActive: products.isActive,
              })
              .from(products)
              .where(
                and(
                  eq(products.storeId, store.id),
                  inArray(products.id, rawProductIds)
                )
              )
          : [];

      const directMap = new Map(directRows.map((p) => [p.id, p]));

      // Verificar si algún ítem requiere resolución por fallback (faltante, inactivo o stock insuficiente sin unlimited_stock)
      const needsFallbackLookup = payload.items.some((item) => {
        if (item.productId === null) return false;
        const direct = directMap.get(item.productId);
        if (!direct) return true;
        if (!direct.isActive) return true;
        if (!direct.unlimitedStock) {
          const reqDelta = direct.isBulk
            ? Math.max(1, Math.round(item.quantity))
            : Math.round(item.quantity);
          if (direct.stock < reqDelta) return true;
        }
        return false;
      });

      type ResolvedProductRow = (typeof directRows)[number];
      const activeByBarcode = new Map<string, ResolvedProductRow>();
      const activeByNormName = new Map<string, ResolvedProductRow>();

      if (needsFallbackLookup) {
        const activeStoreProducts = await tx
          .select({
            id: products.id,
            name: products.name,
            barcode: products.barcode,
            department: products.department,
            stock: products.stock,
            unlimitedStock: products.unlimitedStock,
            isBulk: products.isBulk,
            isActive: products.isActive,
          })
          .from(products)
          .where(
            and(eq(products.storeId, store.id), eq(products.isActive, true))
          );

        const preferCandidate = (
          prev: ResolvedProductRow | undefined,
          next: ResolvedProductRow
        ): ResolvedProductRow => {
          if (!prev) return next;
          // Priorizar siempre el producto con unlimited_stock = true; luego mayor stock y mayor id
          if (next.unlimitedStock !== prev.unlimitedStock) {
            return next.unlimitedStock ? next : prev;
          }
          if (next.stock !== prev.stock) {
            return next.stock > prev.stock ? next : prev;
          }
          return next.id > prev.id ? next : prev;
        };

        for (const p of activeStoreProducts) {
          const bcKey = normalizeLookupText(p.barcode);
          if (bcKey) {
            activeByBarcode.set(bcKey, preferCandidate(activeByBarcode.get(bcKey), p));
          }
          const nameKey = normalizeLookupText(p.name);
          if (nameKey) {
            activeByNormName.set(
              nameKey,
              preferCandidate(activeByNormName.get(nameKey), p)
            );
          }
        }
      }

      const resolvedItemsWithProduct: Array<{
        item: (typeof payload.items)[number];
        resolvedProductId: number | null;
        resolvedProduct: ResolvedProductRow | undefined;
      }> = [];

      const targetMap = new Map<number, ResolvedProductRow>();

      for (const item of payload.items) {
        if (item.productId === null) {
          resolvedItemsWithProduct.push({
            item,
            resolvedProductId: null,
            resolvedProduct: undefined,
          });
          continue;
        }

        const direct = directMap.get(item.productId);
        let chosen: ResolvedProductRow | undefined = direct;

        const directHasEnough =
          direct &&
          direct.isActive &&
          (direct.unlimitedStock ||
            direct.stock >=
              (direct.isBulk
                ? Math.max(1, Math.round(item.quantity))
                : Math.round(item.quantity)));

        if (!directHasEnough && needsFallbackLookup) {
          const bcKey = normalizeLookupText(item.barcodeSnapshot);
          const nameKey = normalizeLookupText(item.productNameSnapshot);
          const byBarcode = bcKey ? activeByBarcode.get(bcKey) : undefined;
          const byName = nameKey ? activeByNormName.get(nameKey) : undefined;
          const fallback = byBarcode ?? byName;

          if (fallback) {
            if (
              !direct ||
              !direct.isActive ||
              fallback.unlimitedStock ||
              fallback.stock > direct.stock
            ) {
              chosen = fallback;
            }
          }
        }

        const resolvedId = chosen ? chosen.id : item.productId;
        if (chosen) {
          targetMap.set(resolvedId, chosen);
        }

        resolvedItemsWithProduct.push({
          item,
          resolvedProductId: resolvedId,
          resolvedProduct: chosen,
        });
      }

      // 3. Agrupar cantidades por resolvedProductId y ordenar ASC para prevenir deadlocks
      const qtyByProduct = new Map<
        number,
        { qty: number; fallbackName: string; unitCostNet: number }
      >();

      for (const entry of resolvedItemsWithProduct) {
        if (entry.resolvedProductId === null) continue;
        const current = qtyByProduct.get(entry.resolvedProductId);
        if (current) {
          current.qty += entry.item.quantity;
        } else {
          qtyByProduct.set(entry.resolvedProductId, {
            qty: entry.item.quantity,
            fallbackName: entry.item.productNameSnapshot,
            unitCostNet: entry.item.unitCostNetSnapshot ?? 0,
          });
        }
      }

      const orderedProductIds = Array.from(qtyByProduct.keys()).sort(
        (a, b) => a - b
      );

      // 3a. Descontar stock atómicamente SOLO si unlimited_stock = false.
      //     Si unlimited_stock = true en Neon, NUNCA validar ni tocar products.stock.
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
              eq(products.unlimitedStock, false),
              sql`${products.stock} >= ${stockDelta}`
            )
          )
          .returning({
            id: products.id,
            stock: products.stock,
          });

        if (updatedRows.length === 0) {
          // Doble verificación por si pasó a unlimited_stock = true concurrentemente
          const [rechecked] = await tx
            .select({ unlimitedStock: products.unlimitedStock })
            .from(products)
            .where(
              and(eq(products.id, productId), eq(products.storeId, store.id))
            )
            .limit(1);

          if (rechecked?.unlimitedStock) {
            continue;
          }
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
          metadata: payload.metadata ?? {},
          status: "completed",
          soldAt: new Date(payload.soldAt),
          syncedAt: new Date(),
        })
        .returning({
          id: sales.id,
          syncedAt: sales.syncedAt,
        });

      // 5. Insertar detalle histórico de venta (sale_items) usando el productId resuelto en Neon
      await tx.insert(saleItems).values(
        resolvedItemsWithProduct.map(({ item, resolvedProductId, resolvedProduct }) => {
          const effectiveItemType = normalizeSaleItemType(
            item.itemType,
            resolvedProductId
          );
          const effectiveCostNet =
            effectiveItemType === "CATALOG"
              ? (item.unitCostNetSnapshot ?? 0)
              : effectiveItemType === "AD_HOC"
                ? item.unitCostNetSnapshot
                : null;
          const effectiveDepartment =
            item.departmentSnapshot ??
            resolvedProduct?.department ??
            (effectiveItemType !== "CATALOG"
              ? SALE_ITEM_DEFAULT_DEPARTMENTS[effectiveItemType]
              : null);

          return {
            saleId: insertedSale.id,
            productId: resolvedProductId,
            itemType: effectiveItemType,
            productNameSnapshot: item.productNameSnapshot,
            barcodeSnapshot: item.barcodeSnapshot,
            departmentSnapshot: effectiveDepartment,
            unitCostNetSnapshot: effectiveCostNet,
            unitPriceGross: item.unitPriceGross,
            quantity: item.quantity.toFixed(3),
            lineTotalGross: item.lineTotalGross,
          };
        })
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
    if (err instanceof FeatureDisabledError) {
      return featureDisabledResponse(err);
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
