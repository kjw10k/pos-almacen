import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { creditCustomers, creditTransactions, saleItems } from "@/db/schema";
import {
  FeatureDisabledError,
  featureDisabledResponse,
  requireFeature,
  requireTenant,
  StoreAuthError,
} from "@/lib/tenant";
import { updateCreditCustomerSchema } from "@/lib/validations";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(_request: NextRequest, context: RouteContext) {
  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json(
      { error: "ID de cliente inválido." },
      { status: 400 }
    );
  }

  try {
    const tenant = await requireTenant();
    requireFeature(tenant, "fiados");
    const { store } = tenant;

    const [customer] = await db
      .select()
      .from(creditCustomers)
      .where(
        and(eq(creditCustomers.id, id), eq(creditCustomers.storeId, store.id))
      )
      .limit(1);

    if (!customer) {
      return NextResponse.json(
        { error: "Cliente no encontrado." },
        { status: 404 }
      );
    }

    const txRows = await db
      .select()
      .from(creditTransactions)
      .where(
        and(
          eq(creditTransactions.storeId, store.id),
          eq(creditTransactions.customerId, customer.id)
        )
      )
      .orderBy(desc(creditTransactions.createdAt))
      .limit(150);

    const saleIds = Array.from(
      new Set(
        txRows
          .map((t) => t.saleId)
          .filter((sid): sid is number => typeof sid === "number" && sid > 0)
      )
    );

    const itemsRows =
      saleIds.length > 0
        ? await db
            .select({
              id: saleItems.id,
              saleId: saleItems.saleId,
              productNameSnapshot: saleItems.productNameSnapshot,
              unitPriceGross: saleItems.unitPriceGross,
              quantity: saleItems.quantity,
              lineTotalGross: saleItems.lineTotalGross,
            })
            .from(saleItems)
            .where(inArray(saleItems.saleId, saleIds))
        : [];

    const itemsBySaleId = new Map<
      number,
      Array<{
        id: number;
        productNameSnapshot: string;
        unitPriceGross: number;
        quantity: number;
        lineTotalGross: number;
      }>
    >();

    for (const item of itemsRows) {
      const list = itemsBySaleId.get(item.saleId) ?? [];
      list.push({
        id: item.id,
        productNameSnapshot: item.productNameSnapshot,
        unitPriceGross: item.unitPriceGross,
        quantity: Number(item.quantity),
        lineTotalGross: item.lineTotalGross,
      });
      itemsBySaleId.set(item.saleId, list);
    }

    return NextResponse.json(
      {
        customer: {
          id: customer.id,
          storeId: customer.storeId,
          name: customer.name,
          phone: customer.phone,
          notes: customer.notes,
          creditLimit: customer.creditLimit,
          currentBalance: customer.currentBalance,
          isActive: customer.isActive,
          createdAt: customer.createdAt.toISOString(),
          updatedAt: customer.updatedAt.toISOString(),
        },
        transactions: txRows.map((tx) => ({
          id: tx.id,
          type: tx.type as "charge" | "payment",
          amount: tx.amount,
          paymentMethod: tx.paymentMethod as "cash" | "card" | null,
          cardType: tx.cardType as "debit" | "credit" | null,
          saleId: tx.saleId,
          note: tx.note,
          createdAt: tx.createdAt.toISOString(),
          items: tx.saleId ? (itemsBySaleId.get(tx.saleId) ?? []) : [],
        })),
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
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
    console.error("[GET /api/credit-customers/[id]] Error:", err);
    return NextResponse.json(
      { error: "No fue posible cargar el historial del cliente." },
      { status: 500 }
    );
  }
}

export async function PATCH(request: NextRequest, context: RouteContext) {
  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json(
      { error: "ID de cliente inválido." },
      { status: 400 }
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "JSON inválido." }, { status: 400 });
  }

  const parsed = updateCreditCustomerSchema.safeParse({
    ...(typeof rawBody === "object" && rawBody !== null ? rawBody : {}),
    id,
  });

  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ?? "Datos inválidos para actualizar.",
      },
      { status: 400 }
    );
  }

  try {
    const tenant = await requireTenant();
    requireFeature(tenant, "fiados");
    const { store } = tenant;
    const data = parsed.data;

    const [updated] = await db
      .update(creditCustomers)
      .set({
        name: data.name,
        phone: data.phone,
        notes: data.notes,
        creditLimit: data.creditLimit,
        ...(typeof data.isActive === "boolean"
          ? { isActive: data.isActive }
          : {}),
        updatedAt: sql`now()`,
      })
      .where(
        and(eq(creditCustomers.id, id), eq(creditCustomers.storeId, store.id))
      )
      .returning();

    if (!updated) {
      return NextResponse.json(
        { error: "Cliente no encontrado." },
        { status: 404 }
      );
    }

    return NextResponse.json(
      {
        customer: {
          id: updated.id,
          storeId: updated.storeId,
          name: updated.name,
          phone: updated.phone,
          notes: updated.notes,
          creditLimit: updated.creditLimit,
          currentBalance: updated.currentBalance,
          isActive: updated.isActive,
          createdAt: updated.createdAt.toISOString(),
          updatedAt: updated.updatedAt.toISOString(),
        },
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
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
    console.error("[PATCH /api/credit-customers/[id]] Error:", err);
    return NextResponse.json(
      { error: "No fue posible actualizar los datos del cliente." },
      { status: 500 }
    );
  }
}
