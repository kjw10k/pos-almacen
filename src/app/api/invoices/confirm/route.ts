import { and, eq, isNull, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import {
  products,
  stockMovements,
  supplierInvoiceItems,
  supplierInvoices,
  supplierProductAliases,
} from "@/db/schema";
import {
  FeatureDisabledError,
  featureDisabledResponse,
  requireFeature,
  requireTenant,
  StoreAuthError,
} from "@/lib/tenant";
import { calculateGrossFromNetCLP } from "@/lib/currency";
import type { ConfirmInvoiceResult } from "@/lib/invoice-types";
import {
  normalizeSupplierRut,
  normalizeSupplierSku,
} from "@/lib/supplier-utils";
import { confirmInvoicePayloadSchema } from "@/lib/validations";

export const dynamic = "force-dynamic";

function getPgErrorCode(err: unknown): string | undefined {
  if (typeof err !== "object" || err === null) return undefined;
  const e = err as { code?: string; cause?: { code?: string } };
  return e.code ?? e.cause?.code;
}

/**
 * Etapa 2 Obligatoria (Human-in-the-Loop):
 * Ejecuta una única transacción atómica en Neon Postgres que:
 * 1) Registra la cabecera de factura (supplier_invoices)
 * 2) Crea los productos nuevos definidos por el dueño
 * 3) Actualiza stock, costo neto, código de barras (si se escaneó) y updated_at de productos existentes (ordenados por product_id ASC)
 * 4) Inserta detalle (supplier_invoice_items) y movimientos Kardex (movement_type = 'invoice_entry')
 * 5) Aprende automáticamente la relación proveedor (RUT + SKU/descripción) -> product_id en supplier_product_aliases
 */
export async function POST(request: NextRequest) {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: "JSON inválido al confirmar la factura." },
      { status: 400 }
    );
  }

  const parsed = confirmInvoicePayloadSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ??
          "Los datos revisados de la factura son inválidos.",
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
    requireFeature(tenant, "aiInvoiceScanner");
    const { store } = tenant;
    const normalizedRut = normalizeSupplierRut(payload.supplierRut);

    // Calcular totales reales CLP enteros desde las líneas validadas por el humano
    const resolveItemLineNet = (item: (typeof payload.items)[number]) => {
      if (item.isBulkKg) {
        if (typeof item.lineTotalNetOverride === "number") {
          return Math.max(0, item.lineTotalNetOverride);
        }
        const kg = item.weightKg && item.weightKg > 0 ? item.weightKg : item.quantity;
        return Math.max(0, Math.round(kg * item.unitCostNet - item.discountNet));
      }
      return Math.max(0, item.quantity * item.unitCostNet - item.discountNet);
    };

    const netTotal = payload.items.reduce(
      (sum, item) => sum + resolveItemLineNet(item),
      0
    );
    const { taxAmount: taxTotal, grossAmount: grossTotal } =
      calculateGrossFromNetCLP(netTotal);

    const noteLabel = payload.folioNumber
      ? `Factura #${payload.folioNumber} — ${payload.supplierName}`
      : `Factura proveedor — ${payload.supplierName}`;

    const summary = await db.transaction(async (tx): Promise<ConfirmInvoiceResult> => {
      // 1. Insertar cabecera de factura confirmada
      const [insertedInvoice] = await tx
        .insert(supplierInvoices)
        .values({
          storeId: store.id,
          supplierName: payload.supplierName,
          supplierRut: payload.supplierRut,
          folioNumber: payload.folioNumber,
          invoiceDate: payload.invoiceDate,
          netTotal,
          taxTotal,
          grossTotal,
          status: "confirmed",
          confirmedAt: new Date(),
        })
        .returning({ id: supplierInvoices.id });

      let createdProductsCount = 0;
      let totalUnitsAdded = 0;

      // 2. Separar ítems de productos nuevos vs existentes
      const existingAgg = new Map<
        number,
        {
          totalQty: number;
          isBulkKg: boolean;
          bulkKgTotal: number;
          latestEffectiveUnitCostNet: number;
          newSalePriceGross?: number;
          newBarcode?: string;
        }
      >();

      const invoiceItemsToInsert: Array<{
        invoiceId: number;
        productId: number;
        rawCode: string | null;
        rawDescription: string;
        quantity: number;
        unitCostNet: number;
        discountNet: number;
        lineTotalNet: number;
      }> = [];

      const aliasesToLearn: Array<{
        supplierSku: string | null;
        supplierDescription: string;
        productId: number;
        unitsPerPack: number;
        unpackToUnits: boolean;
      }> = [];

      const newProductMovements: Array<{
        storeId: string;
        productId: number;
        movementType: "invoice_entry";
        quantityDelta: number;
        stockAfter: number;
        unitCostNet: number;
        referenceType: "supplier_invoice";
        referenceId: number;
        note: string;
      }> = [];

      for (const item of payload.items) {
        const lineTotalNet = resolveItemLineNet(item);
        const isBulkKg = Boolean(item.isBulkKg && item.weightKg && item.weightKg > 0);
        const weightKg = isBulkKg && item.weightKg ? item.weightKg : null;
        const effectiveUnitCostNet =
          isBulkKg && weightKg
            ? Math.max(0, Math.round(lineTotalNet / weightKg))
            : Math.max(0, Math.round(lineTotalNet / item.quantity));
        const recordedQtyInt =
          isBulkKg && weightKg
            ? Math.max(1, Math.round(weightKg))
            : item.quantity;
        totalUnitsAdded += recordedQtyInt;

        if (item.mode === "create_new") {
          const [createdProduct] = await tx
            .insert(products)
            .values({
              storeId: store.id,
              barcode: item.newBarcode,
              name: item.newProductName,
              costNet: effectiveUnitCostNet,
              salePriceGross: item.newSalePriceGross,
              pricingMode: item.newPricingMode,
              targetMarginPercent: item.newTargetMarginPercent,
              stock: isBulkKg ? 0 : item.quantity,
              minStock: isBulkKg ? 0 : item.newMinStock,
              unlimitedStock: isBulkKg,
              isBulk: isBulkKg,
              isActive: true,
            })
            .returning({
              id: products.id,
              stock: products.stock,
            });

          createdProductsCount += 1;

          invoiceItemsToInsert.push({
            invoiceId: insertedInvoice.id,
            productId: createdProduct.id,
            rawCode: item.rawCode,
            rawDescription: item.rawDescription,
            quantity: recordedQtyInt,
            unitCostNet: isBulkKg ? effectiveUnitCostNet : item.unitCostNet,
            discountNet: item.discountNet,
            lineTotalNet,
          });

          aliasesToLearn.push({
            supplierSku: normalizeSupplierSku(item.rawCode),
            supplierDescription: item.rawDescription.trim(),
            productId: createdProduct.id,
            unitsPerPack: isBulkKg ? 1 : Math.max(1, item.unitsPerPack),
            unpackToUnits: isBulkKg ? false : Boolean(item.unpackToUnits),
          });

          newProductMovements.push({
            storeId: store.id,
            productId: createdProduct.id,
            movementType: "invoice_entry",
            quantityDelta: recordedQtyInt,
            stockAfter: createdProduct.stock,
            unitCostNet: effectiveUnitCostNet,
            referenceType: "supplier_invoice",
            referenceId: insertedInvoice.id,
            note: isBulkKg && weightKg
              ? `${noteLabel} (Producto nuevo granel — ${weightKg} kg)`
              : `${noteLabel} (Producto nuevo)`,
          });
        } else {
          const cleanNewBarcode =
            typeof item.newBarcode === "string" && item.newBarcode.trim().length > 0
              ? item.newBarcode.trim()
              : undefined;

          const prev = existingAgg.get(item.productId);
          if (prev) {
            if (isBulkKg && weightKg) {
              prev.isBulkKg = true;
              prev.bulkKgTotal = Math.round((prev.bulkKgTotal + weightKg) * 1000) / 1000;
            } else {
              prev.totalQty += item.quantity;
            }
            prev.latestEffectiveUnitCostNet = effectiveUnitCostNet;
            if (typeof item.newSalePriceGross === "number") {
              prev.newSalePriceGross = item.newSalePriceGross;
            }
            if (cleanNewBarcode) {
              prev.newBarcode = cleanNewBarcode;
            }
          } else {
            existingAgg.set(item.productId, {
              totalQty: isBulkKg ? 0 : item.quantity,
              isBulkKg,
              bulkKgTotal: isBulkKg && weightKg ? weightKg : 0,
              latestEffectiveUnitCostNet: effectiveUnitCostNet,
              ...(typeof item.newSalePriceGross === "number"
                ? { newSalePriceGross: item.newSalePriceGross }
                : {}),
              ...(cleanNewBarcode ? { newBarcode: cleanNewBarcode } : {}),
            });
          }

          invoiceItemsToInsert.push({
            invoiceId: insertedInvoice.id,
            productId: item.productId,
            rawCode: item.rawCode,
            rawDescription: item.rawDescription,
            quantity: recordedQtyInt,
            unitCostNet: isBulkKg ? effectiveUnitCostNet : item.unitCostNet,
            discountNet: item.discountNet,
            lineTotalNet,
          });

          aliasesToLearn.push({
            supplierSku: normalizeSupplierSku(item.rawCode),
            supplierDescription: item.rawDescription.trim(),
            productId: item.productId,
            unitsPerPack: isBulkKg ? 1 : Math.max(1, item.unitsPerPack),
            unpackToUnits: isBulkKg ? false : Boolean(item.unpackToUnits),
          });
        }
      }

      // 3. Actualizar productos existentes ordenados por product_id ASC (previene deadlocks)
      const orderedExistingIds = Array.from(existingAgg.keys()).sort(
        (a, b) => a - b
      );
      const existingMovements: typeof newProductMovements = [];

      for (const productId of orderedExistingIds) {
        const entry = existingAgg.get(productId)!;

        const [updated] = await tx
          .update(products)
          .set({
            ...(entry.isBulkKg
              ? {
                  isBulk: true,
                  unlimitedStock: true,
                  minStock: 0,
                }
              : {
                  stock: sql`${products.stock} + ${entry.totalQty}`,
                }),
            costNet: entry.latestEffectiveUnitCostNet,
            ...(typeof entry.newSalePriceGross === "number"
              ? { salePriceGross: entry.newSalePriceGross }
              : {}),
            ...(entry.newBarcode ? { barcode: entry.newBarcode } : {}),
            isActive: true,
            updatedAt: sql`now()`,
          })
          .where(
            and(eq(products.id, productId), eq(products.storeId, store.id))
          )
          .returning({
            id: products.id,
            stock: products.stock,
          });

        if (!updated) {
          throw new Error(`PRODUCT_NOT_FOUND:${productId}`);
        }

        existingMovements.push({
          storeId: store.id,
          productId: updated.id,
          movementType: "invoice_entry",
          quantityDelta: entry.isBulkKg
            ? Math.max(1, Math.round(entry.bulkKgTotal || 1))
            : entry.totalQty,
          stockAfter: updated.stock,
          unitCostNet: entry.latestEffectiveUnitCostNet,
          referenceType: "supplier_invoice",
          referenceId: insertedInvoice.id,
          note: entry.isBulkKg
            ? `${noteLabel} (${entry.bulkKgTotal} kg granel)`
            : noteLabel,
        });
      }

      // 4. Insertar detalle de factura
      if (invoiceItemsToInsert.length > 0) {
        await tx.insert(supplierInvoiceItems).values(invoiceItemsToInsert);
      }

      // 5. Registrar movimientos Kardex (movement_type = 'invoice_entry')
      const allMovements = [...existingMovements, ...newProductMovements];
      if (allMovements.length > 0) {
        await tx.insert(stockMovements).values(allMovements);
      }

      // 6. Aprendizaje automático: guardar/actualizar alias del proveedor -> product_id
      for (const alias of aliasesToLearn) {
        if (!alias.supplierDescription) continue;

        const rutCondition = normalizedRut
          ? eq(supplierProductAliases.supplierRut, normalizedRut)
          : isNull(supplierProductAliases.supplierRut);

        const existingAlias = alias.supplierSku
          ? await tx
              .select({ id: supplierProductAliases.id })
              .from(supplierProductAliases)
              .where(
                and(
                  eq(supplierProductAliases.storeId, store.id),
                  rutCondition,
                  sql`lower(${supplierProductAliases.supplierSku}) = lower(${alias.supplierSku})`
                )
              )
              .limit(1)
          : await tx
              .select({ id: supplierProductAliases.id })
              .from(supplierProductAliases)
              .where(
                and(
                  eq(supplierProductAliases.storeId, store.id),
                  rutCondition,
                  isNull(supplierProductAliases.supplierSku),
                  sql`lower(trim(${supplierProductAliases.supplierDescription})) = lower(trim(${alias.supplierDescription}))`
                )
              )
              .limit(1);

        if (existingAlias[0]) {
          await tx
            .update(supplierProductAliases)
            .set({
              productId: alias.productId,
              supplierDescription: alias.supplierDescription,
              unitsPerPack: alias.unitsPerPack,
              unpackToUnits: alias.unpackToUnits,
              updatedAt: sql`now()`,
            })
            .where(eq(supplierProductAliases.id, existingAlias[0].id));
        } else {
          await tx.insert(supplierProductAliases).values({
            storeId: store.id,
            supplierRut: normalizedRut,
            supplierSku: alias.supplierSku,
            supplierDescription: alias.supplierDescription,
            productId: alias.productId,
            unitsPerPack: alias.unitsPerPack,
            unpackToUnits: alias.unpackToUnits,
          });
        }
      }

      return {
        invoiceId: insertedInvoice.id,
        supplierName: payload.supplierName,
        folioNumber: payload.folioNumber,
        createdProductsCount,
        updatedProductsCount: orderedExistingIds.length,
        totalUnitsAdded,
        netTotal,
        taxTotal,
        grossTotal,
      };
    });

    revalidatePath("/inventario");
    return NextResponse.json(summary, {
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
    if (getPgErrorCode(err) === "23505") {
      return NextResponse.json(
        {
          error:
            "Uno de los códigos de barras ingresados ya pertenece a otro producto de tu catálogo. Asócialo al producto existente o verifica el código.",
        },
        { status: 409 }
      );
    }
    if (err instanceof Error && err.message.startsWith("PRODUCT_NOT_FOUND:")) {
      const id = err.message.split(":")[1];
      return NextResponse.json(
        {
          error: `El producto seleccionado (#${id}) ya no existe en tu almacén.`,
        },
        { status: 404 }
      );
    }
    console.error("[POST /api/invoices/confirm] Error:", err);
    return NextResponse.json(
      {
        error:
          "No fue posible ingresar la factura al inventario. No se realizó ningún cambio parcial.",
      },
      { status: 500 }
    );
  }
}
