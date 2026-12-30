export interface FamilyPriceItemLike {
  id: string | number;
  name: string;
  familyGroup?: string | null;
  salePriceGross: number;
  ignorePriceAlert?: boolean;
}

export interface FamilyPriceMismatch<T extends FamilyPriceItemLike> {
  familyKey: string;
  familyName: string;
  minPrice: number;
  maxPrice: number;
  gap: number;
  items: T[];
}

export function normalizeFamilyKey(familyGroup: string | null | undefined): string {
  if (!familyGroup) return "";
  return familyGroup
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

const SIZE_UNIT_REGEX =
  /\b(\d+(?:[.,]\d+)?)\s*(ml|cc|l|lt|lts|litros?|g|gr|grs|kg|kilos?|cm|mm|m)\b/i;

const DIMENSION_REGEX = /\b(\d{1,4})\s*[x×]\s*(\d{1,4})(?:\s*(?:cm|mm))?\b/i;

const UNIT_COUNT_REGEX =
  /\b(?:(?:bandeja|pack|caja|display|bolsa|paquete|set|blister|sobre|x)\s*(\d{1,4})\b|(\d{1,4})\s*(?:un|u|und|unidades?|huevos?|rollos?|bolsas?|sobres?|paquetes?|hojas?|servilletas?|toallas?|panales?|pañales?|tabletas?|capsulas?)\b)/i;

const MATERIAL_OR_TYPE_TOKENS = [
  "metalico",
  "recargable",
  "desechable",
  "electrico",
  "electronico",
  "piedra",
  "plastico",
  "madera",
  "acero",
  "aluminio",
  "vidrio",
  "silicona",
  "algodon",
  "microfibra",
  "camiseta",
  "basura",
  "ziploc",
  "hermetica",
  "liquido",
  "polvo",
  "barra",
  "gel",
  "spray",
  "aerosol",
  "espuma",
  "gotas",
  "tabletas",
  "capsulas",
  "sobremesa",
  "soplete",
] as const;

/**
 * Extrae el tamaño y unidad exactos normalizados desde un nombre de producto
 * (ej. "300 g", "780 ml", "1.5 L", "400 g", "108 g").
 */
export function extractExactSizeAndUnit(text: string): {
  display: string;
  key: string;
} | null {
  const match = text.match(SIZE_UNIT_REGEX);
  if (!match) return null;

  const rawNum = match[1].replace(",", ".");
  const parsed = Number.parseFloat(rawNum);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  const numStr = String(parsed);

  const rawUnit = match[2].toLowerCase();
  let unit = rawUnit;
  if (rawUnit === "cc" || rawUnit === "ml") unit = "ml";
  else if (rawUnit.startsWith("l")) unit = "L";
  else if (rawUnit === "gr" || rawUnit === "grs" || rawUnit === "g") unit = "g";
  else if (rawUnit.startsWith("k")) unit = "kg";

  return {
    display: `${numStr} ${unit}`,
    key: `${numStr}${unit.toLowerCase()}`,
  };
}

/**
 * Extrae medidas dimensionales exactas (ej. "50x70", "80x120").
 */
export function extractDimensionSignature(text: string): {
  display: string;
  key: string;
} | null {
  const match = text.match(DIMENSION_REGEX);
  if (!match) return null;
  const a = Number.parseInt(match[1], 10);
  const b = Number.parseInt(match[2], 10);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) {
    return null;
  }
  return {
    display: `${a}x${b}`,
    key: `${a}x${b}`,
  };
}

/**
 * Extrae la cantidad exacta de unidades en bandejas/packs (ej. Bandeja 16 Huevos vs Bandeja 30 Huevos).
 */
export function extractUnitCountSignature(text: string): {
  display: string;
  key: string;
} | null {
  // No confundir medidas dimensionales (50x70) con cantidad de unidades
  const withoutDims = text.replace(DIMENSION_REGEX, " ");
  const match = withoutDims.match(UNIT_COUNT_REGEX);
  if (!match) return null;
  const raw = match[1] ?? match[2];
  const n = raw ? Number.parseInt(raw, 10) : 0;
  if (!Number.isFinite(n) || n <= 1) return null;
  return {
    display: `${n} un`,
    key: `cnt:${n}`,
  };
}

/**
 * Extrae rasgos de material / tipo funcional (ej. "metalico", "recargable", "liquido", "polvo").
 */
export function extractMaterialTypeSignature(text: string): string[] {
  const norm = normalizeFamilyKey(text);
  if (!norm) return [];
  const words = new Set(norm.replace(/[^a-z0-9\s]/g, " ").split(" "));
  const hits: string[] = [];
  for (const token of MATERIAL_OR_TYPE_TOKENS) {
    if (words.has(token)) hits.push(token);
  }
  return hits.sort();
}

