export interface ParsedUnitSize {
  grams: number | null;
  ml: number | null;
}

/**
 * Extrae el tamaño individual (en gramos o mililitros) desde la descripción de
 * una factura o nombre unitario limpio (ej. "20x190g" -> 190g, "6x1.5L" -> 1500ml,
 * "16x35g" -> 35g, "500 ml" -> 500ml).
 */
export function extractUnitSizeFromTexts(
  ...texts: Array<string | null | undefined>
): ParsedUnitSize {
  let grams: number | null = null;
  let ml: number | null = null;

  for (const raw of texts) {
    if (!raw) continue;
    const norm = raw
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/,/g, ".");

    // 1° Prioridad: patrón multiplicador explícito como "20x190g" o "16 x 35 gr" o "6x1.5l"
    const packMatch = norm.match(
      /\b\d+\s*[x*]\s*(\d+(?:\.\d+)?)\s*(kg|kilos?|k|grs?|g|ml|cc|lts?|litros?|l)\b/
    );
    // 2° Fallback: tamaño simple en el texto como "190 g", "500ml", "1.5 L"
    const singleMatch =
      packMatch ??
      norm.match(
        /\b(\d+(?:\.\d+)?)\s*(kg|kilos?|grs?|g|ml|cc|lts?|litros?|l)\b/
      );

    if (!singleMatch) continue;

    const value = Number.parseFloat(singleMatch[1]);
    const unit = singleMatch[2];
    if (!Number.isFinite(value) || value <= 0) continue;

    if (unit === "g" || unit === "gr" || unit === "grs") {
      grams = value;
      break;
    }
    if (unit === "kg" || unit === "kilo" || unit === "kilos" || unit === "k") {
      grams = value * 1000;
      break;
    }
    if (unit === "ml" || unit === "cc") {
      ml = value;
      break;
    }
    if (unit === "l" || unit === "lt" || unit === "lts" || unit === "litro" || unit === "litros") {
      ml = value * 1000;
      break;
    }
  }

  return { grams, ml };
}

/**
 * Regla inteligente para decidir si se muestra la alerta amarilla de
 * "Pack detectado — ¿Desglosar por unidad?" cuando unitsPerPack > 1 y aún
 * está en modo Caja/Display cerrado:
 *
 * Silencia la alerta amarilla ÚNICAMENTE cuando:
 * - Ya existe un alias guardado en supplier_product_aliases para este ítem, O
 * - a) El producto ya está asociado en Neon y su cost_net actual coincide (±35%)
 *      con el unit_cost_net sin dividir, O
 * - b) El formato individual es de tamaño mediano/grande (>= 80g o >= 200ml)
 *      y el costo dividido (unit_cost_net / units_per_pack) es menor a $120 CLP.
 *
 * En todos los demás casos con unitsPerPack > 1 (ej. bolsas de 100 chupetes a
 * $3.000 = $30 c/u, o displays de chocolates 16x35g a $8.250 = $516 c/u),
 * muestra la alerta amarilla activa.
 */
export function shouldShowPackUnpackAlert(params: {
  unitsPerPack: number;
  unpackToUnits: boolean;
  hasSupplierAlias: boolean;
  packUnitCostNet: number;
  rawDescription: string;
  cleanUnitName: string;
  linkedProductCostNet: number | null;
}): boolean {
  if (params.unitsPerPack <= 1 || params.unpackToUnits) {
    return false;
  }

  // Si ya existe un alias guardado en supplier_product_aliases, respetar la preferencia sin alertar
  if (params.hasSupplierAlias) {
    return false;
  }

  // Regla (a): producto ya asociado en Neon cuyo cost_net actual coincide (±35%) con el costo sin dividir
  if (
    params.linkedProductCostNet !== null &&
    params.linkedProductCostNet > 0 &&
    params.packUnitCostNet > 0
  ) {
    const relDiff =
      Math.abs(params.packUnitCostNet - params.linkedProductCostNet) /
      params.linkedProductCostNet;
    if (relDiff <= 0.35) {
      return false;
    }
  }

  // Regla (b): formato mediano/grande (>= 80g o >= 200ml) con costo dividido < $120 CLP
  const size = extractUnitSizeFromTexts(
    params.rawDescription,
    params.cleanUnitName
  );
  const isMediumOrLargeFormat =
    (size.grams !== null && size.grams >= 80) ||
    (size.ml !== null && size.ml >= 200);

  if (isMediumOrLargeFormat && params.packUnitCostNet > 0) {
    const dividedCost = params.packUnitCostNet / params.unitsPerPack;
    if (dividedCost < 120) {
      return false;
    }
  }

  return true;
}
