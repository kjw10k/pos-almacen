import { and, eq, ne, sql } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { stores } from "@/db/schema";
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
        .min(3, "La clave debe tener al menos 3 caracteres")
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
});

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function PATCH(request: NextRequest, context: RouteContext) {
  const token = request.cookies.get(MASTER_ADMIN_COOKIE)?.value;
  if (!(await verifyMasterAdminSession(token))) {
    return NextResponse.json(
      { error: "Acceso denegado." },
      { status: 401 }
    );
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

    if (data.accessCode) {
      const [conflict] = await db
        .select({ id: stores.id })
        .from(stores)
        .where(
          and(
            ne(stores.id, id),
            sql`lower(trim(${stores.accessCode})) = lower(${data.accessCode})`
          )
        )
        .limit(1);

      if (conflict) {
        return NextResponse.json(
          {
            error: `La clave "${data.accessCode}" ya pertenece a otra tienda.`,
          },
          { status: 409 }
        );
      }
    }

    const [updated] = await db
      .update(stores)
      .set({
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.accessCode !== undefined ? { accessCode: data.accessCode } : {}),
        ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
        ...(data.primaryColor !== undefined
          ? { primaryColor: data.primaryColor }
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
          accessCode: updated.accessCode,
          isActive: updated.isActive,
          primaryColor: updated.primaryColor,
        },
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("[PATCH /api/admin/stores/[id]] Error:", err);
    return NextResponse.json(
      { error: "No fue posible actualizar la tienda en Neon." },
      { status: 500 }
    );
  }
}
