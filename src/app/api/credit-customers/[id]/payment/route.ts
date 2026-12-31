import { and, eq, sql } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { creditCustomers, creditTransactions } from "@/db/schema";
import {
  FeatureDisabledError,
  featureDisabledResponse,
  requireFeature,
  requireTenant,
  StoreAuthError,
} from "@/lib/tenant";
import { registerCreditPaymentSchema } from "@/lib/validations";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * Registra un abono / pago parcial o total en una única transacción atómica ACID:
 * - Valida que el abono no exceda current_balance (CHECK current_balance >= 0).
 * - Descuenta saldo en credit_customers e inserta el movimiento 'payment' con
 *   payment_method ('cash' | 'card') + card_type para sumar a la Caja del Día.
 */
export async function POST(request: NextRequest, context: RouteContext) {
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

  const parsed = registerCreditPaymentSchema.safeParse({
    ...(typeof rawBody === "object" && rawBody !== null ? rawBody : {}),
    customerId: id,
  });

  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ?? "Datos de abono inválidos.",
      },
      { status: 400 }
    );
  }

  try {
    const tenant = await requireTenant();
    requireFeature(tenant, "fiados");
    const { store } = tenant;
    const data = parsed.data;
    const resolvedCardType =
      data.paymentMethod === "card"
        ? data.cardType === "credit"
          ? "credit"
          : "debit"
        : null;

    const result = await db.transaction(async (tx) => {
      const updatedRows = await tx
        .update(creditCustomers)
        .set({
          currentBalance: sql`${creditCustomers.currentBalance} - ${data.amount}`,
          updatedAt: sql`now()`,
        })
        .where(
          and(
            eq(creditCustomers.id, data.customerId),
            eq(creditCustomers.storeId, store.id),
            sql`${creditCustomers.currentBalance} >= ${data.amount}`
          )
        )
        .returning();

      const updated = updatedRows[0];
      if (!updated) {
        const [exists] = await tx
          .select({
            id: creditCustomers.id,
            currentBalance: creditCustomers.currentBalance,
          })
          .from(creditCustomers)
          .where(
            and(
              eq(creditCustomers.id, data.customerId),
              eq(creditCustomers.storeId, store.id)
            )
          )
          .limit(1);

        if (!exists) {
          throw new Error("NOT_FOUND");
        }
        throw new Error(`EXCEEDS_BALANCE:${exists.currentBalance}`);
      }

      const [txRow] = await tx
        .insert(creditTransactions)
        .values({
          storeId: store.id,
          customerId: updated.id,
          type: "payment",
          amount: data.amount,
          paymentMethod: data.paymentMethod,
          cardType: resolvedCardType,
          saleId: null,
          note:
            data.note ??
            (updated.currentBalance === 0
              ? "Pago total de cuenta fiada"
              : "Abono parcial a cuenta fiada"),
        })
        .returning();

      return { updated, txRow };
    });

    return NextResponse.json(
      {
        customer: {
          id: result.updated.id,
          storeId: result.updated.storeId,
          name: result.updated.name,
          phone: result.updated.phone,
          notes: result.updated.notes,
          creditLimit: result.updated.creditLimit,
          currentBalance: result.updated.currentBalance,
          isActive: result.updated.isActive,
          createdAt: result.updated.createdAt.toISOString(),
          updatedAt: result.updated.updatedAt.toISOString(),
        },
        transaction: {
          id: result.txRow.id,
          type: result.txRow.type,
          amount: result.txRow.amount,
          paymentMethod: result.txRow.paymentMethod,
          cardType: result.txRow.cardType,
          note: result.txRow.note,
          createdAt: result.txRow.createdAt.toISOString(),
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
    if (err instanceof Error) {
      if (err.message === "NOT_FOUND") {
        return NextResponse.json(
          { error: "Cliente no encontrado." },
          { status: 404 }
        );
      }
      if (err.message.startsWith("EXCEEDS_BALANCE:")) {
        const current = Number(err.message.split(":")[1] ?? 0);
        return NextResponse.json(
          {
            error: `El abono supera la deuda actual del cliente ($${current.toLocaleString("es-CL")}).`,
          },
          { status: 400 }
        );
      }
    }
    console.error("[POST /api/credit-customers/[id]/payment] Error:", err);
    return NextResponse.json(
      { error: "No fue posible registrar el abono en Neon." },
      { status: 500 }
    );
  }
}