const GENERIC_CATEGORY_ONLY_NAMES = new Set([
  "bebida",
  "bebidas",
  "agua",
  "aguas",
  "galleta",
  "galletas",
  "oblea",
  "obleas",
  "endulzante",
  "endulzantes",
  "yogurt",
  "yogur",
  "leche",
  "jugo",
  "jugos",
  "helado",
  "helados",
  "chocolate",
  "chocolates",
  "abarrotes",
  "lacteos",
  "snacks",
  "confites",
  "panaderia",
  "conserva",
  "conservas",
  "mariscos",
  "surtido de mariscos",
  "jabon",
  "jabones",
  "encendedor",
  "encendedores",
  "bolsa",
  "bolsas",
  "bolsa basura",
  "bolsa de basura",
  "bolsas de basura",
  "huevo",
  "huevos",
  "bandeja huevos",
  "bandeja de huevos",
  "shampoo",
  "detergente",
  "cloro",
  "papel higienico",
]);

function stripFormatTokensToBase(text: string): string {
  const norm = normalizeFamilyKey(text);
  if (!norm) return "";
  let cleaned = norm
    .replace(DIMENSION_REGEX, " ")
    .replace(SIZE_UNIT_REGEX, " ")
    .replace(/\b\d+\s*(?:un|u|und|unidades?)\b/gi, " ");
  for (const mat of MATERIAL_OR_TYPE_TOKENS) {
    cleaned = cleaned.replace(new RegExp(`\\b${mat}\\b`, "g"), " ");
  }
  return cleaned.replace(/\s+/g, " ").trim();
}

function isGenericUnbrandedFamily(text: string): boolean {
  const norm = normalizeFamilyKey(text);
  if (!norm) return true;
  if (GENERIC_CATEGORY_ONLY_NAMES.has(norm)) return true;
  const base = stripFormatTokensToBase(norm);
  if (!base || GENERIC_CATEGORY_ONLY_NAMES.has(base)) return true;
  return false;
}

/**
 * Guardia determinista post-IA para garantizar las reglas ultra estrictas de family_group:
 * 1. Rechaza categorías genéricas sin marca/formato ("Jabón 90 g", "Encendedor", "Bolsa Basura", "Bandeja Huevos").
 * 2. Exige coincidencia exacta de Tamaño/Unidad (300 g ≠ 780 ml), Medidas (50x70 ≠ 80x120),
 *    Cantidad de unidades (16 huevos ≠ 30 huevos) y Material/Tipo (Recargable ≠ Metálico).
 */
export function enforceStrictFamilyGroup(
  cleanName: string,
  candidateFamilyGroup: string | null | undefined
): string | null {
  const rawFamily = candidateFamilyGroup?.trim() ?? "";
  if (!rawFamily) return null;

  if (isGenericUnbrandedFamily(rawFamily)) {
    return null;
  }

  let adjusted = rawFamily;

  // 1. Medidas dimensionales exactas (ej. Bolsa 50x70 ≠ Bolsa 80x120)
  const nameDim = extractDimensionSignature(cleanName);
  const famDim = extractDimensionSignature(adjusted);
  if (nameDim) {
    if (!famDim) {
      adjusted = `${adjusted} ${nameDim.display}`.trim();
    } else if (famDim.key !== nameDim.key) {
      adjusted = adjusted
        .replace(DIMENSION_REGEX, nameDim.display)
        .replace(/\s+/g, " ")
        .trim();
    }
  }

  // 2. Tamaño y unidad exactos (ej. 300 g ≠ 780 ml)
  const nameSize = extractExactSizeAndUnit(cleanName);
  const famSize = extractExactSizeAndUnit(adjusted);
  if (nameSize) {
    if (!famSize) {
      adjusted = `${adjusted} ${nameSize.display}`.trim();
    } else if (famSize.key !== nameSize.key) {
      adjusted = adjusted
        .replace(SIZE_UNIT_REGEX, nameSize.display)
        .replace(/\s+/g, " ")
        .trim();
    }
  }

  // 3. Cantidad de unidades en bandejas/packs (ej. Bandeja 16 Huevos ≠ Bandeja 30 Huevos)
  const nameCount = extractUnitCountSignature(cleanName);
  const famCount = extractUnitCountSignature(adjusted);
  if (nameCount && (!famCount || famCount.key !== nameCount.key)) {
    adjusted = `${adjusted} ${nameCount.display}`.trim();
  }

  // 4. Material o tipo funcional (ej. Encendedor Recargable ≠ Encendedor Metálico)
  const nameMaterials = extractMaterialTypeSignature(cleanName);
  const famMaterials = extractMaterialTypeSignature(adjusted);
  const missingMaterials = nameMaterials.filter(
    (m) => !famMaterials.includes(m)
  );
  if (missingMaterials.length > 0) {
    const capitalized = missingMaterials.map(
      (m) => m.charAt(0).toUpperCase() + m.slice(1)
    );
    adjusted = `${adjusted} ${capitalized.join(" ")}`.trim();
  }

  const finalNorm = normalizeFamilyKey(adjusted);
  if (!finalNorm || isGenericUnbrandedFamily(finalNorm)) {
    return null;
  }

  const familyTokens = finalNorm.split(" ").filter(Boolean);
  if (familyTokens.length < 2) {
    return null;
  }

  return adjusted.slice(0, 120);
}

