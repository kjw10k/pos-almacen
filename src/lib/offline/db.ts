import Dexie, { type EntityTable } from "dexie";
import {
  resolveStoreConfig,
  type ResolvedStoreConfig,
  type StoreFeatureOverrides,
  type StoreModuleConfigs,
  type StoreUiOverrides,
} from "@/config/verticals";
import {
  breakdownGrossCLP,
  normalizePaymentFields,
  type CardType,
  type PaymentMethod,
  type PricingMode,
} from "@/lib/currency";
import {
  MAX_COMMON_ITEM_PRICE_CLP,
  MAX_COMMON_ITEM_QTY,
  normalizeSaleItemType,
  SALE_ITEM_DEFAULT_DEPARTMENTS,
  type CashMovementType,
  type CommonSaleItemType,
  type SaleItemType,
} from "@/lib/sale-item-types";
import { generateUUID } from "@/lib/uuid";

export interface LocalProduct {
  id: number;
  storeId: string;
  clientProductId?: string | null;
  isPendingSync?: boolean;
  barcode: string | null;
  name: string;
  department?: string | null;
  familyGroup?: string | null;
  costNet: number;
  salePriceGross: number;
  pricingMode?: PricingMode;
  targetMarginPercent?: number;
  stock: number;
  minStock: number;
  unlimitedStock?: boolean;
  isBulk?: boolean;
  ignorePriceAlert?: boolean;
  metadata?: Record<string, unknown>;
  isActive: boolean;
  updatedAt: string;
}

export type InventoryMutationType =
  | "create_product"
  | "update_product"
  | "stock_entry";

export interface CreateProductMutationPayload {
  barcode: string | null;
  name: string;
  department?: string | null;
  familyGroup: string | null;
  costNet: number;
  salePriceGross: number;
  pricingMode: PricingMode;
  targetMarginPercent: number;
  stock: number;
  minStock: number;
  unlimitedStock?: boolean;
  isBulk?: boolean;
  metadata?: Record<string, unknown>;
}

export interface UpdateProductMutationPayload {
  barcode: string | null;
  name: string;
  department?: string | null;
  familyGroup: string | null;
  costNet: number;
  salePriceGross: number;
  pricingMode: PricingMode;
  targetMarginPercent: number;
  minStock: number;
  unlimitedStock?: boolean;
  isBulk?: boolean;
  isActive?: boolean;
  metadata?: Record<string, unknown>;
}

export interface StockEntryMutationPayload {
  movementType: "manual_entry" | "adjustment";
  quantityDelta: number;
  unitCostNet: number | null;
  note: string | null;
}

export interface LocalInventoryOutbox {
  clientMutationId: string;
  storeId: string;
  mutationType: InventoryMutationType;
  /** ID local (negativo si el producto se creó offline) o ID real de Neon; se remapea al sincronizar create_product */
  productId: number;
  /** UUID temporal del producto cuando nació offline */
  clientProductId: string | null;
  productNameSnapshot: string;
  createdAt: string;
  syncedAt: string | null;
  syncStatus: OutboxSyncStatus;
  retryCount: number;
  lastError: string | null;
  payload:
    | CreateProductMutationPayload
    | UpdateProductMutationPayload
    | StockEntryMutationPayload;
}

export interface LocalQueuedInvoice {
  id: string;
  storeId: string;
  fileName: string;
  mimeType: string;
  base64Data: string;
  previewDataUrl: string | null;
  compressionLabel: string | null;
  createdAt: string;
}

export interface LocalSaleItem {
  productId: number | null;
  itemType?: SaleItemType;
  productNameSnapshot: string;
  barcodeSnapshot: string | null;
  departmentSnapshot?: string | null;
  unitCostNetSnapshot: number | null;
  unitPriceGross: number;
  quantity: number;
  lineTotalGross: number;
  isBulk?: boolean;
}

export interface LocalCreditCustomer {
  id: string;
  storeId: string;
  name: string;
  phone: string | null;
  notes: string | null;
  creditLimit: number;
  currentBalance: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  isPendingSync?: boolean;
}

export interface LocalCreditTransaction {
  id: string;
  storeId: string;
  customerId: string;
  type: "charge" | "payment";
  amount: number;
  paymentMethod: "cash" | "card" | null;
  cardType?: CardType | null;
  saleId: number | null;
  note: string | null;
  createdAt: string;
}

export interface SaleConflictItem {
  productId: number;
  productName: string;
  requestedQty: number;
  availableStock: number;
}

export type OutboxSyncStatus = "pending" | "syncing" | "synced" | "conflict";

export interface LocalCashMovementOutbox {
  clientMovementId: string;
  serverMovementId: number | null;
  storeId: string;
  movementType: CashMovementType;
  paymentMethod: "cash";
  description: string;
  quantity: number;
  amount: number;
  occurredAt: string;
  syncedAt: string | null;
  syncStatus: OutboxSyncStatus;
  retryCount: number;
  lastError: string | null;
}

export interface CloudCashMovementCacheInput {
  id: number;
  storeId?: string;
  clientMovementId: string;
  movementType: CashMovementType;
  paymentMethod: "cash";
  description: string;
  quantity: number;
  amount: number;
  occurredAt: string;
  createdAt?: string;
}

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
  cardType?: CardType | null;
  cashAmount?: number;
  cardAmount?: number;
  creditAmount?: number;
  creditCustomerId?: string | null;
  creditCustomerNameSnapshot?: string | null;
  creditCustomerPhoneSnapshot?: string | null;
  creditCustomerNotesSnapshot?: string | null;
  cashReceived: number | null;
  changeGiven: number | null;
  netAmount: number;
  taxAmount: number;
  totalAmount: number;
  taxRate: 19;
  /** true si la venta fue boleteada/emitida en el terminal Mercado Pago Point Smart */
  mpReceiptIssued?: boolean;
  metadata?: Record<string, unknown>;
  items: LocalSaleItem[];
}

export interface SyncMetaRecord {
  key: string;
  value: string;
}

export interface LocalStoreInfo {
  id: string;
  name: string;
  accessCodeHint?: string;
  rut: string | null;
  address: string | null;
  logoUrl?: string | null;
  primaryColor?: string;
  ticketFooter: string | null;
  ticketWidthMm: 58 | 80;
  taxRate: number;
  /** true si el almacén tiene guardado su Access Token de Mercado Pago en el servidor (nunca se envía el token al cliente) */
  mpHasAccessToken?: boolean;
  /** ID del terminal Mercado Pago Point configurado para esta tienda (ej. NEWLAND_N950__...) */
  mpTerminalId?: string | null;
  /** Modo operativo actual de la terminal Point ('PDV' | 'STANDALONE' | null) */
  mpOperatingMode?: "PDV" | "STANDALONE" | null;
  businessType?: string;
  featureOverrides?: StoreFeatureOverrides;
  uiOverrides?: StoreUiOverrides;
  moduleConfigs?: StoreModuleConfigs;
  storeConfig?: ResolvedStoreConfig;
}

export interface StoreBrandingCache {
  name: string;
  logoUrl: string | null;
  primaryColor: string;
}

const ACTIVE_STORE_STORAGE_KEY = "pos_active_store_id";
const LAST_BRANDING_STORAGE_KEY = "pos_last_store_branding";
const LAST_STORE_CONFIG_STORAGE_KEY = "pos_last_store_config";
const LOGOUT_BACKUP_NOTICE_STORAGE_KEY = "pos_logout_backup_notice";
const DRAFT_CART_STORAGE_PREFIX = "pos_draft_cart_";

export interface LogoutBackupNotice {
  storeName: string;
  total: number;
  pendingSales: number;
  pendingInventory: number;
  queuedInvoices: number;
  savedAt: string;
}

export interface PendingOfflineOperationsSummary {
  pendingSales: number;
  conflictSales: number;
  pendingInventory: number;
  conflictInventory: number;
  pendingCashMovements: number;
  queuedInvoices: number;
  total: number;
}

