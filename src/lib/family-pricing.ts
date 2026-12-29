export interface FamilyPriceItemLike {
  id: string | number;
  name: string;
  familyGroup?: string | null;
  salePriceGross: number;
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

/**
 * Detecta familias (family_group) que contienen 2 o más variantes con precios
 * de venta distintos (desfasados), ordenadas de mayor a menor brecha CLP.
 */
export function detectFamilyPriceMismatches<T extends FamilyPriceItemLike>(
  items: T[]
): FamilyPriceMismatch<T>[] {
  const groups = new Map<string, { label: string; items: T[] }>();

  for (const item of items) {
    const key = normalizeFamilyKey(item.familyGroup);
    if (!key) continue;

    const existing = groups.get(key);
    if (existing) {
      existing.items.push(item);
    } else {
      groups.set(key, {
        label: item.familyGroup!.trim(),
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
