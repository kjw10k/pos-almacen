import type { LocalProduct } from "@/lib/offline/db";

export type FilterMode = "active" | "perishables" | "low_stock" | "all";

export interface InventoryToast {
  type: "success" | "error";
  text: string;
  showRetryConflicts?: boolean;
}

export interface QuickPriceChange {
  product: LocalProduct;
  nextPrice: number;
  nextIsBulk: boolean;
}

export const DEFAULT_ALMACEN_DEPARTMENTS = [
  "Abarrotes",
  "Bebidas",
  "Lácteos",
  "Panadería",
  "Frutas y Verduras",
  "Fiambres y Quesos",
  "Helados",
  "Snacks y Confites",
  "Aseo y Limpieza",
  "Huevos",
] as const;

export const MOVEMENT_TYPE_LABELS: Record<
  string,
  { label: string; badgeClass: string }
> = {
  initial: {
    label: "Stock Inicial",
    badgeClass: "bg-slate-100 text-slate-700",
  },
  sale: { label: "Venta POS", badgeClass: "bg-sky-100 text-sky-800" },
  manual_entry: {
    label: "Entrada Mercadería",
    badgeClass: "bg-emerald-100 text-emerald-800",
  },
  adjustment: {
    label: "Ajuste / Merma",
    badgeClass: "bg-amber-100 text-amber-800",
  },
  invoice_entry: {
    label: "Factura IA",
    badgeClass: "bg-purple-100 text-purple-800",
  },
  void_reversal: {
    label: "Reversa Anulación",
    badgeClass: "bg-rose-100 text-rose-800",
  },
};