export function getDraftCartStorageKey(storeId: string): string {
  return `${DRAFT_CART_STORAGE_PREFIX}${storeId}`;
}

export function clearDraftCartStorage(storeId?: string | null): void {
  if (typeof window === "undefined") return;
  try {
    const resolvedId =
      storeId?.trim() || getActiveLocalStoreId() || posDb.boundStoreId;
    if (resolvedId) {
      window.localStorage.removeItem(getDraftCartStorageKey(resolvedId));
    }
  } catch {
    // ignore storage errors
  }
}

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

export function saveLastStoreConfigSnapshot(store: LocalStoreInfo): void {
  if (typeof window === "undefined") return;
  try {
    const resolved = store.storeConfig ?? resolveStoreConfig(store);
    window.localStorage.setItem(
      LAST_STORE_CONFIG_STORAGE_KEY,
      JSON.stringify(resolved)
    );
  } catch {
    // ignore storage errors
  }
}

export function loadLastStoreConfigSnapshot(): ResolvedStoreConfig | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(LAST_STORE_CONFIG_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ResolvedStoreConfig> | null;
    if (!parsed || typeof parsed !== "object" || !parsed.features) return null;
    return parsed as ResolvedStoreConfig;
  } catch {
    return null;
  }
}

export function clearActiveLocalStoreSession(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(ACTIVE_STORE_STORAGE_KEY);
    window.localStorage.removeItem(LAST_BRANDING_STORAGE_KEY);
    window.localStorage.removeItem(LAST_STORE_CONFIG_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

export function saveLogoutBackupNotice(notice: LogoutBackupNotice): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      LOGOUT_BACKUP_NOTICE_STORAGE_KEY,
      JSON.stringify(notice)
    );
  } catch {
    // ignore storage errors
  }
}

