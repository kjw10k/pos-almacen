import { NextRequest, NextResponse } from "next/server";
import {
  FeatureDisabledError,
  featureDisabledResponse,
  requireFeature,
  requireTenant,
  StoreAuthError,
} from "@/lib/tenant";

export const dynamic = "force-dynamic";

interface OpenFoodFactsProduct {
  product_name?: string;
  product_name_es?: string;
  brands?: string;
  quantity?: string;
}

interface OpenFoodFactsResponse {
  status?: number;
  product?: OpenFoodFactsProduct;
}

function composeCommercialName(product: OpenFoodFactsProduct): string | null {
  const baseName = (
    product.product_name_es?.trim() ||
    product.product_name?.trim() ||
    ""
  ).trim();

  if (!baseName) return null;

  const brand = product.brands?.split(",")[0]?.trim() ?? "";
  const quantity = product.quantity?.trim() ?? "";

  const lowerBase = baseName.toLowerCase();
  const parts: string[] = [];

  if (brand && !lowerBase.includes(brand.toLowerCase())) {
    parts.push(brand);
  }
  parts.push(baseName);

  if (
    quantity &&
    !lowerBase.includes(quantity.toLowerCase().replace(/\s+/g, "")) &&
    !lowerBase.includes(quantity.toLowerCase())
  ) {
    parts.push(quantity);
  }

  return parts.join(" ").replace(/\s+/g, " ").trim().slice(0, 150);
}

interface RouteContext {
  params: Promise<{ barcode: string }>;
}

/**
 * Consulta la API pública de Open Food Facts para sugerir el nombre comercial
 * de un producto a partir de su código de barras (EAN-13 / EAN-8 / UPC).
 */
export async function GET(_request: NextRequest, context: RouteContext) {
  try {
    const tenant = await requireTenant();
    requireFeature(tenant, "barcodeCamera");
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
    return NextResponse.json(
      { error: "Error verificando sesión." },
      { status: 500 }
    );
  }

  const { barcode } = await context.params;
  const cleanBarcode = barcode.replace(/[^\dA-Za-z-]/g, "").trim();

  if (cleanBarcode.length < 6 || cleanBarcode.length > 32) {
    return NextResponse.json(
      { found: false, barcode: cleanBarcode },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5000);

  try {
    const url = `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(cleanBarcode)}.json?fields=product_name,product_name_es,brands,quantity`;
    const res = await fetch(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": "POS-Almacen-Chile/1.0 (https://openfoodfacts.org)",
      },
      cache: "no-store",
      signal: controller.signal,
    });

    if (!res.ok) {
      return NextResponse.json(
        { found: false, barcode: cleanBarcode },
        { status: 200, headers: { "Cache-Control": "no-store" } }
      );
    }

    const data = (await res.json()) as OpenFoodFactsResponse;
    if (data.status !== 1 || !data.product) {
      return NextResponse.json(
        { found: false, barcode: cleanBarcode },
        { status: 200, headers: { "Cache-Control": "no-store" } }
      );
    }

    const suggestedName = composeCommercialName(data.product);
    if (!suggestedName) {
      return NextResponse.json(
        { found: false, barcode: cleanBarcode },
        { status: 200, headers: { "Cache-Control": "no-store" } }
      );
    }

    return NextResponse.json(
      {
        found: true,
        barcode: cleanBarcode,
        suggestedName,
        brand: data.product.brands?.trim() || null,
        quantity: data.product.quantity?.trim() || null,
      },
      { status: 200, headers: { "Cache-Control": "private, max-age=3600" } }
    );
  } catch {
    return NextResponse.json(
      { found: false, barcode: cleanBarcode },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } finally {
    clearTimeout(timeoutId);
  }
}
