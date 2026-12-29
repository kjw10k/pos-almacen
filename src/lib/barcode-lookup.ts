"use client";

export interface BarcodeLookupResult {
  found: boolean;
  barcode: string;
  suggestedName?: string;
  brand?: string | null;
  quantity?: string | null;
}

const lookupCache = new Map<string, BarcodeLookupResult>();

/**
 * Consulta Open Food Facts a través del proxy interno /api/barcode-lookup/[barcode]
 * con caché en memoria por sesión para sugerir el nombre oficial del producto.
 */
export async function lookupBarcodeProductName(
  rawBarcode: string
): Promise<BarcodeLookupResult> {
  const clean = rawBarcode.replace(/[^\dA-Za-z-]/g, "").trim();
  if (clean.length < 8) {
    return { found: false, barcode: clean };
  }

  const cached = lookupCache.get(clean);
  if (cached) {
    return cached;
  }

  try {
    const res = await fetch(
      `/api/barcode-lookup/${encodeURIComponent(clean)}`,
      { cache: "no-store" }
    );
    if (!res.ok) {
      return { found: false, barcode: clean };
    }

    const data = (await res.json()) as BarcodeLookupResult;
    lookupCache.set(clean, data);
    return data;
  } catch {
    return { found: false, barcode: clean };
  }
}