export function loadLogoutBackupNotice(): LogoutBackupNotice | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(LOGOUT_BACKUP_NOTICE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LogoutBackupNotice> | null;
    if (
      !parsed ||
      typeof parsed.storeName !== "string" ||
      typeof parsed.total !== "number" ||
      parsed.total <= 0
    ) {
      return null;
    }
    return {
      storeName: parsed.storeName,
      total: parsed.total,
      pendingSales:
        typeof parsed.pendingSales === "number" ? parsed.pendingSales : 0,
      pendingInventory:
        typeof parsed.pendingInventory === "number"
          ? parsed.pendingInventory
          : 0,
      queuedInvoices:
        typeof parsed.queuedInvoices === "number" ? parsed.queuedInvoices : 0,
      savedAt:
        typeof parsed.savedAt === "string"
          ? parsed.savedAt
          : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function clearLogoutBackupNotice(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(LOGOUT_BACKUP_NOTICE_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

/**
 * Cambia de local limpiando solo las claves activas de sesión en localStorage,
 * manteniendo intacta la base IndexedDB `pos_almacen_chile_${storeId}` en disco
 * para no perder ventas, ajustes o facturas pendientes de sincronizar.
 */
export function detachLocalStoreSessionPreservingQueues(): void {
  clearActiveLocalStoreSession();
  clearLogoutBackupNotice();
}

export function deleteGuestIndexedDbIfExists(): void {
  if (typeof window === "undefined" || !window.indexedDB) return;
  try {
    window.indexedDB.deleteDatabase("pos_almacen_chile_guest");
  } catch {
    // ignore
  }
}

/**
 * Contabiliza todas las operaciones offline aún no sincronizadas en este navegador
 * (ventas pendientes/en conflicto, mutaciones de inventario y facturas en cola).
 */
export async function getPendingOfflineOperationsSummary(): Promise<PendingOfflineOperationsSummary> {
  const [
    pendingSales,
    conflictSales,
    pendingInventory,
    conflictInventory,
    pendingCashMovements,
    queuedInvoices,
  ] = await Promise.all([
    posDb.salesOutbox.where("syncStatus").anyOf(["pending", "syncing"]).count(),
    posDb.salesOutbox.where("syncStatus").equals("conflict").count(),
    posDb.inventoryOutbox
      .where("syncStatus")
      .anyOf(["pending", "syncing"])
      .count(),
    posDb.inventoryOutbox.where("syncStatus").equals("conflict").count(),
    posDb.cashMovementsOutbox
      .where("syncStatus")
      .anyOf(["pending", "syncing", "conflict"])
      .count(),
    posDb.queuedInvoices.count(),
  ]);

  return {
    pendingSales,
    conflictSales,
    pendingInventory,
    conflictInventory,
    pendingCashMovements,
    queuedInvoices,
    total:
      pendingSales +
      conflictSales +
      pendingInventory +
      conflictInventory +
      pendingCashMovements +
      queuedInvoices,
  };
}

/**
 * Limpieza total al cerrar sesión:
 * vacía todas las tablas de Dexie.js (products, salesOutbox, inventoryOutbox,
 * queuedInvoices, syncMeta), elimina la base IndexedDB local del local deslogueado
 * y borra cualquier rastro de identidad visual en localStorage.
 */
export async function wipeLocalStoreDataOnLogout(): Promise<void> {
  const activeStoreId = getActiveLocalStoreId() ?? posDb.boundStoreId;
  clearDraftCartStorage(activeStoreId);
  if (typeof window !== "undefined") {
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const key = window.localStorage.key(i);
        if (key && key.startsWith(DRAFT_CART_STORAGE_PREFIX)) {
          keysToRemove.push(key);
        }
      }
      for (const key of keysToRemove) {
        window.localStorage.removeItem(key);
      }
    } catch {
      // ignore storage errors
    }
  }
  clearActiveLocalStoreSession();
  clearLogoutBackupNotice();
  try {
    await posDb.transaction(
      "rw",
      [
        posDb.products,
        posDb.salesOutbox,
        posDb.inventoryOutbox,
        posDb.queuedInvoices,
        posDb.syncMeta,
        posDb.storeConfig,
        posDb.creditCustomers,
        posDb.creditTransactions,
        posDb.cashMovementsOutbox,
      ],
      async () => {
        await Promise.all([
          posDb.products.clear(),
          posDb.salesOutbox.clear(),
          posDb.inventoryOutbox.clear(),
          posDb.queuedInvoices.clear(),
          posDb.syncMeta.clear(),
          posDb.storeConfig.clear(),
          posDb.creditCustomers.clear(),
          posDb.creditTransactions.clear(),
          posDb.cashMovementsOutbox.clear(),
        ]);
      }
    );
  } catch {
    // Continuar con borrado de base si la transacción falló
  }

  try {
    await posDb.delete();
  } catch {
    // Ignorar si otra pestaña mantiene handle abierto (las tablas ya quedaron vacías)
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
  inventoryOutbox!: EntityTable<LocalInventoryOutbox, "clientMutationId">;
  queuedInvoices!: EntityTable<LocalQueuedInvoice, "id">;
  syncMeta!: EntityTable<SyncMetaRecord, "key">;
  storeConfig!: EntityTable<LocalStoreInfo, "id">;
  creditCustomers!: EntityTable<LocalCreditCustomer, "id">;
  creditTransactions!: EntityTable<LocalCreditTransaction, "id">;
  cashMovementsOutbox!: EntityTable<LocalCashMovementOutbox, "clientMovementId">;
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

    this.version(2).stores({
      products: "id, barcode, name, isActive, updatedAt, clientProductId",
      salesOutbox: "clientSaleId, syncStatus, soldAt",
      inventoryOutbox:
        "clientMutationId, syncStatus, createdAt, mutationType, productId, clientProductId",
      queuedInvoices: "id, createdAt",
      syncMeta: "key",
    });

    this.version(3).stores({
      products: "id, barcode, name, isActive, updatedAt, clientProductId",
      salesOutbox: "clientSaleId, syncStatus, soldAt",
      inventoryOutbox:
        "clientMutationId, syncStatus, createdAt, mutationType, productId, clientProductId",
      queuedInvoices: "id, createdAt",
      syncMeta: "key",
      storeConfig: "id",
    });

    this.version(4).stores({
      products: "id, barcode, name, department, isActive, updatedAt, clientProductId",
      salesOutbox: "clientSaleId, syncStatus, soldAt",
      inventoryOutbox:
        "clientMutationId, syncStatus, createdAt, mutationType, productId, clientProductId",
      queuedInvoices: "id, createdAt",
      syncMeta: "key",
      storeConfig: "id",
      creditCustomers: "id, name, isActive, updatedAt",
      creditTransactions: "id, customerId, type, createdAt",
    });

    this.version(5).stores({
      products: "id, barcode, name, department, isActive, updatedAt, clientProductId",
      salesOutbox: "clientSaleId, syncStatus, soldAt",
      inventoryOutbox:
        "clientMutationId, syncStatus, createdAt, mutationType, productId, clientProductId",
      queuedInvoices: "id, createdAt",
      syncMeta: "key",
      storeConfig: "id",
      creditCustomers: "id, name, isActive, updatedAt",
      creditTransactions: "id, customerId, type, createdAt",
      cashMovementsOutbox: "clientMovementId, syncStatus, occurredAt",
    });
  }
}

export const posDb = new PosLocalDB(getActiveLocalStoreId());

/**
 * Persiste la configuración completa de la tienda en Dexie.js (`storeConfig` y `syncMeta`)
 * para lectura instantánea sin parpadeos en /configuracion, /caja, /ventas y barra superior.
 */
export async function saveLocalStoreConfig(
  store: LocalStoreInfo
): Promise<void> {
  saveLastStoreBranding({
    name: store.name,
    logoUrl: store.logoUrl ?? null,
    primaryColor: store.primaryColor || "#10b981",
  });
  saveLastStoreConfigSnapshot(store);
  await posDb.transaction(
    "rw",
    posDb.storeConfig,
    posDb.syncMeta,
    async () => {
      await posDb.storeConfig.put(store);
      await posDb.syncMeta.put({
        key: SYNC_META_KEYS.ACTIVE_STORE,
        value: JSON.stringify(store),
      });
    }
  );
}

/**
 * Obtiene la configuración local de la tienda priorizando la tabla dedicada `storeConfig`
 * (con fallback automático a `syncMeta` para sesiones previas a v3).
 */
export async function getLocalStoreConfig(): Promise<LocalStoreInfo | null> {
  const fromTable = await posDb.storeConfig.toCollection().first();
  if (fromTable) return fromTable;

  const rec = await posDb.syncMeta.get(SYNC_META_KEYS.ACTIVE_STORE);
  if (!rec?.value) return null;
  try {
    return JSON.parse(rec.value) as LocalStoreInfo;
  } catch {
    return null;
  }
}

export const SYNC_META_KEYS = {
  LAST_CATALOG_SYNC_AT: "lastCatalogSyncAt",
  CATALOG_RESET_EPOCH: "catalogResetEpoch",
  ACTIVE_STORE: "activeStore",
} as const;

export interface CartCheckoutLine {
  productId: number | null;
  quantity: number;
  /** Subtotal exacto en CLP cuando el cajero ingresó monto en pesos para un producto a granel (ej. $1.000 de pan) */
  lineTotalGrossOverride?: number;
  /** Datos contables y descriptivos cuando productId === null (Producto Común / Envase) */
  itemType?: SaleItemType;
  name?: string;
  unitPriceGross?: number;
  unitCostNetSnapshot?: number | null;
  departmentSnapshot?: string | null;
}

export interface OfflineCheckoutParams {
  lines: CartCheckoutLine[];
  paymentMethod: PaymentMethod;
  cardType?: CardType | null;
  cashReceived: number | null;
  mixedCashAmount?: number | null;
  creditCustomerId?: string | null;
  mpReceiptIssued?: boolean;
}

/**
 * Ejecuta el cobro atómico en IndexedDB (Dexie.js):
 * - Productos con unlimitedStock = true: nunca bloquea por stock ni descuenta stock.
 * - Productos con isBulk = true: acepta peso decimal en kg (hasta 3 decimales) y subtotal exacto CLP.
 * - Productos regulares: valida stock local >= cantidad y descuenta stock local.
 * Encola la venta inmutable en salesOutbox con clientSaleId único y soldAt exacto.
 */
export async function checkoutSaleOffline(
  params: OfflineCheckoutParams
): Promise<LocalSaleOutbox> {
  if (params.lines.length === 0) {
    throw new Error("El carrito está vacío.");
  }

  // Agrupar productos de catálogo por productId para validar stock/cantidad real acumulada
  // y separar líneas de Producto Común (productId === null) sin tocar stock
  const aggByProduct = new Map<
    number,
    { quantity: number; lineTotalOverride: number | null }
  >();
  const commonLines: Array<{
    itemType: CommonSaleItemType;
    name: string;
    unitPriceGross: number;
    unitCostNetSnapshot: number | null;
    quantity: number;
    departmentSnapshot: string;
  }> = [];

  for (const line of params.lines) {
    const cleanQty = Math.round(line.quantity * 1000) / 1000;
    if (!Number.isFinite(cleanQty) || cleanQty <= 0) {
      throw new Error("Todas las cantidades deben ser mayores a 0.");
    }

    if (line.productId === null) {
      const normalizedType = normalizeSaleItemType(line.itemType, null);
      const commonType: CommonSaleItemType =
        normalizedType === "CATALOG" ? "AD_HOC" : normalizedType;
      const cleanName = (line.name ?? "").trim().slice(0, 200);
      if (!cleanName) {
        throw new Error(
          "Todos los productos comunes deben tener una descripción."
        );
      }
      if (!Number.isInteger(cleanQty) || cleanQty <= 0 || cleanQty > MAX_COMMON_ITEM_QTY) {
        throw new Error(
          `"${cleanName}" requiere una cantidad entera entre 1 y ${MAX_COMMON_ITEM_QTY.toLocaleString("es-CL")}.`
        );
      }
      const cleanUnitPrice =
        typeof line.unitPriceGross === "number" &&
        Number.isFinite(line.unitPriceGross)
          ? Math.round(line.unitPriceGross)
          : 0;
      if (cleanUnitPrice < 1 || cleanUnitPrice > MAX_COMMON_ITEM_PRICE_CLP) {
        throw new Error(
          `El precio de "${cleanName}" debe estar entre $1 y $${MAX_COMMON_ITEM_PRICE_CLP.toLocaleString("es-CL")} CLP.`
        );
      }
      if (cleanUnitPrice * cleanQty > MAX_COMMON_ITEM_PRICE_CLP) {
        throw new Error(
          `El subtotal de "${cleanName}" excede el máximo permitido ($${MAX_COMMON_ITEM_PRICE_CLP.toLocaleString("es-CL")} CLP).`
        );
      }
      const cleanCostNet =
        commonType === "AD_HOC" &&
        typeof line.unitCostNetSnapshot === "number" &&
        Number.isFinite(line.unitCostNetSnapshot) &&
        line.unitCostNetSnapshot >= 0
          ? Math.round(line.unitCostNetSnapshot)
          : null;
      commonLines.push({
        itemType: commonType,
        name: cleanName,
        unitPriceGross: cleanUnitPrice,
        unitCostNetSnapshot: cleanCostNet,
        quantity: cleanQty,
        departmentSnapshot:
          line.departmentSnapshot?.trim().slice(0, 80) ||
          SALE_ITEM_DEFAULT_DEPARTMENTS[commonType],
      });
      continue;
    }

    const existing = aggByProduct.get(line.productId);
    const hasOverride =
      typeof line.lineTotalGrossOverride === "number" &&
      Number.isInteger(line.lineTotalGrossOverride) &&
      line.lineTotalGrossOverride > 0;

    if (existing) {
      aggByProduct.set(line.productId, {
        quantity: Math.round((existing.quantity + cleanQty) * 1000) / 1000,
        lineTotalOverride:
          existing.lineTotalOverride !== null && hasOverride
            ? existing.lineTotalOverride + line.lineTotalGrossOverride!
            : null,
      });
    } else {
      aggByProduct.set(line.productId, {
        quantity: cleanQty,
        lineTotalOverride: hasOverride ? line.lineTotalGrossOverride! : null,
      });
    }
  }

  const orderedProductIds = Array.from(aggByProduct.keys()).sort((a, b) => a - b);

  const saleRecord = await posDb.transaction(
    "rw",
    [
      posDb.products,
      posDb.salesOutbox,
      posDb.syncMeta,
      posDb.creditCustomers,
      posDb.creditTransactions,
    ],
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
        const entry = aggByProduct.get(productId);
        if (!entry) continue;
        const qty = entry.quantity;
        const product = await posDb.products.get(productId);

        if (!product || !product.isActive) {
          throw new Error(
            `El producto #${productId} no está disponible en el catálogo local.`
          );
        }

        const isBulk = Boolean(product.isBulk);
        const isUnlimited = Boolean(product.unlimitedStock);

        if (!isBulk && !Number.isInteger(qty)) {
          throw new Error(
            `"${product.name}" se vende por unidad entera (sin decimales).`
          );
        }

        if (!isUnlimited) {
          const requiredStock = isBulk ? Math.ceil(qty) : qty;
          if (product.stock < requiredStock) {
            throw new Error(
              `Stock insuficiente para "${product.name}". Disponible: ${product.stock}, solicitado: ${qty}.`
            );
          }
        }

        if (!inferredStoreId) {
          inferredStoreId = product.storeId;
        }

        const computedLineTotal = Math.round(product.salePriceGross * qty);
        let lineTotalGross = computedLineTotal;
        if (isBulk && entry.lineTotalOverride !== null) {
          const tolerance = Math.max(
            10,
            Math.ceil(product.salePriceGross * 0.002)
          );
          if (Math.abs(entry.lineTotalOverride - computedLineTotal) <= tolerance) {
            lineTotalGross = entry.lineTotalOverride;
          }
        }
        if (lineTotalGross <= 0) {
          throw new Error(
            `El monto para "${product.name}" debe ser al menos $1 CLP.`
          );
        }

        totalAmount += lineTotalGross;

        resolvedItems.push({
          productId: product.id,
          itemType: "CATALOG",
          productNameSnapshot: product.name,
          barcodeSnapshot: product.barcode,
          departmentSnapshot: product.department ?? null,
          unitCostNetSnapshot: product.costNet,
          unitPriceGross: product.salePriceGross,
          quantity: qty,
          lineTotalGross,
          isBulk,
        });

        if (!isUnlimited) {
          const stockDelta = isBulk ? Math.max(1, Math.round(qty)) : qty;
          productsToUpdate.push({
            ...product,
            stock: Math.max(0, product.stock - stockDelta),
          });
        }
      }

      for (const common of commonLines) {
        const lineTotalGross = Math.round(
          common.unitPriceGross * common.quantity
        );
        if (lineTotalGross <= 0) {
          throw new Error(
            `El monto para "${common.name}" debe ser al menos $1 CLP.`
          );
        }
        totalAmount += lineTotalGross;
        resolvedItems.push({
          productId: null,
          itemType: common.itemType,
          productNameSnapshot: common.name,
          barcodeSnapshot: null,
          departmentSnapshot: common.departmentSnapshot,
          unitCostNetSnapshot: common.unitCostNetSnapshot,
          unitPriceGross: common.unitPriceGross,
          quantity: common.quantity,
          lineTotalGross,
          isBulk: false,
        });
      }

      if (totalAmount <= 0) {
        throw new Error(
          "No es posible registrar una venta con total $0 CLP."
        );
      }
      if (totalAmount > 2_000_000_000) {
        throw new Error(
          "El total de la venta excede el monto máximo permitido."
        );
      }

      const tax = breakdownGrossCLP(totalAmount);

      let cashReceived: number | null = null;
      let changeGiven: number | null = null;
      let cardType: CardType | null = null;
      let cashAmount = 0;
      let cardAmount = 0;
      let creditAmount = 0;
      let creditCustomerId: string | null = null;
      let creditCustomerNameSnapshot: string | null = null;
      let creditCustomerPhoneSnapshot: string | null = null;
      let creditCustomerNotesSnapshot: string | null = null;
      let creditCustomerToUpdate: LocalCreditCustomer | null = null;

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
        cashAmount = tax.totalAmount;
        cardAmount = 0;
        creditAmount = 0;
        cardType = null;
      } else if (params.paymentMethod === "card") {
        cardType = params.cardType === "credit" ? "credit" : "debit";
        cashAmount = 0;
        cardAmount = tax.totalAmount;
        creditAmount = 0;
      } else if (params.paymentMethod === "credit") {
        if (!params.creditCustomerId) {
          throw new Error("Selecciona o crea un cliente para cobrar como Fiado.");
        }
        const customer = await posDb.creditCustomers.get(params.creditCustomerId);
        if (!customer || !customer.isActive) {
          throw new Error("El cliente de fiado seleccionado no está disponible.");
        }
        creditCustomerId = customer.id;
        creditCustomerNameSnapshot = customer.name;
        creditCustomerPhoneSnapshot = customer.phone;
        creditCustomerNotesSnapshot = customer.notes;
        creditAmount = tax.totalAmount;
        cashAmount = 0;
        cardAmount = 0;
        cardType = null;
        creditCustomerToUpdate = {
          ...customer,
          currentBalance: customer.currentBalance + tax.totalAmount,
          updatedAt: new Date().toISOString(),
        };
      } else {
        // Pago Mixto: Efectivo + Tarjeta (Débito o Crédito)
        const mixedCash = params.mixedCashAmount ?? 0;
        if (
          !Number.isInteger(mixedCash) ||
          mixedCash <= 0 ||
          mixedCash >= tax.totalAmount
        ) {
          throw new Error(
            "En Pago Mixto, el monto en efectivo debe ser mayor a $0 y menor al total."
          );
        }
        cardType = params.cardType === "credit" ? "credit" : "debit";
        cashAmount = mixedCash;
        cardAmount = tax.totalAmount - mixedCash;
        creditAmount = 0;
      }

      // Descontar stock local (solo productos con stock controlado) y encolar venta de forma atómica en IndexedDB
      if (productsToUpdate.length > 0) {
        await posDb.products.bulkPut(productsToUpdate);
      }

      const nowIso = new Date().toISOString();
      const saleRecord: LocalSaleOutbox = {
        clientSaleId: generateUUID(),
        serverSaleId: null,
        storeId: inferredStoreId,
        soldAt: nowIso,
        syncedAt: null,
        syncStatus: "pending",
        retryCount: 0,
        lastError: null,
        conflictItems: null,
        paymentMethod: params.paymentMethod,
        cardType,
        cashAmount,
        cardAmount,
        creditAmount,
        creditCustomerId,
        creditCustomerNameSnapshot,
        creditCustomerPhoneSnapshot,
        creditCustomerNotesSnapshot,
        cashReceived,
        changeGiven,
        netAmount: tax.netAmount,
        taxAmount: tax.taxAmount,
        totalAmount: tax.totalAmount,
        taxRate: 19,
        ...(params.mpReceiptIssued ? { mpReceiptIssued: true } : {}),
        metadata: {},
        items: resolvedItems,
      };

      await posDb.salesOutbox.add(saleRecord);

      if (creditCustomerToUpdate) {
        await posDb.creditCustomers.put(creditCustomerToUpdate);
        await posDb.creditTransactions.add({
          id: `local-${saleRecord.clientSaleId}`,
          storeId: inferredStoreId,
          customerId: creditCustomerToUpdate.id,
          type: "charge",
          amount: tax.totalAmount,
          paymentMethod: null,
          cardType: null,
          saleId: null,
          note: `Compra fiada (${resolvedItems.length} ${resolvedItems.length === 1 ? "ítem" : "ítems"})`,
          createdAt: nowIso,
        });
      }

      return saleRecord;
    }
  );

  clearDraftCartStorage(saleRecord.storeId);
  return saleRecord;
}

