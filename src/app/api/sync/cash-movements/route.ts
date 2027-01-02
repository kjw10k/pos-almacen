import { and, eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { cashMovements } from "@/db/schema";
import {
  FeatureDisabledError,
  featureDisabledResponse,
  requireFeature,
  requireTenant,
  StoreAuthError,
} from "@/lib/tenant";
import { syncCashMovementSchema } from "@/lib/validations";

export const dynamic = "force-dynamic";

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
      { error: "JSON inválido en solicitud de movimiento de caja." },
      { status: 400 }
    );
  }

  const parsed = syncCashMovementSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ??
          "Datos inválidos para movimiento de caja.",
      },
      { status: 400 }
    );
  }

  const payload = parsed.data;

  try {
    const tenant = await requireTenant();
    if (payload.movementType === "deposit_return") {
      requireFeature(tenant, "commonProducts");
    } else {
      requireFeature(tenant, "cashMovements");
    }
    const { store } = tenant;

    const result = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select({
          id: cashMovements.id,
          createdAt: cashMovements.createdAt,
        })
        .from(cashMovements)
        .where(
          and(
            eq(cashMovements.storeId, store.id),
            eq(cashMovements.clientMovementId, payload.clientMovementId)
          )
        )
        .limit(1);

      if (existing) {
        return {
          status: "already_synced" as const,
          serverMovementId: existing.id,
          syncedAt: existing.createdAt.toISOString(),
        };
      }

      const [inserted] = await tx
        .insert(cashMovements)
        .values({
          storeId: store.id,
          clientMovementId: payload.clientMovementId,
          movementType: payload.movementType,
          paymentMethod: payload.paymentMethod,
          description: payload.description,
          quantity: payload.quantity,
          amount: payload.amount,
          occurredAt: new Date(payload.occurredAt),
        })
        .returning({
          id: cashMovements.id,
          createdAt: cashMovements.createdAt,
        });

      return {
        status: "synced" as const,
        serverMovementId: inserted.id,
        syncedAt: inserted.createdAt.toISOString(),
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

    if (isUniqueViolation(err)) {
      try {
        const { store } = await requireTenant();
        const [existing] = await db
          .select({
            id: cashMovements.id,
            createdAt: cashMovements.createdAt,
          })
          .from(cashMovements)
          .where(
            and(
              eq(cashMovements.storeId, store.id),
              eq(cashMovements.clientMovementId, payload.clientMovementId)
            )
          )
          .limit(1);

        if (existing) {
          return NextResponse.json(
            {
              status: "already_synced",
              serverMovementId: existing.id,
              syncedAt: existing.createdAt.toISOString(),
            },
            { status: 200, headers: { "Cache-Control": "no-store" } }
          );
        }
      } catch {
        // continuar al error 500
      }
    }

    console.error("[POST /api/sync/cash-movements] Error:", err);
    return NextResponse.json(
      { error: "No fue posible sincronizar la devolución de garantía." },
      { status: 500 }
    );
  }
}
