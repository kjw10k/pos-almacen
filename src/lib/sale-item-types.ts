export const SALE_ITEM_TYPES = [
  "CATALOG",
  "AD_HOC",
  "DEPOSIT",
] as const;

export const MAX_COMMON_ITEM_PRICE_CLP = 50_000_000;
export const MAX_COMMON_ITEM_QTY = 10_000;

export type SaleItemType = (typeof SALE_ITEM_TYPES)[number];
export type CommonSaleItemType = Exclude<SaleItemType, "CATALOG">;

export const CASH_MOVEMENT_TYPES = [
  "deposit_return",
  "cash_in",
  "cash_out",
] as const;

export type CashMovementType = (typeof CASH_MOVEMENT_TYPES)[number];

export const CASH_MOVEMENT_TYPE_LABELS: Record<CashMovementType, string> = {
  deposit_return: "Devolución garantía",
  cash_in: "Entrada de efectivo",
  cash_out: "Salida de efectivo",
};

export const SALE_ITEM_TYPE_LABELS: Record<SaleItemType, string> = {
  CATALOG: "Catálogo",
  AD_HOC: "Vario",
  DEPOSIT: "Envase",
};

export const SALE_ITEM_DEFAULT_DEPARTMENTS: Record<CommonSaleItemType, string> =
  {
    AD_HOC: "Productos Varios",
    DEPOSIT: "Envases Retornables",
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
];