async function resolveLocalStoreId(): Promise<string> {
  const storeMeta = await posDb.syncMeta.get(SYNC_META_KEYS.ACTIVE_STORE);
  if (storeMeta?.value) {
    try {
      const parsed = JSON.parse(storeMeta.value) as LocalStoreInfo;
      if (parsed?.id) return parsed.id;
    } catch {
      // fallback
    }
  }
  return posDb.boundStoreId ?? "";
}

/**
 * Crea un producto 100% offline en Dexie.js con un clientProductId UUID temporal
 * y un id entero negativo único para poder venderlo de inmediato en /caja y /inventario.
 */
export async function createProductOffline(
  input: CreateProductMutationPayload
): Promise<{ product: LocalProduct; mutation: LocalInventoryOutbox }> {
  const cleanName = input.name.trim();
  const cleanBarcode = input.barcode?.trim() || null;
  const cleanDepartment = input.department?.trim() || null;
  const cleanFamily = input.familyGroup?.trim() || null;

  if (!cleanName) {
    throw new Error("El nombre del producto es obligatorio.");
  }

  return posDb.transaction(
    "rw",
    posDb.products,
    posDb.inventoryOutbox,
    posDb.syncMeta,
    async () => {
      if (cleanBarcode) {
        const duplicate = await posDb.products
          .where("barcode")
          .equals(cleanBarcode)
          .first();
        if (duplicate) {
          throw new Error(
            `Ya existe un producto con el código de barras ${cleanBarcode} ("${duplicate.name}").`
          );
        }
      }

      const storeId = await resolveLocalStoreId();
      const existingProducts = await posDb.products.toArray();
      let minId = 0;
      for (const p of existingProducts) {
        if (p.id < minId) minId = p.id;
      }
      const tempLocalId = minId - 1;
      const clientProductId = generateUUID();
      const nowIso = new Date().toISOString();

      const normalizedPayload: CreateProductMutationPayload = {
        barcode: cleanBarcode,
        name: cleanName,
        department: cleanDepartment,
        familyGroup: cleanFamily,
        costNet: Math.max(0, Math.round(input.costNet)),
        salePriceGross: Math.max(0, Math.round(input.salePriceGross)),
        pricingMode: input.pricingMode,
        targetMarginPercent: Math.max(
          0,
          Math.min(500, Math.round(input.targetMarginPercent))
        ),
        stock: input.unlimitedStock ? 0 : Math.max(0, Math.round(input.stock)),
        minStock: input.unlimitedStock ? 0 : Math.max(0, Math.round(input.minStock)),
        unlimitedStock: Boolean(input.unlimitedStock),
        isBulk: Boolean(input.isBulk),
        metadata: input.metadata ?? {},
      };

      const localProduct: LocalProduct = {
        id: tempLocalId,
        storeId,
        clientProductId,
        isPendingSync: true,
        barcode: normalizedPayload.barcode,
        name: normalizedPayload.name,
        department: normalizedPayload.department ?? null,
        familyGroup: normalizedPayload.familyGroup,
        costNet: normalizedPayload.costNet,
        salePriceGross: normalizedPayload.salePriceGross,
        pricingMode: normalizedPayload.pricingMode,
        targetMarginPercent: normalizedPayload.targetMarginPercent,
        stock: normalizedPayload.stock,
        minStock: normalizedPayload.minStock,
        unlimitedStock: normalizedPayload.unlimitedStock,
        isBulk: normalizedPayload.isBulk,
        metadata: normalizedPayload.metadata ?? {},
        isActive: true,
        updatedAt: nowIso,
      };

      const mutation: LocalInventoryOutbox = {
        clientMutationId: generateUUID(),
        storeId,
        mutationType: "create_product",
        productId: tempLocalId,
        clientProductId,
        productNameSnapshot: normalizedPayload.name,
        createdAt: nowIso,
        syncedAt: null,
        syncStatus: "pending",
        retryCount: 0,
        lastError: null,
        payload: normalizedPayload,
      };

      await posDb.products.put(localProduct);
      await posDb.inventoryOutbox.add(mutation);

      return { product: localProduct, mutation };
    }
  );
}

