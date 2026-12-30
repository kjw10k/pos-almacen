import { and, count, eq, gte, sql } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { invoiceAiScans, products, supplierInvoices } from "@/db/schema";
import { getActiveStore, StoreAuthError } from "@/db/store";
import {
  extractInvoiceWithGemini,
  InvoiceExtractionTimeoutError,
  isSupportedInvoiceMime,
} from "@/lib/gemini-invoice";
import type {
  ExtractedInvoiceDraft,
  ExtractedInvoiceItemDraft,
  ProductMatchCandidate,
} from "@/lib/invoice-types";
import { toSafeClientErrorMessage } from "@/lib/sanitize";
import {
  normalizeSupplierRut,
  normalizeSupplierSku,
} from "@/lib/supplier-utils";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_FILE_BYTES = 12 * 1024 * 1024; // 12 MB
const AUTO_MATCH_THRESHOLD = 0.42;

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

function suggestSalePriceGross(effectiveUnitCostNet: number): number {
  if (effectiveUnitCostNet <= 0) return 0;
  // Sugerencia por defecto: +30% sobre costo neto + 19% IVA (entero CLP)
  return Math.max(1, Math.round(effectiveUnitCostNet * 1.3 * 1.19));
}

type TrgmRow = {
  id: number | string;
  name: string;
  barcode: string | null;
  cost_net: number;
  sale_price_gross: number;
  pricing_mode: string;
  target_margin_percent: number;
  stock: number;
  min_stock: number;
  sim_score: number | string;
};

type AliasMatchRow = {
  id: number | string;
  name: string;
  barcode: string | null;
  cost_net: number;
  sale_price_gross: number;
  pricing_mode: string;
  target_margin_percent: number;
  stock: number;
  min_stock: number;
  units_per_pack: number;
  unpack_to_units: boolean;
  match_score: number | string;
};

