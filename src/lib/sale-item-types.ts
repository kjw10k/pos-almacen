export const SALE_ITEM_TYPES = [
  "CATALOG",
  "AD_HOC",
  "DEPOSIT",
  "SERVICE",
] as const;

export type SaleItemType = (typeof SALE_ITEM_TYPES)[number];
export type CommonSaleItemType = Exclude<SaleItemType, "CATALOG">;

export const SALE_ITEM_TYPE_LABELS: Record<SaleItemType, string> = {
  CATALOG: "Catálogo",
  AD_HOC: "Vario",
  DEPOSIT: "Envase",
  SERVICE: "Servicio",
};

export const SALE_ITEM_DEFAULT_DEPARTMENTS: Record<CommonSaleItemType, string> =
  {
    AD_HOC: "Productos Varios",
    DEPOSIT: "Envases Retornables",
    SERVICE: "Recargas y Servicios",
  };

export function isSaleItemType(value: unknown): value is SaleItemType {
  return (
    typeof value === "string" &&
    (SALE_ITEM_TYPES as readonly string[]).includes(value)
  );
}

export function normalizeSaleItemType(
  value: unknown,
  productId: number | null
): SaleItemType {
  if (productId !== null) return "CATALOG";
  if (isSaleItemType(value) && value !== "CATALOG") {
    return value;
  }
  return "AD_HOC";
}

export interface QuickCommonItemPreset {
  id: string;
  label: string;
  description: string;
  itemType: CommonSaleItemType;
  fixedPriceGross: number | null;
  defaultCommissionPercent?: number | null;
}

export function buildQuickCommonItemLabel(
  description: string,
  fixedPriceGross: number | null
): string {
  const clean = description.trim();
  if (fixedPriceGross !== null && fixedPriceGross >= 1) {
    const formatted = `$${Math.round(fixedPriceGross).toLocaleString("es-CL")}`;
    const suffix = ` (${formatted})`;
    const maxDescLen = Math.max(8, 60 - suffix.length);
    return `${clean.slice(0, maxDescLen)}${suffix}`;
  }
  return clean.slice(0, 60);
}

export const DEFAULT_QUICK_COMMON_ITEMS: readonly QuickCommonItemPreset[] = [
  {
    id: "envase-15",
    label: "Envase 1.5L ($500)",
    description: "Envase retornable 1.5L",
    itemType: "DEPOSIT",
    fixedPriceGross: 500,
  },
  {
    id: "envase-20",
    label: "Envase 2L ($700)",
    description: "Envase retornable 2L",
    itemType: "DEPOSIT",
    fixedPriceGross: 700,
  },
  {
    id: "bolsa",
    label: "Bolsa ($100)",
    description: "Bolsa",
    itemType: "AD_HOC",
    fixedPriceGross: 100,
  },
  {
    id: "recarga",
    label: "Recarga de cuenta",
    description: "Recarga de cuenta",
    itemType: "SERVICE",
    fixedPriceGross: null,
    defaultCommissionPercent: 4,
  },
];