/**
 * Edita los datos y precios de un producto 100% offline en Dexie.js
 * y encola la mutación en inventoryOutbox (sin tocar stock absoluto).
 */
export async function updateProductOffline(params: {
  id: number;
  payload: UpdateProductMutationPayload;
}): Promise<{ product: LocalProduct; mutation: LocalInventoryOutbox }> {
  const cleanName = params.payload.name.trim();
  const cleanBarcode = params.payload.barcode?.trim() || null;
  const cleanDepartment = params.payload.department?.trim() || null;
  const cleanFamily = params.payload.familyGroup?.trim() || null;

  if (!cleanName) {
    throw new Error("El nombre del producto es obligatorio.");
  }

  return posDb.transaction(
    "rw",
    posDb.products,
    posDb.inventoryOutbox,
    posDb.syncMeta,
    async () => {
      const existing = await posDb.products.get(params.id);
      if (!existing) {
        throw new Error("Producto no encontrado en el catálogo local.");
      }

      if (cleanBarcode) {
        const duplicate = await posDb.products
          .where("barcode")
          .equals(cleanBarcode)
          .first();
        if (duplicate && duplicate.id !== existing.id) {
          throw new Error(
            `El código de barras ${cleanBarcode} ya pertenece a "${duplicate.name}".`
          );
        }
      }

      const storeId = existing.storeId || (await resolveLocalStoreId());
      const nowIso = new Date().toISOString();

      const normalizedPayload: UpdateProductMutationPayload = {
        barcode: cleanBarcode,
        name: cleanName,
        department: cleanDepartment,
        familyGroup: cleanFamily,
        costNet: Math.max(0, Math.round(params.payload.costNet)),
        salePriceGross: Math.max(0, Math.round(params.payload.salePriceGross)),
        pricingMode: params.payload.pricingMode,
        targetMarginPercent: Math.max(
          0,
          Math.min(500, Math.round(params.payload.targetMarginPercent))
        ),
        minStock: params.payload.unlimitedStock
          ? 0
          : Math.max(0, Math.round(params.payload.minStock)),
        unlimitedStock: Boolean(params.payload.unlimitedStock),
        isBulk: Boolean(params.payload.isBulk),
        isActive:
          typeof params.payload.isActive === "boolean"
            ? params.payload.isActive
            : existing.isActive,
        ...(params.payload.metadata !== undefined
          ? { metadata: params.payload.metadata }
          : {}),
      };

      const updatedProduct: LocalProduct = {
        ...existing,
        barcode: normalizedPayload.barcode,
        name: normalizedPayload.name,
        department: normalizedPayload.department ?? null,
        familyGroup: normalizedPayload.familyGroup,
        costNet: normalizedPayload.costNet,
        salePriceGross: normalizedPayload.salePriceGross,
        pricingMode: normalizedPayload.pricingMode,
        targetMarginPercent: normalizedPayload.targetMarginPercent,
        minStock: normalizedPayload.minStock,
        unlimitedStock: normalizedPayload.unlimitedStock,
        isBulk: normalizedPayload.isBulk,
        metadata:
          params.payload.metadata !== undefined
            ? params.payload.metadata
            : (existing.metadata ?? {}),
        isActive: normalizedPayload.isActive ?? existing.isActive,
        isPendingSync: true,
        updatedAt: nowIso,
      };

      const mutation: LocalInventoryOutbox = {
        clientMutationId: generateUUID(),
        storeId,
        mutationType: "update_product",
        productId: existing.id,
        clientProductId: existing.clientProductId ?? null,
        productNameSnapshot: normalizedPayload.name,
        createdAt: nowIso,
        syncedAt: null,
        syncStatus: "pending",
        retryCount: 0,
        lastError: null,
        payload: normalizedPayload,
      };

      await posDb.products.put(updatedProduct);
      await posDb.inventoryOutbox.add(mutation);

      return { product: updatedProduct, mutation };
    }
  );
}