export async function POST(request: NextRequest) {
  try {
    const contentType = request.headers.get("content-type") ?? "";
    let base64Data = "";
    let mimeType = "";

    if (contentType.includes("multipart/form-data")) {
      const formData = await request.formData();
      const file = formData.get("file");
      if (!(file instanceof File)) {
        return NextResponse.json(
          { error: "Debes adjuntar una foto o archivo PDF de la factura." },
          { status: 400 }
        );
      }
      if (file.size === 0 || file.size > MAX_FILE_BYTES) {
        return NextResponse.json(
          {
            error:
              "El archivo supera el límite de 12 MB o está vacío. Intenta nuevamente.",
          },
          { status: 400 }
        );
      }
      mimeType = file.type || "image/jpeg";
      const arrayBuffer = await file.arrayBuffer();
      base64Data = Buffer.from(arrayBuffer).toString("base64");
    } else {
      const body = (await request.json().catch(() => null)) as {
        base64Data?: unknown;
        mimeType?: unknown;
      } | null;

      if (
        !body ||
        typeof body.base64Data !== "string" ||
        typeof body.mimeType !== "string"
      ) {
        return NextResponse.json(
          { error: "Falta la imagen o documento PDF para analizar." },
          { status: 400 }
        );
      }

      const rawData = body.base64Data.includes(",")
        ? body.base64Data.slice(body.base64Data.indexOf(",") + 1)
        : body.base64Data;

      const approxBytes = Math.ceil((rawData.length * 3) / 4);
      if (approxBytes === 0 || approxBytes > MAX_FILE_BYTES) {
        return NextResponse.json(
          { error: "El archivo es demasiado grande (máximo 12 MB) o está vacío." },
          { status: 400 }
        );
      }

      base64Data = rawData;
      mimeType = body.mimeType;
    }

    if (!isSupportedInvoiceMime(mimeType)) {
      return NextResponse.json(
        {
          error: `Formato no soportado (${mimeType}). Usa foto JPG, PNG, WEBP, HEIC o PDF.`,
        },
        { status: 400 }
      );
    }

    // 0° Verificar sesión activa y cuota mensual de facturas IA ANTES de llamar a Gemini
    const store = await getActiveStore();
    const monthStart = getChileMonthStartUtc();
    const [[confirmedRow], [scansRow]] = await Promise.all([
      db
        .select({ total: count() })
        .from(supplierInvoices)
        .where(
          and(
            eq(supplierInvoices.storeId, store.id),
            gte(supplierInvoices.createdAt, monthStart)
          )
        ),
      db
        .select({ total: count() })
        .from(invoiceAiScans)
        .where(
          and(
            eq(invoiceAiScans.storeId, store.id),
            gte(invoiceAiScans.createdAt, monthStart)
          )
        ),
    ]);

    const usedThisMonth = Math.max(
      Number(confirmedRow?.total ?? 0),
      Number(scansRow?.total ?? 0)
    );
    const monthlyLimit = store.monthlyInvoiceLimit ?? 200;

    if (usedThisMonth >= monthlyLimit) {
      return NextResponse.json(
        {
          error: `Has alcanzado tu cuota mensual de ${monthlyLimit} facturas con IA (${usedThisMonth}/${monthlyLimit}). Contacta al administrador para ampliar tu plan o espera al próximo mes.`,
        },
        { status: 429, headers: { "Cache-Control": "no-store" } }
      );
    }

    // Registrar consumo de escaneo IA antes de invocar a Gemini para proteger la API Key
    await db.insert(invoiceAiScans).values({ storeId: store.id });

    // Etapa 1: Extracción estructurada con Gemini (SIN tocar stock)
    const extracted = await extractInvoiceWithGemini({
      base64Data,
      mimeType,
    });

    const normalizedRut = normalizeSupplierRut(extracted.parsed.supplier_rut);

    // Cruce inteligente contra Neon:
    // 0° Memoria aprendida del proveedor (supplier_product_aliases)
    // 1° Código de barras exacto en products
    // 2° Similitud difusa de nombre con pg_trgm
    const matchedItems: ExtractedInvoiceItemDraft[] = [];

    for (let idx = 0; idx < extracted.parsed.items.length; idx++) {
      const item = extracted.parsed.items[idx];
      const candidates: ProductMatchCandidate[] = [];
      const normalizedSku = normalizeSupplierSku(item.code);
      const cleanUnitName =
        item.clean_unit_name && item.clean_unit_name.length > 0
          ? item.clean_unit_name
          : item.description;

      // 0° Prioridad: Alias aprendido de facturas anteriores de este proveedor (incluye preferencia de desglose)
      const aliasResult = await db.execute<AliasMatchRow>(sql`
        SELECT DISTINCT ON (p.id)
          p.id,
          p.name,
          p.barcode,
          p.cost_net,
          p.sale_price_gross,
          p.pricing_mode,
          p.target_margin_percent,
          p.stock,
          p.min_stock,
          a.units_per_pack,
          a.unpack_to_units,
          scored.match_score
        FROM (
          SELECT
            a.id AS alias_id,
            a.product_id,
            a.store_id,
            a.units_per_pack,
            a.unpack_to_units,
            a.updated_at,
            CASE
              WHEN ${normalizedSku}::text IS NOT NULL
                   AND a.supplier_sku IS NOT NULL
                   AND lower(a.supplier_sku) = lower(${normalizedSku}::text)
                   AND (
                     (${normalizedRut}::text IS NOT NULL AND a.supplier_rut = ${normalizedRut}::text)
                     OR (${normalizedRut}::text IS NULL AND a.supplier_rut IS NULL)
                   )
                THEN 1.00
              WHEN lower(trim(a.supplier_description)) = lower(trim(${item.description}))
                   AND (
                     (${normalizedRut}::text IS NOT NULL AND a.supplier_rut = ${normalizedRut}::text)
                     OR (${normalizedRut}::text IS NULL)
                   )
                THEN 0.99
              WHEN ${normalizedSku}::text IS NOT NULL
                   AND a.supplier_sku IS NOT NULL
                   AND lower(a.supplier_sku) = lower(${normalizedSku}::text)
                THEN 0.95
              WHEN (${normalizedRut}::text IS NOT NULL AND a.supplier_rut = ${normalizedRut}::text)
                   AND similarity(lower(a.supplier_description), lower(${item.description})) >= 0.65
                THEN similarity(lower(a.supplier_description), lower(${item.description})) * 0.96
              ELSE 0
            END AS match_score
          FROM supplier_product_aliases a
          WHERE a.store_id = ${store.id}::uuid
        ) AS scored
        INNER JOIN supplier_product_aliases a ON a.id = scored.alias_id
        INNER JOIN products p
          ON p.id = scored.product_id
         AND p.store_id = scored.store_id
        WHERE p.is_active = true
          AND scored.match_score > 0
        ORDER BY p.id, scored.match_score DESC, scored.updated_at DESC
        LIMIT 2
      `);

      const sortedAliasRows = [...aliasResult.rows].sort(
        (a, b) => Number(b.match_score) - Number(a.match_score)
      );
      const bestAliasRow = sortedAliasRows[0] ?? null;

      for (const row of sortedAliasRows) {
        const numericId = Number(row.id);
        const score = Number(row.match_score);
        if (!candidates.some((c) => c.id === numericId)) {
          candidates.push({
            id: numericId,
            name: row.name,
            barcode: row.barcode,
            costNet: Number(row.cost_net),
            salePriceGross: Number(row.sale_price_gross),
            pricingMode:
              row.pricing_mode === "fixed_suggested"
                ? "fixed_suggested"
                : "margin",
            targetMarginPercent: Number(row.target_margin_percent ?? 30),
            stock: Number(row.stock),
            minStock: Number(row.min_stock),
            similarityScore: Math.round(score * 100) / 100,
            matchReason: "supplier_alias",
          });
        }
      }

      // 1° Prioridad: coincidencia exacta por código de barras en products
      if (normalizedSku) {
        const exactRows = await db
          .select({
            id: products.id,
            name: products.name,
            barcode: products.barcode,
            costNet: products.costNet,
            salePriceGross: products.salePriceGross,
            pricingMode: products.pricingMode,
            targetMarginPercent: products.targetMarginPercent,
            stock: products.stock,
            minStock: products.minStock,
          })
          .from(products)
          .where(
            and(
              eq(products.storeId, store.id),
              eq(products.isActive, true),
              eq(products.barcode, normalizedSku)
            )
          )
          .limit(1);

        if (
          exactRows[0] &&
          !candidates.some((c) => c.id === exactRows[0].id)
        ) {
          candidates.push({
            ...exactRows[0],
            pricingMode:
              exactRows[0].pricingMode === "fixed_suggested"
                ? "fixed_suggested"
                : "margin",
            similarityScore: 1,
            matchReason: "barcode",
          });
        }
      }

      // 2° Prioridad: similitud difusa de nombre usando pg_trgm en Neon Postgres (descripción y nombre unitario limpio)
      const trgmResult = await db.execute<TrgmRow>(sql`
        SELECT
          id,
          name,
          barcode,
          cost_net,
          sale_price_gross,
          pricing_mode,
          target_margin_percent,
          stock,
          min_stock,
          GREATEST(
            similarity(lower(name), lower(${item.description})),
            similarity(lower(name), lower(${cleanUnitName})),
            word_similarity(lower(${cleanUnitName}), lower(name)) * 0.92,
            word_similarity(lower(name), lower(${cleanUnitName})) * 0.92
          ) AS sim_score
        FROM products
        WHERE store_id = ${store.id}::uuid
          AND is_active = true
        ORDER BY sim_score DESC
        LIMIT 4
      `);

      for (const row of trgmResult.rows) {
        const numericId = Number(row.id);
        const score = Number(row.sim_score);
        if (
          score >= 0.18 &&
          !candidates.some((c) => c.id === numericId)
        ) {
          candidates.push({
            id: numericId,
            name: row.name,
            barcode: row.barcode,
            costNet: Number(row.cost_net),
            salePriceGross: Number(row.sale_price_gross),
            pricingMode:
              row.pricing_mode === "fixed_suggested"
                ? "fixed_suggested"
                : "margin",
            targetMarginPercent: Number(row.target_margin_percent ?? 30),
            stock: Number(row.stock),
            minStock: Number(row.min_stock),
            similarityScore: Math.round(score * 100) / 100,
            matchReason: "name_similarity",
          });
        }
      }

      const best = candidates[0] ?? null;
      const shouldAutoMatch =
        best !== null &&
        (best.matchReason === "supplier_alias" ||
          best.matchReason === "barcode" ||
          best.similarityScore >= AUTO_MATCH_THRESHOLD);

      const isBulkKg = Boolean(item.is_bulk_kg && item.weight_kg && item.weight_kg > 0);
      const weightKg = isBulkKg ? item.weight_kg : null;

      const lineTotalNet = isBulkKg && weightKg
        ? item.line_total_net > 0
          ? item.line_total_net
          : Math.max(0, Math.round(weightKg * item.unit_cost_net - item.discount_net))
        : Math.max(0, item.quantity * item.unit_cost_net - item.discount_net);

      // Resolver preferencia de Display/Pack (memoria del proveedor tiene prioridad sobre heurística IA)
      const hasRememberedAlias =
        best !== null &&
        best.matchReason === "supplier_alias" &&
        bestAliasRow !== null;
      const rememberedUnits = hasRememberedAlias
        ? Math.max(1, Number(bestAliasRow.units_per_pack ?? 1))
        : 1;
      const rememberedUnpack = hasRememberedAlias
        ? Boolean(bestAliasRow.unpack_to_units)
        : false;

      const resolvedUnitsPerPack = isBulkKg
        ? 1
        : hasRememberedAlias && rememberedUnpack && rememberedUnits > 1
          ? rememberedUnits
          : Math.max(1, item.units_per_pack, rememberedUnits);
      const suggestedUnpackToUnits =
        !isBulkKg && rememberedUnpack && resolvedUnitsPerPack > 1;

      const effectiveUnitCost =
        isBulkKg && weightKg && weightKg > 0
          ? Math.max(0, Math.round(lineTotalNet / weightKg))
          : item.quantity > 0
            ? Math.round(
                lineTotalNet /
                  (suggestedUnpackToUnits
                    ? item.quantity * resolvedUnitsPerPack
                    : item.quantity)
              )
            : item.unit_cost_net;

      matchedItems.push({
        tempId: `inv-item-${idx}-${crypto.randomUUID().slice(0, 8)}`,
        rawCode: item.code,
        rawDescription: item.description,
        cleanUnitName,
        unitsPerPack: resolvedUnitsPerPack,
        suggestedUnpackToUnits,
        unpackFromMemory: !isBulkKg && hasRememberedAlias && rememberedUnpack,
        hasSupplierAlias: hasRememberedAlias,
        isBulkKg,
        weightKg,
        quantity: item.quantity,
        unitCostNet: isBulkKg ? effectiveUnitCost : item.unit_cost_net,
        discountNet: item.discount_net,
        lineTotalNet,
        suggestedAction: shouldAutoMatch ? "match_existing" : "create_new",
        suggestedProductId: shouldAutoMatch && best ? best.id : null,
        matchConfidence: best ? best.similarityScore : 0,
        matchReason: best ? best.matchReason : "none",
        candidates: candidates.slice(0, 4),
        suggestedSalePriceGross: suggestSalePriceGross(effectiveUnitCost),
      });
    }

    const responseDraft: ExtractedInvoiceDraft = {
      supplierName: extracted.parsed.supplier_name,
      supplierRut: extracted.parsed.supplier_rut,
      folioNumber: extracted.parsed.folio_number,
      invoiceDate: extracted.parsed.invoice_date,
      netTotal: extracted.netTotal,
      taxTotal: extracted.taxTotal,
      grossTotal: extracted.grossTotal,
      items: matchedItems,
      modelUsed: extracted.modelUsed,
    };

    return NextResponse.json(responseDraft, {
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
    console.error("[POST /api/invoices/extract] Error:", err);
    if (err instanceof InvoiceExtractionTimeoutError) {
      return NextResponse.json(
        { error: err.message },
        { status: 504, headers: { "Cache-Control": "no-store" } }
      );
    }
    const message = toSafeClientErrorMessage(
      err,
      "No fue posible analizar la factura con IA. Intenta nuevamente."
    );
    return NextResponse.json(
      { error: message },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
