import Dexie, { type EntityTable } from "dexie";
import {
  breakdownGrossCLP,
  type PaymentMethod,
  type PricingMode,
} from "@/lib/currency";

export interface LocalProduct {
  id: number;
  storeId: string;
  barcode: string | null;
  name: string;
  familyGroup?: string | null;
  costNet: number;
  salePriceGross: number;
  pricingMode?: PricingMode;
  targetMarginPercent?: number;
  stock: number;
  minStock: number;
  isActive: boolean;
  updatedAt: string;
}

export interface LocalSaleItem {
  productId: number;
  productNameSnapshot: string;
  barcodeSnapshot: string | null;
  unitCostNetSnapshot: number;
  unitPriceGross: number;
  quantity: number;
  lineTotalGross: number;
}

export interface SaleConflictItem {
  productId: number;
  productName: string;
  requestedQty: number;
  availableStock: number;
}

export type OutboxSyncStatus = "pending" | "syncing" | "synced" | "conflict";

export interface LocalSaleOutbox {
  clientSaleId: string;
  serverSaleId: number | null;
  storeId: string;
  soldAt: string;
  syncedAt: string | null;
  syncStatus: OutboxSyncStatus;
  retryCount: number;
  lastError: string | null;
  conflictItems: SaleConflictItem[] | null;
  paymentMethod: PaymentMethod;
  cashReceived: number | null;
  changeGiven: number | null;
  netAmount: number;
  taxAmount: number;
  totalAmount: number;
  taxRate: 19;
  items: LocalSaleItem[];
}

export interface SyncMetaRecord {
  key: string;
  value: string;
}

export interface LocalStoreInfo {
  id: string;
  name: string;
  accessCode?: string;
  rut: string | null;
  address: string | null;
  logoUrl?: string | null;
  primaryColor?: string;
  ticketFooter: string | null;
  ticketWidthMm: 58 | 80;
  taxRate: number;
}

export interface StoreBrandingCache {
  name: string;
  logoUrl: string | null;
  primaryColor: string;
}

const ACTIVE_STORE_STORAGE_KEY = "pos_active_store_id";
const LAST_BRANDING_STORAGE_KEY = "pos_last_store_branding";

export function getActiveLocalStoreId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const val = window.localStorage.getItem(ACTIVE_STORE_STORAGE_KEY)?.trim();
    return val && val.length > 0 ? val : null;
  } catch {
    return null;
  }
}

export function setActiveLocalStoreId(storeId: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(ACTIVE_STORE_STORAGE_KEY, storeId);
  } catch {
    // ignore storage errors
  }
}

export function clearActiveLocalStoreSession(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(ACTIVE_STORE_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

export function saveLastStoreBranding(branding: StoreBrandingCache): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      LAST_BRANDING_STORAGE_KEY,
      JSON.stringify(branding)
    );
  } catch {
    // ignore storage errors
  }
}

export function getLastStoreBranding(): StoreBrandingCache | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(LAST_BRANDING_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoreBrandingCache>;
    if (!parsed || typeof parsed.name !== "string") return null;
    return {
      name: parsed.name,
      logoUrl: typeof parsed.logoUrl === "string" ? parsed.logoUrl : null,
      primaryColor:
        typeof parsed.primaryColor === "string" && parsed.primaryColor
          ? parsed.primaryColor
          : "#10b981",
    };
  } catch {
    return null;
  }
}

class PosLocalDB extends Dexie {
  products!: EntityTable<LocalProduct, "id">;
  salesOutbox!: EntityTable<LocalSaleOutbox, "clientSaleId">;
  syncMeta!: EntityTable<SyncMetaRecord, "key">;
  public readonly boundStoreId: string | null;

  constructor(storeId: string | null) {
    const dbName = storeId
      ? `pos_almacen_chile_${storeId}`
      : "pos_almacen_chile_guest";
    super(dbName);
    this.boundStoreId = storeId;

    this.version(1).stores({
      products: "id, barcode, name, isActive, updatedAt",
      salesOutbox: "clientSaleId, syncStatus, soldAt",
      syncMeta: "key",
    });
  }
}

export const posDb = new PosLocalDB(getActiveLocalStoreId());

export const SYNC_META_KEYS = {
  LAST_CATALOG_SYNC_AT: "lastCatalogSyncAt",
  ACTIVE_STORE: "activeStore",
} as const;