/**
 * Registra una entrada de mercadería (+N) o ajuste/merma (-N) 100% offline en Dexie.js
 * aplicando el delta al instante en el stock local y encolando la variación inmutable en inventoryOutbox.
 */
export async function registerStockEntryOffline(params: {
  productId: number;
  payload: StockEntryMutationPayload;
}): Promise<{ product: LocalProduct; mutation: LocalInventoryOutbox }> {
  if (
    !Number.isInteger(params.payload.quantityDelta) ||
    params.payload.quantityDelta === 0
  ) {
    throw new Error("La variación de stock debe ser un número entero distinto de 0.");
  }

  return posDb.transaction(
    "rw",
    posDb.products,
    posDb.inventoryOutbox,
    posDb.syncMeta,
    async () => {
      const existing = await posDb.products.get(params.productId);
      if (!existing) {
        throw new Error("Producto no encontrado en el catálogo local.");
      }

      const nextStock = existing.stock + params.payload.quantityDelta;
      if (nextStock < 0) {
        throw new Error(
          `El stock no puede quedar negativo (disponible local: ${existing.stock}).`
        );
      }

      const storeId = existing.storeId || (await resolveLocalStoreId());
      const nowIso = new Date().toISOString();
      const hasNewCost =
        typeof params.payload.unitCostNet === "number" &&
        params.payload.unitCostNet >= 0;

      const normalizedPayload: StockEntryMutationPayload = {
        movementType: params.payload.movementType,
        quantityDelta: params.payload.quantityDelta,
        unitCostNet: hasNewCost ? Math.round(params.payload.unitCostNet!) : null,
        note: params.payload.note?.trim() || null,
      };

      const updatedProduct: LocalProduct = {
        ...existing,
        stock: nextStock,
        costNet: hasNewCost ? normalizedPayload.unitCostNet! : existing.costNet,
        isPendingSync: true,
        updatedAt: nowIso,
      };

      const mutation: LocalInventoryOutbox = {
        clientMutationId: generateUUID(),
        storeId,
        mutationType: "stock_entry",
        productId: existing.id,
        clientProductId: existing.clientProductId ?? null,
        productNameSnapshot: existing.name,
        createdAt: nowIso,
        syncedAt: null,
        syncStatus: "pending",
        retryCount: 0,
        lastError: null,
        payload: normalizedPayload,
      };

      await posDb.products.put(updatedProduct);
      await posDb.inventoryOutbox.add(mutation);

      return { product: updatedProduct, mutation };
    }
  );
}

/**
 * Encola una foto o PDF de factura comprimido localmente en Dexie.js
 * cuando no hay internet, para procesarla con Gemini apenas vuelva la conexión.
 */
export async function enqueueOfflineInvoice(input: {
  fileName: string;
  mimeType: string;
  base64Data: string;
  previewDataUrl: string | null;
  compressionLabel: string | null;
}): Promise<LocalQueuedInvoice> {
  const storeId = await resolveLocalStoreId();
  const record: LocalQueuedInvoice = {
    id: generateUUID(),
    storeId,
    fileName: input.fileName,
    mimeType: input.mimeType,
    base64Data: input.base64Data,
    previewDataUrl: input.previewDataUrl,
    compressionLabel: input.compressionLabel,
    createdAt: new Date().toISOString(),
  };
  await posDb.queuedInvoices.add(record);
  return record;
}

export async function removeQueuedInvoice(id: string): Promise<void> {
  await posDb.queuedInvoices.delete(id);
}

/**
 * Crea un cliente de fiado localmente en Dexie.js con UUID definitivo (funciona 100% offline).
 * Si se usa en una venta fiada offline, el servidor lo creará automáticamente al sincronizar la venta.
 */
export async function upsertLocalCreditCustomer(input: {
  id?: string;
  name: string;
  phone?: string | null;
  notes?: string | null;
  creditLimit?: number;
  currentBalance?: number;
  isPendingSync?: boolean;
}): Promise<LocalCreditCustomer> {
  const cleanName = input.name.trim();
  if (!cleanName) {
    throw new Error("El nombre del cliente es obligatorio.");
  }
  const storeId = await resolveLocalStoreId();
  const nowIso = new Date().toISOString();
  const record: LocalCreditCustomer = {
    id: input.id ?? generateUUID(),
    storeId,
    name: cleanName,
    phone: input.phone?.trim() || null,
    notes: input.notes?.trim() || null,
    creditLimit: Math.max(0, Math.round(input.creditLimit ?? 0)),
    currentBalance: Math.max(0, Math.round(input.currentBalance ?? 0)),
    isActive: true,
    createdAt: nowIso,
    updatedAt: nowIso,
    isPendingSync: input.isPendingSync ?? false,
  };
  await posDb.creditCustomers.put(record);
  return record;
}

export interface CloudSaleCacheInput {
  id: number;
  storeId?: string;
  clientSaleId: string;
  netAmount: number;
  taxAmount: number;
  totalAmount: number;
  taxRate: number;
  paymentMethod: PaymentMethod;
  cardType?: CardType | null;
  cashAmount?: number;
  cardAmount?: number;
  creditAmount?: number;
  creditCustomerId?: string | null;
  cashReceived: number | null;
  changeGiven: number | null;
  status: string;
  soldAt: string;
  syncedAt: string;
  metadata?: Record<string, unknown>;
  items: Array<{
    productId: number | null;
    itemType?: SaleItemType;
    productNameSnapshot: string;
    barcodeSnapshot: string | null;
    departmentSnapshot?: string | null;
    unitCostNetSnapshot: number | null;
    unitPriceGross: number;
    quantity: number;
    lineTotalGross: number;
    isBulk?: boolean;
  }>;
}

/**
 * Caché pasivo en Dexie.js de ventas consultadas en `/ventas`:
 * guarda copias con `syncStatus: "synced"` para visualizar historial y calcular
 * `/estadisticas` sin internet, sin sobrescribir jamás filas locales pendientes o en conflicto.
 */
export async function cacheCloudSalesInDexie(
  cloudSales: CloudSaleCacheInput[]
): Promise<void> {
  if (cloudSales.length === 0) return;
  const fallbackStoreId = await resolveLocalStoreId();

  await posDb.transaction("rw", posDb.salesOutbox, async () => {
    const ids = cloudSales.map((s) => s.clientSaleId);
    const existingRows = await posDb.salesOutbox.bulkGet(ids);

    const toPut: LocalSaleOutbox[] = [];
    const toDeleteVoided: string[] = [];

    for (let i = 0; i < cloudSales.length; i += 1) {
      const sale = cloudSales[i];
      const existing = existingRows[i];

      // Nunca pisar ventas locales aún pendientes, en sincronización o en conflicto
      if (existing && existing.syncStatus !== "synced") {
        continue;
      }

      if (sale.status === "voided") {
        if (existing) {
          toDeleteVoided.push(sale.clientSaleId);
        }
        continue;
      }

      const norm = normalizePaymentFields(sale);
      toPut.push({
        clientSaleId: sale.clientSaleId,
        storeId: sale.storeId ?? existing?.storeId ?? fallbackStoreId,
        soldAt: sale.soldAt,
        netAmount: sale.netAmount,
        taxAmount: sale.taxAmount,
        totalAmount: sale.totalAmount,
        taxRate: 19,
        paymentMethod: norm.paymentMethod,
        cardType: norm.cardType,
        cashAmount: norm.cashAmount,
        cardAmount: norm.cardAmount,
        creditAmount: norm.creditAmount,
        creditCustomerId: sale.creditCustomerId ?? null,
        creditCustomerNameSnapshot: existing?.creditCustomerNameSnapshot ?? null,
        cashReceived: sale.cashReceived,
        changeGiven: sale.changeGiven,
        mpReceiptIssued: existing?.mpReceiptIssued ?? false,
        metadata: sale.metadata ?? existing?.metadata ?? {},
        items: sale.items.map((item) => ({
          productId: item.productId,
          itemType: normalizeSaleItemType(item.itemType, item.productId),
          productNameSnapshot: item.productNameSnapshot,
          barcodeSnapshot: item.barcodeSnapshot,
          departmentSnapshot: item.departmentSnapshot ?? null,
          unitCostNetSnapshot: item.unitCostNetSnapshot ?? null,
          unitPriceGross: item.unitPriceGross,
          quantity: item.quantity,
          lineTotalGross: item.lineTotalGross,
          isBulk: item.isBulk,
        })),
        syncStatus: "synced",
        retryCount: 0,
        lastError: null,
        conflictItems: null,
        serverSaleId: sale.id,
        syncedAt: sale.syncedAt,
      });
    }

    if (toDeleteVoided.length > 0) {
      await posDb.salesOutbox.bulkDelete(toDeleteVoided);
    }
    if (toPut.length > 0) {
      await posDb.salesOutbox.bulkPut(toPut);
    }
  });
}

