import { asc, eq, sql } from "drizzle-orm";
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
import { optionalChileanRutSchema } from "@/lib/validations";

export const dynamic = "force-dynamic";

const createStoreSchema = z.object({
  name: z
    .string()
    .transform((v) => sanitizeText(v, 120))
    .pipe(z.string().min(1, "El nombre de la tienda es obligatorio").max(120)),
  accessCode: z
    .string()
    .transform((v) => sanitizeText(v, 60))
    .pipe(
      z
        .string()
        .min(8, "La clave de acceso debe tener al menos 8 caracteres")
        .max(60)
        .regex(
          /^[a-zA-Z0-9._-]+$/,
          "La clave solo puede usar letras, números, puntos, guiones o guion bajo (sin espacios)"
        )
    ),
  rut: optionalChileanRutSchema,
  primaryColor: z
    .string()
    .trim()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional()
    .default("#10b981"),
  monthlyInvoiceLimit: z
    .number()
    .int("El límite mensual debe ser un número entero")
    .min(0, "El límite no puede ser negativo")
    .max(100000, "El límite no puede superar 100.000")
    .optional()
    .default(200),
  businessType: businessTypeSchema.optional().default("almacen"),
  featureOverrides: featureOverridesInputSchema.optional().default({}),
  uiOverrides: uiOverridesSchema.optional().default({}),
  moduleConfigs: moduleConfigsSchema.optional().default({}),
});

function getChileMonthStartUtc(): Date {
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Santiago",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(now);

  const year = parts.find((p) => p.type === "year")?.value ?? "2026";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  const probe = new Date(`${year}-${month}-01T12:00:00Z`);

  const tzParts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Santiago",
    timeZoneName: "longOffset",
  }).formatToParts(probe);
  const offsetText =
    tzParts.find((p) => p.type === "timeZoneName")?.value ?? "GMT-03:00";
  const match = offsetText.match(/GMT([+-]\d{2}:\d{2})/);
  const offset = match ? match[1] : "-03:00";

  return new Date(`${year}-${month}-01T00:00:00${offset}`);
}

type StoreStatsRow = {
  store_id: string;
  active_products: number | string;
  monthly_invoices: number | string;
  monthly_ai_scans: number | string;
  total_invoices: number | string;
};

async function requireAdmin(request: NextRequest): Promise<boolean> {
  const token = request.cookies.get(MASTER_ADMIN_COOKIE)?.value;
  return verifyMasterAdminSession(token);
}