/**
 * Construye una firma de compatibilidad física del producto (tamaño/unidad, medidas,
 * cantidad de unidades y material/tipo) para garantizar que jamás se mezclen en una
 * alerta de nivelación de precios productos de distinto formato, medida o material.
 */
function buildItemCompatibilitySuffix(
  itemName: string,
  familyGroup: string
): { suffixKey: string; suffixLabel: string } {
  const parts: string[] = [];
  const labels: string[] = [];

  const itemDim = extractDimensionSignature(itemName);
  const famDim = extractDimensionSignature(familyGroup);
  if (itemDim && (!famDim || famDim.key !== itemDim.key)) {
    parts.push(`dim:${itemDim.key}`);
    labels.push(itemDim.display);
  }

  const itemSize = extractExactSizeAndUnit(itemName);
  const famSize = extractExactSizeAndUnit(familyGroup);
  if (itemSize && (!famSize || famSize.key !== itemSize.key)) {
    parts.push(`sz:${itemSize.key}`);
    labels.push(itemSize.display);
  }

  const itemCount = extractUnitCountSignature(itemName);
  const famCount = extractUnitCountSignature(familyGroup);
  if (itemCount && (!famCount || famCount.key !== itemCount.key)) {
    parts.push(itemCount.key);
    labels.push(itemCount.display);
  }

  const itemMats = extractMaterialTypeSignature(itemName);
  const famMats = extractMaterialTypeSignature(familyGroup);
  const diffMats = itemMats.filter((m) => !famMats.includes(m));
  if (diffMats.length > 0) {
    parts.push(`mat:${diffMats.join(",")}`);
    labels.push(diffMats.join(" "));
  }

  return {
    suffixKey: parts.join("|"),
    suffixLabel: labels.join(" "),
  };
}

/**
 * Detecta familias (family_group) que contienen 2 o más variantes con precios
 * de venta distintos (desfasados), excluyendo productos marcados con ignorePriceAlert
 * y garantizando que nunca se mezclen productos con distinta medida, unidad, cantidad o material.
 */
export function detectFamilyPriceMismatches<T extends FamilyPriceItemLike>(
  items: T[]
): FamilyPriceMismatch<T>[] {
  const groups = new Map<string, { label: string; items: T[] }>();

  for (const item of items) {
    if (item.ignorePriceAlert) continue;

    const baseKey = normalizeFamilyKey(item.familyGroup);
    if (!baseKey || isGenericUnbrandedFamily(baseKey)) continue;

    const { suffixKey, suffixLabel } = buildItemCompatibilitySuffix(
      item.name,
      item.familyGroup ?? ""
    );

    const effectiveKey = suffixKey ? `${baseKey}::${suffixKey}` : baseKey;
    const effectiveLabel = suffixLabel
      ? `${item.familyGroup!.trim()} (${suffixLabel})`
      : item.familyGroup!.trim();

    const existing = groups.get(effectiveKey);
    if (existing) {
      existing.items.push(item);
    } else {
      groups.set(effectiveKey, {
        label: effectiveLabel,
        items: [item],
      });
    }
  }

  const mismatches: FamilyPriceMismatch<T>[] = [];

  for (const [familyKey, group] of groups.entries()) {
    if (group.items.length < 2) continue;

    let minPrice = Number.POSITIVE_INFINITY;
    let maxPrice = Number.NEGATIVE_INFINITY;

    for (const item of group.items) {
      if (item.salePriceGross < minPrice) minPrice = item.salePriceGross;
      if (item.salePriceGross > maxPrice) maxPrice = item.salePriceGross;
    }

    if (minPrice !== maxPrice) {
      const sortedItems = [...group.items].sort(
        (a, b) => a.salePriceGross - b.salePriceGross
      );
      mismatches.push({
        familyKey,
        familyName: group.label,
        minPrice,
        maxPrice,
        gap: maxPrice - minPrice,
        items: sortedItems,
      });
    }
  }

  return mismatches.sort((a, b) => b.gap - a.gap);
}