export interface ImportCatalogOfflineRow {
  action: "create_new" | "update_existing";
  matchedProductId: number | null;
  barcode: string | null;
  name: string;
  department: string | null;
  familyGroup: string | null;
  costNet: number;
  salePriceGross: number;
  stock: number;
  minStock: number;
  unlimitedStock: boolean;
  isBulk: boolean;
  ignorePriceAlert: boolean;
  pricingMode: PricingMode;
  targetMarginPercent: number;
  metadata?: Record<string, unknown>;
}

/**
 * Importa un lote de productos desde Excel / CSV 100% offline en Dexie.js:
 * aplica los cambios al instante en `posDb.products` (disponibles de inmediato en Caja e Inventario)
 * y encola mutaciones idempotentes (`create_product`, `update_product`, `stock_entry`) en `inventoryOutbox`.
 */
export async function importCatalogProductsOffline(params: {
  duplicatePolicy: "skip" | "update_info" | "update_add_stock";
  rows: ImportCatalogOfflineRow[];
}): Promise<{
  createdCount: number;
  updatedCount: number;
  skippedCount: number;
  queuedMutationsCount: number;
}> {
  const { duplicatePolicy, rows } = params;
  if (rows.length === 0) {
    throw new Error("Debes seleccionar al menos 1 producto para importar.");
  }

  for (const row of rows) {
    const cleanName = row.name.trim();
    if (!cleanName) {
      throw new Error("Hay filas sin nombre de producto válido.");
    }
    if (!Number.isFinite(row.salePriceGross) || Math.round(row.salePriceGross) < 1) {
      throw new Error(
        `El producto "${cleanName}" tiene precio de venta inválido (debe ser al menos $1 CLP).`
      );
    }
  }

  // Deduplicar filas dentro del mismo archivo por código de barras (última gana)
  const seenBarcodesInFile = new Map<string, number>();
  const dedupedRows: ImportCatalogOfflineRow[] = [];
  for (const row of rows) {
    const cleanBarcode = row.barcode?.trim() || null;
    if (cleanBarcode) {
      const prevIdx = seenBarcodesInFile.get(cleanBarcode);
      if (prevIdx !== undefined) {
        dedupedRows[prevIdx] = row;
        continue;
      }
      seenBarcodesInFile.set(cleanBarcode, dedupedRows.length);
    }
    dedupedRows.push(row);
  }

  return posDb.transaction(
    "rw",
    posDb.products,
    posDb.inventoryOutbox,
    posDb.syncMeta,
    async () => {
      const storeId = await resolveLocalStoreId();
      const existingProducts = await posDb.products.toArray();
      const existingById = new Map<number, LocalProduct>();
      const existingByBarcode = new Map<string, LocalProduct>();
      let minId = 0;

      for (const p of existingProducts) {
        existingById.set(p.id, p);
        if (p.barcode && p.barcode.trim()) {
          existingByBarcode.set(p.barcode.trim(), p);
        }
        if (p.id < minId) {
          minId = p.id;
        }
      }

      const nowIso = new Date().toISOString();
      const productsToPut: LocalProduct[] = [];
      const mutationsToAdd: LocalInventoryOutbox[] = [];
      let createdCount = 0;
      let updatedCount = 0;
      let skippedCount = 0;

      for (const row of dedupedRows) {
        const cleanName = row.name.trim().slice(0, 160);
        const cleanBarcode = row.barcode?.trim().slice(0, 80) || null;
        const cleanDepartment = row.department?.trim().slice(0, 80) || null;
        const cleanFamily = row.familyGroup?.trim().slice(0, 120) || null;
        const costNet = Math.max(0, Math.round(row.costNet));
        const salePriceGross = Math.max(1, Math.round(row.salePriceGross));
        const targetMarginPercent = Math.max(
          0,
          Math.min(500, Math.round(row.targetMarginPercent))
        );
        const unlimitedStock = Boolean(row.unlimitedStock);
        const isBulk = Boolean(row.isBulk);
        const stock = unlimitedStock ? 0 : Math.max(0, Math.round(row.stock));
        const minStock = unlimitedStock
          ? 0
          : Math.max(0, Math.round(row.minStock));

        const matchedById =
          row.action === "update_existing" && row.matchedProductId !== null
            ? existingById.get(row.matchedProductId)
            : undefined;
        const matchedByBarcode = cleanBarcode
          ? existingByBarcode.get(cleanBarcode)
          : undefined;
        const existing = matchedById ?? matchedByBarcode;

        if (existing) {
          if (duplicatePolicy === "skip") {
            skippedCount += 1;
            continue;
          }

          const canAssignBarcode =
            !existing.barcode &&
            cleanBarcode !== null &&
            !existingByBarcode.has(cleanBarcode);
          const nextBarcode = canAssignBarcode
            ? cleanBarcode
            : existing.barcode;
          const addStock =
            !unlimitedStock &&
            duplicatePolicy === "update_add_stock" &&
            stock > 0
              ? stock
              : 0;
          const nextStock = unlimitedStock
            ? 0
            : existing.stock + addStock;
          const nextMinStock = unlimitedStock ? 0 : existing.minStock;
          const nextDepartment = cleanDepartment ?? existing.department ?? null;
          const nextFamily = cleanFamily ?? existing.familyGroup ?? null;
          const nextMetadata = row.metadata ?? existing.metadata ?? {};

          const updatedProduct: LocalProduct = {
            ...existing,
            barcode: nextBarcode,
            name: cleanName,
            department: nextDepartment,
            familyGroup: nextFamily,
            costNet,
            salePriceGross,
            pricingMode: row.pricingMode,
            targetMarginPercent,
            stock: nextStock,
            minStock: nextMinStock,
            unlimitedStock,
            isBulk,
            ignorePriceAlert:
              Boolean(row.ignorePriceAlert) || Boolean(existing.ignorePriceAlert),
            metadata: nextMetadata,
            isActive: true,
            isPendingSync: true,
            updatedAt: nowIso,
          };

          const updatePayload: UpdateProductMutationPayload = {
            barcode: nextBarcode,
            name: cleanName,
            department: nextDepartment,
            familyGroup: nextFamily,
            costNet,
            salePriceGross,
            pricingMode: row.pricingMode,
            targetMarginPercent,
            minStock: nextMinStock,
            unlimitedStock,
            isBulk,
            isActive: true,
            metadata: nextMetadata,
          };

          mutationsToAdd.push({
            clientMutationId: generateUUID(),
            storeId,
            mutationType: "update_product",
            productId: existing.id,
            clientProductId: existing.clientProductId ?? null,
            productNameSnapshot: cleanName,
            createdAt: nowIso,
            syncedAt: null,
            syncStatus: "pending",
            retryCount: 0,
            lastError: null,
            payload: updatePayload,
          });

          if (addStock > 0) {
            const stockPayload: StockEntryMutationPayload = {
              movementType: "manual_entry",
              quantityDelta: addStock,
              unitCostNet: costNet,
              note: "Stock sumado desde importación offline Excel / CSV",
            };
            mutationsToAdd.push({
              clientMutationId: generateUUID(),
              storeId,
              mutationType: "stock_entry",
              productId: existing.id,
              clientProductId: existing.clientProductId ?? null,
              productNameSnapshot: cleanName,
              createdAt: nowIso,
              syncedAt: null,
              syncStatus: "pending",
              retryCount: 0,
              lastError: null,
              payload: stockPayload,
            });
          }

          productsToPut.push(updatedProduct);
          existingById.set(updatedProduct.id, updatedProduct);
          if (nextBarcode) {
            existingByBarcode.set(nextBarcode, updatedProduct);
          }
          updatedCount += 1;
        } else {
          minId -= 1;
          const tempLocalId = minId;
          const clientProductId = generateUUID();
          const createPayload: CreateProductMutationPayload = {
            barcode: cleanBarcode,
            name: cleanName,
            department: cleanDepartment,
            familyGroup: cleanFamily,
            costNet,
            salePriceGross,
            pricingMode: row.pricingMode,
            targetMarginPercent,
            stock,
            minStock,
            unlimitedStock,
            isBulk,
            metadata: row.metadata ?? {},
          };

          const newProduct: LocalProduct = {
            id: tempLocalId,
            storeId,
            clientProductId,
            isPendingSync: true,
            barcode: cleanBarcode,
            name: cleanName,
            department: cleanDepartment,
            familyGroup: cleanFamily,
            costNet,
            salePriceGross,
            pricingMode: row.pricingMode,
            targetMarginPercent,
            stock,
            minStock,
            unlimitedStock,
            isBulk,
            ignorePriceAlert: Boolean(row.ignorePriceAlert),
            metadata: row.metadata ?? {},
            isActive: true,
            updatedAt: nowIso,
          };

          mutationsToAdd.push({
            clientMutationId: generateUUID(),
            storeId,
            mutationType: "create_product",
            productId: tempLocalId,
            clientProductId,
            productNameSnapshot: cleanName,
            createdAt: nowIso,
            syncedAt: null,
            syncStatus: "pending",
            retryCount: 0,
            lastError: null,
            payload: createPayload,
          });

          productsToPut.push(newProduct);
          existingById.set(tempLocalId, newProduct);
          if (cleanBarcode) {
            existingByBarcode.set(cleanBarcode, newProduct);
          }
          createdCount += 1;
        }
      }

      if (productsToPut.length > 0) {
        await posDb.products.bulkPut(productsToPut);
      }
      if (mutationsToAdd.length > 0) {
        await posDb.inventoryOutbox.bulkAdd(mutationsToAdd);
      }

      return {
        createdCount,
        updatedCount,
        skippedCount,
        queuedMutationsCount: mutationsToAdd.length,
      };
    }
  );
}

