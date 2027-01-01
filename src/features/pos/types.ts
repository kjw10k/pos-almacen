import type { PosLayout } from "@/config/verticals";
import type { LocalProduct } from "@/lib/offline/db";
import type { SaleItemType } from "@/lib/sale-item-types";

export type { PosLayout };

export interface CartLine {
  lineKey: string;
  productId: number | null;
  itemType?: SaleItemType;
  name: string;
  barcode: string | null;
  unitPriceGross: number;
  unitCostNet?: number | null;
  unitCommissionAmount?: number | null;
  quantity: number;
  isBulk: boolean;
  unlimitedStock: boolean;
  isCommon?: boolean;
  lineTotalGrossOverride?: number;
}

export interface PosFeedback {
  type: "success" | "error";
  text: string;
}

export interface RestockModalState {
  product: LocalProduct;
  desiredNextCartQty: number;
}
