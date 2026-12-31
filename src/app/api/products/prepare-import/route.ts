import { and, eq, sql } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { products } from "@/db/schema";
import {
  FeatureDisabledError,
  featureDisabledResponse,
  requireFeature,
  requireTenant,
  StoreAuthError,
} from "@/lib/tenant";
import {
  classifyEleventaProduct,
  isEleventaJunkRow,
} from "@/lib/eleventa-import-rules";
import { standardizeProductNamesWithGemini } from "@/lib/gemini-names";
import {
  areVariantsCompatible,
  computeTokenSimilarity,
} from "@/lib/product-matching";
import { sanitizeText, toSafeClientErrorMessage } from "@/lib/sanitize";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const prepareImportSchema = z.object({
  items: z
    .array(
      z.object({
        rowId: z
          .string()
          .transform((v) => sanitizeText(v, 80))
          .pipe(z.string().min(1).max(80)),
        barcode: z
          .string()
          .optional()
          .default("")
          .transform((v) => sanitizeText(v, 80)),
        rawName: z
          .string()
          .transform((v) => sanitizeText(v, 200))
          .pipe(z.string().min(1).max(200)),
      })
    )
    .min(1, "Debes enviar al menos 1 fila.")
    .max(50, "Máximo 50 filas por lote."),
});

type TrgmCandidateRow = {
  id: number | string;
  name: string;
  barcode: string | null;
  family_group: string | null;
  cost_net: number;
  sale_price_gross: number;
  stock: number;
  sim_score: number | string;
};

export interface PreparedImportMatchResult {
  rowId: string;
  originalName: string;
  standardizedName: string;
  familyGroup: string | null;
  unlimitedStock: boolean;
  isBulk: boolean;
  discardedJunk?: boolean;
  action: "update_existing" | "create_new";
  matchReason: "barcode" | "name_similarity" | "none";
  matchConfidence: number;
  matchedProduct: {
    id: number;
    name: string;
    barcode: string | null;
    familyGroup: string | null;
    costNet: number;
    salePriceGross: number;
    stock: number;
  } | null;
}

/**
 * Pipeline obligatorio previo a la vista previa de importación Excel/CSV:
 * 1) Estandariza nombres y asigna family_group con gemini-4-hydrogen (Structured Outputs).
 * 2) Cruza cada fila contra Neon (1° código de barras exacto, 2° pg_trgm + tokens + guardas de variante/tamaño)
 *    para marcar automáticamente "Actualizar Existente" y evitar duplicados a Granel.
 */
