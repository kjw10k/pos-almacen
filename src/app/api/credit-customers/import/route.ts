import { eq, sql } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { creditCustomers, creditTransactions } from "@/db/schema";
import {
  FeatureDisabledError,
  featureDisabledResponse,
  requireFeature,
  requireTenant,
  StoreAuthError,
} from "@/lib/tenant";
import { importCreditCustomersSchema } from "@/lib/validations";

export const dynamic = "force-dynamic";

function normalizeNameKey(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Importación masiva de deudas iniciales y clientes del cuaderno físico
 * en una única transacción atómica ACID.
 */
export async function POST(request: NextRequest) {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "JSON inválido." }, { status: 400 });
  }

  const parsed = importCreditCustomersSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ??
          "Lista inválida para importar clientes de fiados.",
      },
      { status: 400 }
    );
  }

  try {
    const tenant = await requireTenant();
    requireFeature(tenant, "fiados");
    const { store } = tenant;
    const rows = parsed.data.rows;

    const result = await db.transaction(async (tx) => {
      const existingRows = await tx
        .select()
        .from(creditCustomers)
        .where(eq(creditCustomers.storeId, store.id));

      const existingByName = new Map(
        existingRows.map((c) => [normalizeNameKey(c.name), c])
      );

      let createdCount = 0;
      let updatedCount = 0;
      let totalImportedDebt = 0;

      for (const row of rows) {
        const key = normalizeNameKey(row.name);
        const existing = existingByName.get(key);

        if (existing) {
          const [updated] = await tx
            .update(creditCustomers)
            .set({
              phone: existing.phone || row.phone,
              notes: existing.notes || row.notes,
              isActive: true,
              ...(row.initialBalance > 0
                ? {
                    currentBalance: sql`${creditCustomers.currentBalance} + ${row.initialBalance}`,
                  }
                : {}),
              updatedAt: sql`now()`,
            })
            .where(eq(creditCustomers.id, existing.id))
            .returning();

          if (updated && row.initialBalance > 0) {
            await tx.insert(creditTransactions).values({
              storeId: store.id,
              customerId: updated.id,
              type: "charge",
              amount: row.initialBalance,
              paymentMethod: null,
              cardType: null,
              saleId: null,
              note:
                row.notes
                  ? `Saldo inicial importado (${row.notes})`
                  : "Saldo inicial importado de cuaderno",
            });
            totalImportedDebt += row.initialBalance;
          }
          existingByName.set(key, updated);
          updatedCount += 1;
        } else {
          const [inserted] = await tx
            .insert(creditCustomers)
            .values({
              storeId: store.id,
              name: row.name,
              phone: row.phone,
              notes: row.notes,
              creditLimit: row.creditLimit,
              currentBalance: row.initialBalance,
              isActive: true,
            })
            .returning();

          if (row.initialBalance > 0) {
            await tx.insert(creditTransactions).values({
              storeId: store.id,
              customerId: inserted.id,
              type: "charge",
              amount: row.initialBalance,
              paymentMethod: null,
              cardType: null,
              saleId: null,
              note:
                row.notes
                  ? `Saldo inicial importado (${row.notes})`
                  : "Saldo inicial importado de cuaderno",
            });
            totalImportedDebt += row.initialBalance;
          }

          existingByName.set(key, inserted);
          createdCount += 1;
        }
      }

      return { createdCount, updatedCount, totalImportedDebt };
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
    console.error("[POST /api/credit-customers/import] Error:", err);
    return NextResponse.json(
      { error: "No fue posible importar los clientes y deudas iniciales." },
      { status: 500 }
    );
  }
}
