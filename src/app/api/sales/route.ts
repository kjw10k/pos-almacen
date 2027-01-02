import { and, desc, eq, gte, inArray, lt } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import {
  cashMovements,
  creditTransactions,
  products,
  saleItems,
  sales,
} from "@/db/schema";
import { getActiveStore, StoreAuthError } from "@/db/store";
import type { CashMovementType } from "@/lib/sale-item-types";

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

function getTodayChileDateString(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Santiago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());

  const year = parts.find((p) => p.type === "year")?.value ?? "2026";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  const day = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}

export async function GET(request: NextRequest) {
  try {
    const store = await getActiveStore();
    const todayChile = getTodayChileDateString();
    const dateParam = request.nextUrl.searchParams.get("date");
    const fromParam = request.nextUrl.searchParams.get("from");
    const toParam = request.nextUrl.searchParams.get("to");

    const conditions = [eq(sales.storeId, store.id)];
    const creditPayConditions = [
      eq(creditTransactions.storeId, store.id),
      eq(creditTransactions.type, "payment"),
    ];
    const cashMovConditions = [eq(cashMovements.storeId, store.id)];

    if (fromParam || toParam) {
      let safeFrom =
        fromParam && /^\d{4}-\d{2}-\d{2}$/.test(fromParam)
          ? fromParam
          : todayChile;
      let safeTo =
        toParam && /^\d{4}-\d{2}-\d{2}$/.test(toParam) ? toParam : safeFrom;

      // Impedir consultas en fechas futuras respecto a horario Chile (America/Santiago)
      if (safeFrom > todayChile) safeFrom = todayChile;
      if (safeTo > todayChile) safeTo = todayChile;
      // Normalizar si desde > hasta
      if (safeFrom > safeTo) {
        const tmp = safeFrom;
        safeFrom = safeTo;
        safeTo = tmp;
      }

      const startBounds = getChileDayBounds(safeFrom);
      const endBounds = getChileDayBounds(safeTo);
      if (startBounds && endBounds) {
        conditions.push(gte(sales.soldAt, startBounds.start));
        conditions.push(lt(sales.soldAt, endBounds.end));
        creditPayConditions.push(gte(creditTransactions.createdAt, startBounds.start));
        creditPayConditions.push(lt(creditTransactions.createdAt, endBounds.end));
        cashMovConditions.push(gte(cashMovements.occurredAt, startBounds.start));
        cashMovConditions.push(lt(cashMovements.occurredAt, endBounds.end));
      }
    } else if (dateParam && dateParam !== "all") {
      const clampedDate = dateParam > todayChile ? todayChile : dateParam;
      const bounds = getChileDayBounds(clampedDate);
      if (bounds) {
        conditions.push(gte(sales.soldAt, bounds.start));
        conditions.push(lt(sales.soldAt, bounds.end));
        creditPayConditions.push(gte(creditTransactions.createdAt, bounds.start));
        creditPayConditions.push(lt(creditTransactions.createdAt, bounds.end));
        cashMovConditions.push(gte(cashMovements.occurredAt, bounds.start));
        cashMovConditions.push(lt(cashMovements.occurredAt, bounds.end));
      }
    }

    const [salesRows, creditPaymentRows, cashMovementRows] = await Promise.all([
      db
        .select({
          id: sales.id,
          storeId: sales.storeId,
          clientSaleId: sales.clientSaleId,
          netAmount: sales.netAmount,
          taxAmount: sales.taxAmount,
          totalAmount: sales.totalAmount,
          taxRate: sales.taxRate,
          paymentMethod: sales.paymentMethod,
          cardType: sales.cardType,
          cashAmount: sales.cashAmount,
          cardAmount: sales.cardAmount,
          creditAmount: sales.creditAmount,
          creditCustomerId: sales.creditCustomerId,
          cashReceived: sales.cashReceived,
          changeGiven: sales.changeGiven,
          metadata: sales.metadata,
          status: sales.status,
          soldAt: sales.soldAt,
          syncedAt: sales.syncedAt,
        })
        .from(sales)
        .where(and(...conditions))
        .orderBy(desc(sales.soldAt))
        .limit(1000),
      db
        .select({
          id: creditTransactions.id,
          amount: creditTransactions.amount,
          paymentMethod: creditTransactions.paymentMethod,
          cardType: creditTransactions.cardType,
          createdAt: creditTransactions.createdAt,
        })
        .from(creditTransactions)
        .where(and(...creditPayConditions)),
      db
        .select({
          id: cashMovements.id,
          storeId: cashMovements.storeId,
          clientMovementId: cashMovements.clientMovementId,
          movementType: cashMovements.movementType,
          paymentMethod: cashMovements.paymentMethod,
          description: cashMovements.description,
          quantity: cashMovements.quantity,
          amount: cashMovements.amount,
          occurredAt: cashMovements.occurredAt,
          createdAt: cashMovements.createdAt,
        })
        .from(cashMovements)
        .where(and(...cashMovConditions))
        .orderBy(desc(cashMovements.occurredAt))
        .limit(500),
    ]);

    let creditPaymentsCash = 0;
    let creditPaymentsCardDebit = 0;
    let creditPaymentsCardCredit = 0;
    for (const p of creditPaymentRows) {
      if (p.paymentMethod === "cash") {
        creditPaymentsCash += p.amount;
      } else if (p.paymentMethod === "card") {
        if (p.cardType === "credit") {
          creditPaymentsCardCredit += p.amount;
        } else {
          creditPaymentsCardDebit += p.amount;
        }
      }
    }

    const saleIds = salesRows.map((s) => s.id);
    const itemsRows =
      saleIds.length > 0
        ? await db
            .select({
              id: saleItems.id,
              saleId: saleItems.saleId,
              productId: saleItems.productId,
              itemType: saleItems.itemType,
              productNameSnapshot: saleItems.productNameSnapshot,
              barcodeSnapshot: saleItems.barcodeSnapshot,
              departmentSnapshot: saleItems.departmentSnapshot,
              unitCostNetSnapshot: saleItems.unitCostNetSnapshot,
              unitPriceGross: saleItems.unitPriceGross,
              quantity: saleItems.quantity,
              lineTotalGross: saleItems.lineTotalGross,
              isBulk: products.isBulk,
            })
            .from(saleItems)
            .leftJoin(products, eq(saleItems.productId, products.id))
            .where(inArray(saleItems.saleId, saleIds))
        : [];

    const itemsBySaleId = new Map<
      number,
      Array<
        Omit<(typeof itemsRows)[number], "quantity" | "isBulk"> & {
          quantity: number;
          isBulk: boolean;
        }
      >
    >();
    for (const item of itemsRows) {
      const list = itemsBySaleId.get(item.saleId) ?? [];
      list.push({
        ...item,
        quantity: Number(item.quantity),
        isBulk: Boolean(item.isBulk),
      });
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
        creditPaymentsSummary: {
          count: creditPaymentRows.length,
          cashTotal: creditPaymentsCash,
          cardDebitTotal: creditPaymentsCardDebit,
          cardCreditTotal: creditPaymentsCardCredit,
          cardTotal: creditPaymentsCardDebit + creditPaymentsCardCredit,
          total:
            creditPaymentsCash +
            creditPaymentsCardDebit +
            creditPaymentsCardCredit,
        },
        cashMovements: cashMovementRows.map((m) => ({
          id: m.id,
          storeId: m.storeId,
          clientMovementId: m.clientMovementId,
          movementType: (m.movementType === "cash_in" ||
          m.movementType === "cash_out"
            ? m.movementType
            : "deposit_return") as CashMovementType,
          paymentMethod: "cash" as const,
          description: m.description,
          quantity: m.quantity,
          amount: m.amount,
          occurredAt: m.occurredAt.toISOString(),
          createdAt: m.createdAt.toISOString(),
        })),
        depositReturnsSummary: {
          count: cashMovementRows.filter(
            (m) => m.movementType === "deposit_return"
          ).length,
          totalAmount: cashMovementRows
            .filter((m) => m.movementType === "deposit_return")
            .reduce((s, m) => s + m.amount, 0),
          totalUnits: cashMovementRows
            .filter((m) => m.movementType === "deposit_return")
            .reduce((s, m) => s + m.quantity, 0),
        },
        cashMovementsSummary: {
          cashInCount: cashMovementRows.filter(
            (m) => m.movementType === "cash_in"
          ).length,
          cashInTotal: cashMovementRows
            .filter((m) => m.movementType === "cash_in")
            .reduce((s, m) => s + m.amount, 0),
          cashOutCount: cashMovementRows.filter(
            (m) => m.movementType === "cash_out"
          ).length,
          cashOutTotal: cashMovementRows
            .filter((m) => m.movementType === "cash_out")
            .reduce((s, m) => s + m.amount, 0),
        },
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