export async function POST(request: NextRequest) {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: "JSON inválido en la solicitud de preparación." },
      { status: 400 }
    );
  }

  const parsed = prepareImportSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ??
          "Filas inválidas para analizar antes de importar.",
      },
      { status: 400 }
    );
  }

  try {
    const tenant = await requireTenant();
    requireFeature(tenant, "aiCatalogTools");
    const { store } = tenant;
    const rawItems = parsed.data.items;

    // Filtrar en servidor cualquier fila basura que llegara directa al endpoint
    const inputItems = rawItems.filter(
      (item) => !isEleventaJunkRow(item.barcode, item.rawName)
    );

    // Paso 1 obligatorio: Limpieza y agrupación por familia con gemini-4-hydrogen
    const aiResult =
      inputItems.length > 0
        ? await standardizeProductNamesWithGemini(
            inputItems.map((item) => ({
              id: item.rowId,
              rawName: item.rawName,
            }))
          )
        : { results: [], modelUsed: "gemini-helium" };

    const aiByRowId = new Map(aiResult.results.map((r) => [r.id, r]));

    // Paso 2 obligatorio: Cruce contra productos existentes en Neon
    const claimedProductIds = new Set<number>();
    const results: PreparedImportMatchResult[] = [];

    for (const item of inputItems) {
      const ai = aiByRowId.get(item.rowId);
      const standardizedName = ai?.standardizedName ?? item.rawName;
      const familyGroup = ai?.familyGroup ?? null;
      const cleanBarcode = item.barcode.trim();

      let matchedProduct: PreparedImportMatchResult["matchedProduct"] = null;
      let matchReason: PreparedImportMatchResult["matchReason"] = "none";
      let matchConfidence = 0;

      // 1° Prioridad: Coincidencia exacta por código de barras
      if (cleanBarcode.length > 0) {
        const [exact] = await db
          .select({
            id: products.id,
            name: products.name,
            barcode: products.barcode,
            familyGroup: products.familyGroup,
            costNet: products.costNet,
            salePriceGross: products.salePriceGross,
            stock: products.stock,
          })
          .from(products)
          .where(
            and(
              eq(products.storeId, store.id),
              eq(products.isActive, true),
              eq(products.barcode, cleanBarcode)
            )
          )
          .limit(1);

        if (exact) {
          matchedProduct = exact;
          matchReason = "barcode";
          matchConfidence = 1;
          claimedProductIds.add(exact.id);
        }
      }

      // 2° Prioridad: Similitud difusa pg_trgm + tokens con guardia de variante y tamaño
      if (!matchedProduct) {
        const trgmRes = await db.execute<TrgmCandidateRow>(sql`
          SELECT
            id,
            name,
            barcode,
            family_group,
            cost_net,
            sale_price_gross,
            stock,
            GREATEST(
              similarity(lower(name), lower(${standardizedName})),
              similarity(lower(name), lower(${item.rawName})),
              word_similarity(lower(${standardizedName}), lower(name)) * 0.9
            ) AS sim_score
          FROM products
          WHERE store_id = ${store.id}::uuid
            AND is_active = true
          ORDER BY sim_score DESC
          LIMIT 5
        `);

        for (const cand of trgmRes.rows) {
          const candId = Number(cand.id);
          if (claimedProductIds.has(candId)) continue;

          // Verificar compatibilidad estricta de tamaño y variante (Zero vs Original, c/g vs s/g)
          if (!areVariantsCompatible(standardizedName, cand.name)) {
            continue;
          }

          const trgmScore = Number(cand.sim_score);
          const tokenScore = Math.max(
            computeTokenSimilarity(standardizedName, cand.name),
            computeTokenSimilarity(item.rawName, cand.name)
          );
          const combinedScore = Math.max(
            trgmScore,
            trgmScore * 0.5 + tokenScore * 0.5
          );

          if (trgmScore >= 0.52 || tokenScore >= 0.75) {
            matchedProduct = {
              id: candId,
              name: cand.name,
              barcode: cand.barcode,
              familyGroup: cand.family_group,
              costNet: Number(cand.cost_net),
              salePriceGross: Number(cand.sale_price_gross),
              stock: Number(cand.stock),
            };
            matchReason = "name_similarity";
            matchConfidence = Math.round(combinedScore * 100) / 100;
            claimedProductIds.add(candId);
            break;
          }
        }
      }

      const classification = classifyEleventaProduct(
        `${item.rawName} ${standardizedName}`
      );
      const originalClass = classifyEleventaProduct(item.rawName);
      const finalClass = originalClass.unlimitedStock
        ? originalClass
        : classification;

      results.push({
        rowId: item.rowId,
        originalName: item.rawName,
        standardizedName,
        familyGroup,
        unlimitedStock: finalClass.unlimitedStock,
        isBulk: finalClass.isBulk,
        action: matchedProduct ? "update_existing" : "create_new",
        matchReason,
        matchConfidence,
        matchedProduct,
      });
    }

    return NextResponse.json(
      {
        results,
        modelUsed: aiResult.modelUsed,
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
    if (err instanceof FeatureDisabledError) {
      return featureDisabledResponse(err);
    }
    console.error("[POST /api/products/prepare-import] Error:", err);
    return NextResponse.json(
      {
        error: toSafeClientErrorMessage(
          err,
          "No fue posible analizar y cruzar el archivo. Intenta nuevamente."
        ),
      },
      { status: 500 }
    );
  }
}
