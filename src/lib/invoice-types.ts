import type { PricingMode } from "./currency";

export type InvoiceMatchReason =
  | "supplier_alias"
  | "barcode"
  | "name_similarity";

export interface ProductMatchCandidate {
  id: number;
  name: string;
  barcode: string | null;
  costNet: number;
  salePriceGross: number;
  pricingMode: PricingMode;
  targetMarginPercent: number;
  stock: number;
  minStock: number;
  similarityScore: number;
  matchReason: InvoiceMatchReason;
}

export interface ExtractedInvoiceItemDraft {
  tempId: string;
  rawCode: string | null;
  rawDescription: string;
  cleanUnitName: string;
  /** Unidades por caja/display/pack (1 si es unidad simple; >1 si viene en display/caja) */
  unitsPerPack: number;
  /** true si el alias del proveedor recordó desglosar automáticamente por unidad */
  suggestedUnpackToUnits: boolean;
  /** true si unitsPerPack/unpackToUnits provienen de la memoria aprendida del proveedor */
  unpackFromMemory: boolean;
  /** true si ya existe un alias guardado en supplier_product_aliases para este producto/proveedor */
  hasSupplierAlias: boolean;
  /** true si la factura cobra esta línea por peso en kilogramos (ej. 11.2 kg de pollo) */
  isBulkKg: boolean;
  /** Kilos facturados (decimal, ej. 11.2) cuando isBulkKg = true */
  weightKg: number | null;
  quantity: number;
  unitCostNet: number;
  discountNet: number;
  lineTotalNet: number;
  /** Sugerencia automática del motor de cruce (alias proveedor, barcode o pg_trgm) */
  suggestedAction: "match_existing" | "create_new";
  suggestedProductId: number | null;
  matchConfidence: number;
  matchReason: InvoiceMatchReason | "none";
  candidates: ProductMatchCandidate[];
  /** Precio de venta con IVA sugerido si el usuario decide crear producto nuevo */
  suggestedSalePriceGross: number;
}

export interface ExtractedInvoiceDraft {
  supplierName: string;
  supplierRut: string | null;
  folioNumber: string | null;
  invoiceDate: string | null;
  netTotal: number;
  taxTotal: number;
  grossTotal: number;
  items: ExtractedInvoiceItemDraft[];
  modelUsed: string;
}

export interface ConfirmInvoiceItemExisting {
  mode: "match_existing";
  productId: number;
  rawCode: string | null;
  rawDescription: string;
  quantity: number;
  unitCostNet: number;
  discountNet: number;
  /** Preferencia de empaque para recordar en supplier_product_aliases */
  unitsPerPack: number;
  unpackToUnits: boolean;
  /** true si el ítem se ingresa como producto Por Kilo / Granel (marca is_bulk=true y unlimited_stock=true) */
  isBulkKg?: boolean;
  /** Kilos facturados (decimal, ej. 11.2) cuando isBulkKg = true */
  weightKg?: number;
  /** Total neto exacto de la línea en CLP cuando isBulkKg = true */
  lineTotalNetOverride?: number;
  /** Opcional: asignar o actualizar el código de barras físico del producto existente */
  newBarcode?: string | null;
  /** Opcional: actualizar precio de venta con IVA al mismo tiempo */
  newSalePriceGross?: number;
}

export interface ConfirmInvoiceItemNew {
  mode: "create_new";
  rawCode: string | null;
  rawDescription: string;
  newProductName: string;
  newBarcode: string | null;
  newSalePriceGross: number;
  newPricingMode: PricingMode;
  newTargetMarginPercent: number;
  newMinStock: number;
  quantity: number;
  unitCostNet: number;
  discountNet: number;
  /** Preferencia de empaque para recordar en supplier_product_aliases */
  unitsPerPack: number;
  unpackToUnits: boolean;
  /** true si el ítem se crea como producto Por Kilo / Granel (marca is_bulk=true y unlimited_stock=true) */
  isBulkKg?: boolean;
  /** Kilos facturados (decimal, ej. 11.2) cuando isBulkKg = true */
  weightKg?: number;
  /** Total neto exacto de la línea en CLP cuando isBulkKg = true */
  lineTotalNetOverride?: number;
}

export type ConfirmInvoiceItemInput =
  | ConfirmInvoiceItemExisting
  | ConfirmInvoiceItemNew;

export interface ConfirmInvoiceResult {
  invoiceId: number;
  supplierName: string;
  folioNumber: string | null;
  createdProductsCount: number;
  updatedProductsCount: number;
  totalUnitsAdded: number;
  netTotal: number;
  taxTotal: number;
  grossTotal: number;
}
