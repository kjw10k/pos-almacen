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
  /\b(\d+(?:[.,]\d+)?)\s*(ml|cc|l|lt|lts|litros?|g|gr|grs|kg|kilos?|un|u|und|unidades?)\b/i;

/**
 * Extrae el tamaño y unidad exactos normalizados desde un nombre de producto
 * (ej. "300 g", "780 ml", "1.5 L", "400 g", "108 g").
 * Conserva la unidad exacta para nunca mezclar g con ml ni tamaños distintos.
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
  else if (rawUnit.startsWith("u")) unit = "un";

  return {
    display: `${numStr} ${unit}`,
    key: `${numStr}${unit.toLowerCase()}`,
  };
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
]);

/**
 * Guardia determinista post-IA para garantizar las reglas estrictas de family_group:
 * 1. Si el producto tiene un tamaño y unidad exactos (ej. "300 g" vs "780 ml"),
 *    family_group DEBE contener exactamente ese mismo tamaño y unidad.
 * 2. Nunca permite categorías genéricas sin marca/formato (ej. "Bebidas", "Surtido de Mariscos").
 */
export function enforceStrictFamilyGroup(
  cleanName: string,
  candidateFamilyGroup: string | null | undefined
): string | null {
  const rawFamily = candidateFamilyGroup?.trim() ?? "";
  if (!rawFamily) return null;

  const normFamily = normalizeFamilyKey(rawFamily);
  if (!normFamily || GENERIC_CATEGORY_ONLY_NAMES.has(normFamily)) {
    return null;
  }

  const nameSize = extractExactSizeAndUnit(cleanName);
  const familySize = extractExactSizeAndUnit(rawFamily);

  // Si el producto declara tamaño+unidad exactos (ej. 780 ml), exigir que familyGroup
  // tenga EXACTAMENTE ese mismo tamaño y unidad (nunca mezclar 300 g con 780 ml).
  if (nameSize) {
    if (!familySize) {
      const withSize = `${rawFamily} ${nameSize.display}`.trim();
      return withSize.slice(0, 120);
    }
    if (familySize.key !== nameSize.key) {
      const baseWithoutWrongSize = rawFamily
        .replace(SIZE_UNIT_REGEX, "")
        .replace(/\s+/g, " ")
        .trim();
      if (!baseWithoutWrongSize) return null;
      return `${baseWithoutWrongSize} ${nameSize.display}`.slice(0, 120);
    }
  }

  // Si la familia quedó sin tamaño pero con 1 sola palabra genérica, descartar
  const familyTokens = normFamily.split(" ").filter(Boolean);
  if (familyTokens.length < 2) {
    return null;
  }

  return rawFamily.slice(0, 120);
}

/**
 * Detecta familias (family_group) que contienen 2 o más variantes con precios
 * de venta distintos (desfasados), excluyendo productos marcados con ignorePriceAlert
 * y garantizando que nunca se mezclen productos con distinto tamaño/unidad.
 */
export function detectFamilyPriceMismatches<T extends FamilyPriceItemLike>(
  items: T[]
): FamilyPriceMismatch<T>[] {
  const groups = new Map<string, { label: string; items: T[] }>();

  for (const item of items) {
    if (item.ignorePriceAlert) continue;

    const baseKey = normalizeFamilyKey(item.familyGroup);
    if (!baseKey) continue;

    // Guardia de seguridad adicional: si el nombre tiene un tamaño/unidad explícito
    // distinto al de la familia, separarlo por clave de tamaño para jamás mezclar 300 g y 780 ml
    const itemSize = extractExactSizeAndUnit(item.name);
    const familySize = extractExactSizeAndUnit(item.familyGroup ?? "");
    const effectiveKey =
      itemSize && (!familySize || familySize.key !== itemSize.key)
        ? `${baseKey}::${itemSize.key}`
        : baseKey;
    const effectiveLabel =
      itemSize && (!familySize || familySize.key !== itemSize.key)
        ? `${item.familyGroup!.trim()} (${itemSize.display})`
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