export interface CartCheckoutLine {
  productId: number;
  quantity: number;
}

export interface OfflineCheckoutParams {
  lines: CartCheckoutLine[];
  paymentMethod: PaymentMethod;
  cashReceived: number | null;
}

/**
 * Ejecuta el cobro atómico en IndexedDB (Dexie.js):
 * valida stock local >= cantidad, descuenta stock local y encola la venta
 * inmutable en salesOutbox con clientSaleId único y soldAt exacto.
 */
export async function checkoutSaleOffline(
  params: OfflineCheckoutParams
): Promise<LocalSaleOutbox> {
  if (params.lines.length === 0) {
    throw new Error("El carrito está vacío.");
  }

  // Agrupar por productId para validar stock real acumulado
  const qtyByProduct = new Map<number, number>();
  for (const line of params.lines) {
    if (!Number.isInteger(line.quantity) || line.quantity <= 0) {
      throw new Error("Todas las cantidades deben ser enteros positivos.");
    }
    qtyByProduct.set(
      line.productId,
      (qtyByProduct.get(line.productId) ?? 0) + line.quantity
    );
  }

  const orderedProductIds = Array.from(qtyByProduct.keys()).sort((a, b) => a - b);

  return posDb.transaction(
    "rw",
    posDb.products,
    posDb.salesOutbox,
    posDb.syncMeta,
    async () => {
      const storeMeta = await posDb.syncMeta.get(SYNC_META_KEYS.ACTIVE_STORE);
      const activeStore: LocalStoreInfo | null = storeMeta
        ? (JSON.parse(storeMeta.value) as LocalStoreInfo)
        : null;

      const resolvedItems: LocalSaleItem[] = [];
      const productsToUpdate: LocalProduct[] = [];
      let totalAmount = 0;
      let inferredStoreId = activeStore?.id ?? "";

      for (const productId of orderedProductIds) {
        const qty = qtyByProduct.get(productId) ?? 0;
        const product = await posDb.products.get(productId);

        if (!product || !product.isActive) {
          throw new Error(
            `El producto #${productId} no está disponible en el catálogo local.`
          );
        }

        if (product.stock < qty) {
          throw new Error(
            `Stock insuficiente para "${product.name}". Disponible: ${product.stock}, solicitado: ${qty}.`
          );
        }

        if (!inferredStoreId) {
          inferredStoreId = product.storeId;
        }

        const lineTotalGross = product.salePriceGross * qty;
        totalAmount += lineTotalGross;

        resolvedItems.push({
          productId: product.id,
          productNameSnapshot: product.name,
          barcodeSnapshot: product.barcode,
          unitCostNetSnapshot: product.costNet,
          unitPriceGross: product.salePriceGross,
          quantity: qty,
          lineTotalGross,
        });

        productsToUpdate.push({
          ...product,
          stock: product.stock - qty,
        });
      }

      const tax = breakdownGrossCLP(totalAmount);

      let cashReceived: number | null = null;
      let changeGiven: number | null = null;

      if (params.paymentMethod === "cash") {
        if (
          params.cashReceived === null ||
          !Number.isInteger(params.cashReceived) ||
          params.cashReceived < tax.totalAmount
        ) {
          throw new Error(
            "El efectivo recibido debe ser mayor o igual al total a cobrar."
          );
        }
        cashReceived = params.cashReceived;
        changeGiven = cashReceived - tax.totalAmount;
      }

      // Descontar stock local y encolar venta de forma atómica en IndexedDB
      await posDb.products.bulkPut(productsToUpdate);

      const saleRecord: LocalSaleOutbox = {
        clientSaleId: crypto.randomUUID(),
        serverSaleId: null,
        storeId: inferredStoreId,
        soldAt: new Date().toISOString(),
        syncedAt: null,
        syncStatus: "pending",
        retryCount: 0,
        lastError: null,
        conflictItems: null,
        paymentMethod: params.paymentMethod,
        cashReceived,
        changeGiven,
        netAmount: tax.netAmount,
        taxAmount: tax.taxAmount,
        totalAmount: tax.totalAmount,
        taxRate: 19,
        items: resolvedItems,
      };

      await posDb.salesOutbox.add(saleRecord);
      return saleRecord;
    }
  );
}