export async function GET(request: NextRequest) {
  if (!(await requireAdmin(request))) {
    return NextResponse.json(
      { error: "Acceso denegado. Inicia sesión como Administrador Maestro." },
      { status: 401 }
    );
  }

  try {
    const monthStart = getChileMonthStartUtc();

    const allStores = await db
      .select()
      .from(stores)
      .orderBy(asc(stores.createdAt));

    const statsRes = await db.execute<StoreStatsRow>(sql`
      SELECT
        s.id AS store_id,
        COALESCE((
          SELECT COUNT(*) FROM products p
          WHERE p.store_id = s.id AND p.is_active = true
        ), 0) AS active_products,
        COALESCE((
          SELECT COUNT(*) FROM supplier_invoices si
          WHERE si.store_id = s.id AND si.created_at >= ${monthStart}
        ), 0) AS monthly_invoices,
        COALESCE((
          SELECT COUNT(*) FROM invoice_ai_scans sc
          WHERE sc.store_id = s.id AND sc.created_at >= ${monthStart}
        ), 0) AS monthly_ai_scans,
        COALESCE((
          SELECT COUNT(*) FROM supplier_invoices si
          WHERE si.store_id = s.id
        ), 0) AS total_invoices
      FROM stores s
    `);

    const statsByStore = new Map(
      statsRes.rows.map((r) => [
        r.store_id,
        {
          activeProducts: Number(r.active_products),
          monthlyInvoices: Math.max(
            Number(r.monthly_invoices),
            Number(r.monthly_ai_scans)
          ),
          totalInvoices: Number(r.total_invoices),
        },
      ])
    );

    const monthLabel = new Intl.DateTimeFormat("es-CL", {
      month: "long",
      year: "numeric",
      timeZone: "America/Santiago",
    }).format(new Date());

    return NextResponse.json(
      {
        monthLabel,
        stores: allStores.map((s) => {
          const st = statsByStore.get(s.id) ?? {
            activeProducts: 0,
            monthlyInvoices: 0,
            totalInvoices: 0,
          };
          return {
            id: s.id,
            name: s.name,
            accessCodeHint: s.accessCodeHint,
            rut: s.rut,
            address: s.address,
            logoUrl: s.logoUrl,
            primaryColor: s.primaryColor || "#10b981",
            isActive: s.isActive,
            monthlyInvoiceLimit: s.monthlyInvoiceLimit,
            businessType: s.businessType,
            featureOverrides: s.featureOverrides ?? {},
            uiOverrides: s.uiOverrides ?? {},
            moduleConfigs: s.moduleConfigs ?? {},
            storeConfig: resolveStoreConfig(s),
            createdAt: s.createdAt.toISOString(),
            activeProducts: st.activeProducts,
            monthlyInvoices: st.monthlyInvoices,
            totalInvoices: st.totalInvoices,
          };
        }),
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("[GET /api/admin/stores] Error:", err);
    return NextResponse.json(
      { error: "No fue posible cargar las tiendas desde Neon." },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  if (!(await requireAdmin(request))) {
    return NextResponse.json(
      { error: "Acceso denegado. Inicia sesión como Administrador Maestro." },
      { status: 401 }
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "JSON inválido." }, { status: 400 });
  }

  const parsed = createStoreSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Datos de tienda inválidos." },
      { status: 400 }
    );
  }

  try {
    const data = parsed.data;
    const expectedHint = buildAccessCodeHint(data.accessCode);
    const sameHintStores = await db
      .select({ id: stores.id, accessCodeHash: stores.accessCodeHash })
      .from(stores)
      .where(eq(stores.accessCodeHint, expectedHint));

    const duplicate = sameHintStores.some((s) =>
      verifyAccessCode(data.accessCode, s.accessCodeHash)
    );

    if (duplicate) {
      return NextResponse.json(
        {
          error:
            "Esa clave de acceso ya está asignada a otra tienda. Elige una clave única.",
        },
        { status: 409 }
      );
    }

    const { hash, hint } = hashAccessCode(data.accessCode);

    const [created] = await db
      .insert(stores)
      .values({
        name: data.name,
        accessCodeHash: hash,
        accessCodeHint: hint,
        rut: data.rut,
        primaryColor: data.primaryColor,
        monthlyInvoiceLimit: data.monthlyInvoiceLimit,
        businessType: data.businessType,
        featureOverrides: data.featureOverrides,
        uiOverrides: data.uiOverrides,
        moduleConfigs: data.moduleConfigs,
        ticketFooter: "¡Gracias por su compra!",
        ticketWidthMm: 80,
        taxRate: 19,
        isActive: true,
      })
      .returning();

    return NextResponse.json(
      {
        store: {
          id: created.id,
          name: created.name,
          accessCodeHint: created.accessCodeHint,
          rut: created.rut,
          primaryColor: created.primaryColor,
          isActive: created.isActive,
          monthlyInvoiceLimit: created.monthlyInvoiceLimit,
          businessType: created.businessType,
          featureOverrides: created.featureOverrides ?? {},
          uiOverrides: created.uiOverrides ?? {},
          moduleConfigs: created.moduleConfigs ?? {},
          storeConfig: resolveStoreConfig(created),
          createdAt: created.createdAt.toISOString(),
        },
      },
      { status: 201, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("[POST /api/admin/stores] Error:", err);
    return NextResponse.json(
      { error: "No fue posible crear la tienda en Neon." },
      { status: 500 }
    );
  }
}
