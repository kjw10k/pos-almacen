import { and, desc, eq, gte, sql } from "drizzle-orm";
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
import { createCreditCustomerSchema } from "@/lib/validations";

export const dynamic = "force-dynamic";

function getTodayChileStartUtc(): Date {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Santiago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === "year")?.value ?? "2026";
  const m = parts.find((p) => p.type === "month")?.value ?? "01";
  const d = parts.find((p) => p.type === "day")?.value ?? "01";
  const dateStr = `${y}-${m}-${d}`;
  const probe = new Date(`${dateStr}T12:00:00Z`);
  const tzParts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Santiago",
    timeZoneName: "longOffset",
  }).formatToParts(probe);
  const offsetText =
    tzParts.find((p) => p.type === "timeZoneName")?.value ?? "GMT-03:00";
  const match = offsetText.match(/GMT([+-]\d{2}:\d{2})/);
  const offset = match ? match[1] : "-03:00";
  return new Date(`${dateStr}T00:00:00${offset}`);
}

export async function GET() {
  try {
    const tenant = await requireTenant();
    requireFeature(tenant, "fiados");
    const { store } = tenant;
    const todayStart = getTodayChileStartUtc();

    const [rows, todayPaymentsRes] = await Promise.all([
      db
        .select()
        .from(creditCustomers)
        .where(
          and(
            eq(creditCustomers.storeId, store.id),
            eq(creditCustomers.isActive, true)
          )
        )
        .orderBy(desc(creditCustomers.currentBalance), creditCustomers.name),
      db
        .select({
          total: sql<string>`COALESCE(SUM(${creditTransactions.amount}), 0)`,
        })
        .from(creditTransactions)
        .where(
          and(
            eq(creditTransactions.storeId, store.id),
            eq(creditTransactions.type, "payment"),
            gte(creditTransactions.createdAt, todayStart)
          )
        ),
    ]);

    const totalOutstanding = rows.reduce(
      (sum, c) => sum + c.currentBalance,
      0
    );
    const customersWithDebt = rows.filter((c) => c.currentBalance > 0).length;

    return NextResponse.json(
      {
        customers: rows.map((c) => ({
          id: c.id,
          storeId: c.storeId,
          name: c.name,
          phone: c.phone,
          notes: c.notes,
          creditLimit: c.creditLimit,
          currentBalance: c.currentBalance,
          isActive: c.isActive,
          createdAt: c.createdAt.toISOString(),
          updatedAt: c.updatedAt.toISOString(),
        })),
        summary: {
          totalOutstanding,
          customersWithDebt,
          totalCustomers: rows.length,
          paymentsTodayTotal: Number(todayPaymentsRes[0]?.total ?? 0),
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
    console.error("[GET /api/credit-customers] Error:", err);
    return NextResponse.json(
      { error: "No fue posible cargar los clientes de fiados." },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "JSON inválido." }, { status: 400 });
  }

  const parsed = createCreditCustomerSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ??
          "Datos inválidos para el cliente de fiado.",
      },
      { status: 400 }
    );
  }

  try {
    const tenant = await requireTenant();
    requireFeature(tenant, "fiados");
    const { store } = tenant;
    const data = parsed.data;

    const created = await db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(creditCustomers)
        .values({
          ...(data.id ? { id: data.id } : {}),
          storeId: store.id,
          name: data.name,
          phone: data.phone,
          notes: data.notes,
          creditLimit: data.creditLimit,
          currentBalance: data.initialBalance,
          isActive: true,
        })
        .returning();

      if (data.initialBalance > 0) {
        await tx.insert(creditTransactions).values({
          storeId: store.id,
          customerId: inserted.id,
          type: "charge",
          amount: data.initialBalance,
          paymentMethod: null,
          cardType: null,
          saleId: null,
          note: "Deuda inicial registrada desde cuaderno",
        });
      }

      return inserted;
    });

    return NextResponse.json(
      {
        customer: {
          id: created.id,
          storeId: created.storeId,
          name: created.name,
          phone: created.phone,
          notes: created.notes,
          creditLimit: created.creditLimit,
          currentBalance: created.currentBalance,
          isActive: created.isActive,
          createdAt: created.createdAt.toISOString(),
          updatedAt: created.updatedAt.toISOString(),
        },
      },
      { status: 201, headers: { "Cache-Control": "no-store" } }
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
    console.error("[POST /api/credit-customers] Error:", err);
    return NextResponse.json(
      { error: "No fue posible crear el cliente de fiado." },
      { status: 500 }
    );
  }
}
