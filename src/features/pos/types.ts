import type { PosLayout } from "@/config/verticals";
import type { LocalProduct } from "@/lib/offline/db";

export type { PosLayout };

export interface CartLine {
  productId: number;
  name: string;
  barcode: string | null;
  unitPriceGross: number;
  quantity: number;
  isBulk: boolean;
  unlimitedStock: boolean;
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
