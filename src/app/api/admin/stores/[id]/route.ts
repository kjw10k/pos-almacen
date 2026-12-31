import { and, eq, ne } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  businessTypeSchema,
  featureOverridesInputSchema,
  moduleConfigsSchema,
  resolveStoreConfig,
  uiOverridesSchema,
} from "@/config/verticals";
import { db } from "@/db";
import { stores } from "@/db/schema";
import {
  buildAccessCodeHint,
  hashAccessCode,
  verifyAccessCode,
} from "@/lib/access-code";
import { MASTER_ADMIN_COOKIE, verifyMasterAdminSession } from "@/lib/auth";
import { sanitizeText } from "@/lib/sanitize";

export const dynamic = "force-dynamic";

const updateStoreSchema = z.object({
  name: z
    .string()
    .transform((v) => sanitizeText(v, 120))
    .pipe(z.string().min(1, "El nombre de la tienda es obligatorio").max(120))
    .optional(),
  accessCode: z
    .string()
    .transform((v) => sanitizeText(v, 60))
    .pipe(
      z
        .string()
        .min(8, "La clave debe tener al menos 8 caracteres")
        .max(60)
        .regex(
          /^[a-zA-Z0-9._-]+$/,
          "La clave solo puede usar letras, números, puntos, guiones o guion bajo"
        )
    )
    .optional(),
  isActive: z.boolean().optional(),
  primaryColor: z
    .string()
    .trim()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
  monthlyInvoiceLimit: z
    .number()
    .int("El límite mensual debe ser entero")
    .min(0)
    .max(100000)
    .optional(),
  businessType: businessTypeSchema.optional(),
  featureOverrides: featureOverridesInputSchema.optional(),
  uiOverrides: uiOverridesSchema.optional(),
  moduleConfigs: moduleConfigsSchema.optional(),
});

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function PATCH(request: NextRequest, context: RouteContext) {
  const token = request.cookies.get(MASTER_ADMIN_COOKIE)?.value;
  if (!(await verifyMasterAdminSession(token))) {
    return NextResponse.json({ error: "Acceso denegado." }, { status: 401 });
  }

  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json(
      { error: "ID de tienda inválido." },
      { status: 400 }
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "JSON inválido." }, { status: 400 });
  }

  const parsed = updateStoreSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Datos inválidos." },
      { status: 400 }
    );
  }

  try {
    const data = parsed.data;
    let hashedFields: { accessCodeHash: string; accessCodeHint: string } | null =
      null;

    if (data.accessCode) {
      const expectedHint = buildAccessCodeHint(data.accessCode);
      const otherSameHint = await db
        .select({ id: stores.id, accessCodeHash: stores.accessCodeHash })
        .from(stores)
        .where(
          and(ne(stores.id, id), eq(stores.accessCodeHint, expectedHint))
        );

      const conflict = otherSameHint.some((s) =>
        verifyAccessCode(data.accessCode!, s.accessCodeHash)
      );

      if (conflict) {
        return NextResponse.json(
          {
            error: "Esa clave de acceso ya pertenece a otra tienda.",
          },
          { status: 409 }
        );
      }

      const { hash, hint } = hashAccessCode(data.accessCode);
      hashedFields = { accessCodeHash: hash, accessCodeHint: hint };
    }

    const [updated] = await db
      .update(stores)
      .set({
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(hashedFields ?? {}),
        ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
        ...(data.primaryColor !== undefined
          ? { primaryColor: data.primaryColor }
          : {}),
        ...(data.monthlyInvoiceLimit !== undefined
          ? { monthlyInvoiceLimit: data.monthlyInvoiceLimit }
          : {}),
        ...(data.businessType !== undefined
          ? { businessType: data.businessType }
          : {}),
        ...(data.featureOverrides !== undefined
          ? { featureOverrides: data.featureOverrides }
          : {}),
        ...(data.uiOverrides !== undefined
          ? { uiOverrides: data.uiOverrides }
          : {}),
        ...(data.moduleConfigs !== undefined
          ? { moduleConfigs: data.moduleConfigs }
          : {}),
      })
      .where(eq(stores.id, id))
      .returning();

    if (!updated) {
      return NextResponse.json(
        { error: "Tienda no encontrada." },
        { status: 404 }
      );
    }

    return NextResponse.json(
      {
        store: {
          id: updated.id,
          name: updated.name,
          accessCodeHint: updated.accessCodeHint,
          isActive: updated.isActive,
          primaryColor: updated.primaryColor,
          monthlyInvoiceLimit: updated.monthlyInvoiceLimit,
          businessType: updated.businessType,
          featureOverrides: updated.featureOverrides ?? {},
          uiOverrides: updated.uiOverrides ?? {},
          moduleConfigs: updated.moduleConfigs ?? {},
          storeConfig: resolveStoreConfig(updated),
        },
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("[PATCH /api/admin/stores/[id]] Error:", err);
    return NextResponse.json(
      { error: "No fue posible actualizar la tienda." },
      { status: 500 }
    );
  }
}