/**
 * Registra una devolución de garantía / envase en efectivo 100% offline en Dexie.js
 * y la encola en `cashMovementsOutbox` para sincronizar idempotentemente hacia Neon.
 */
export async function recordDepositReturnOffline(input: {
  description: string;
  unitAmount: number;
  quantity: number;
}): Promise<LocalCashMovementOutbox> {
  const cleanDescription = input.description.trim().slice(0, 160);
  if (!cleanDescription) {
    throw new Error("Ingresa una descripción para la devolución.");
  }
  const cleanQty = Math.round(input.quantity);
  if (!Number.isInteger(cleanQty) || cleanQty < 1 || cleanQty > MAX_COMMON_ITEM_QTY) {
    throw new Error(
      `La cantidad a devolver debe ser un entero entre 1 y ${MAX_COMMON_ITEM_QTY.toLocaleString("es-CL")}.`
    );
  }
  const cleanUnitAmount = Math.round(input.unitAmount);
  if (!Number.isInteger(cleanUnitAmount) || cleanUnitAmount < 1 || cleanUnitAmount > 10_000_000) {
    throw new Error("El monto unitario a devolver debe estar entre $1 y $10.000.000 CLP.");
  }

  const totalAmount = cleanUnitAmount * cleanQty;
  if (totalAmount > 10_000_000) {
    throw new Error("El monto total de devolución no puede superar $10.000.000 CLP.");
  }
  const storeId = await resolveLocalStoreId();
  const record: LocalCashMovementOutbox = {
    clientMovementId: generateUUID(),
    serverMovementId: null,
    storeId,
    movementType: "deposit_return",
    paymentMethod: "cash",
    description: cleanDescription,
    quantity: cleanQty,
    amount: totalAmount,
    occurredAt: new Date().toISOString(),
    syncedAt: null,
    syncStatus: "pending",
    retryCount: 0,
    lastError: null,
  };

  await posDb.cashMovementsOutbox.add(record);
  return record;
}

/**
 * Registra una entrada (`cash_in`) o salida (`cash_out`) directa de efectivo en Caja
 * 100% offline en Dexie.js con contexto obligatorio y sincronización idempotente hacia Neon.
 */
export async function recordCashMovementOffline(input: {
  movementType: "cash_in" | "cash_out";
  description: string;
  amount: number;
}): Promise<LocalCashMovementOutbox> {
  const cleanDescription = input.description.trim().slice(0, 160);
  if (!cleanDescription) {
    throw new Error("Ingresa un contexto o motivo para el movimiento de caja.");
  }
  const cleanAmount = Math.round(input.amount);
  if (
    !Number.isInteger(cleanAmount) ||
    cleanAmount < 1 ||
    cleanAmount > 10_000_000
  ) {
    throw new Error("El monto debe estar entre $1 y $10.000.000 CLP.");
  }

  const storeId = await resolveLocalStoreId();
  const record: LocalCashMovementOutbox = {
    clientMovementId: generateUUID(),
    serverMovementId: null,
    storeId,
    movementType: input.movementType,
    paymentMethod: "cash",
    description: cleanDescription,
    quantity: 1,
    amount: cleanAmount,
    occurredAt: new Date().toISOString(),
    syncedAt: null,
    syncStatus: "pending",
    retryCount: 0,
    lastError: null,
  };

  await posDb.cashMovementsOutbox.add(record);
  return record;
}

/**
 * Caché pasivo en Dexie.js de movimientos de caja (devoluciones, entradas y salidas) ya confirmados en Neon,
 * sin sobrescribir jamás filas locales pendientes, en sincronización o en conflicto.
 */
export async function cacheCloudCashMovementsInDexie(
  rows: CloudCashMovementCacheInput[]
): Promise<void> {
  if (rows.length === 0) return;
  const fallbackStoreId = await resolveLocalStoreId();

  await posDb.transaction("rw", posDb.cashMovementsOutbox, async () => {
    const ids = rows.map((r) => r.clientMovementId);
    const existingRows = await posDb.cashMovementsOutbox.bulkGet(ids);
    const toPut: LocalCashMovementOutbox[] = [];

    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      const existing = existingRows[i];
      if (existing && existing.syncStatus !== "synced") {
        continue;
      }
      toPut.push({
        clientMovementId: row.clientMovementId,
        serverMovementId: row.id,
        storeId: row.storeId ?? existing?.storeId ?? fallbackStoreId,
        movementType: row.movementType,
        paymentMethod: "cash",
        description: row.description,
        quantity: row.quantity,
        amount: row.amount,
        occurredAt: row.occurredAt,
        syncedAt: row.createdAt ?? row.occurredAt,
        syncStatus: "synced",
        retryCount: 0,
        lastError: null,
      });
    }

    if (toPut.length > 0) {
      await posDb.cashMovementsOutbox.bulkPut(toPut);
    }
  });
}
