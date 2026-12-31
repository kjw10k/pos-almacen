import Dexie, { type EntityTable } from "dexie";
import type {
  ResolvedStoreConfig,
  StoreFeatureOverrides,
  StoreModuleConfigs,
  StoreUiOverrides,
} from "@/config/verticals";
import {
  breakdownGrossCLP,
  normalizePaymentFields,
  type CardType,
  type PaymentMethod,
  type PricingMode,
} from "@/lib/currency";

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
  productId: number;
  productNameSnapshot: string;
  barcodeSnapshot: string | null;
  departmentSnapshot?: string | null;
  unitCostNetSnapshot: number;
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
const DRAFT_CART_STORAGE_PREFIX = "pos_draft_cart_";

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

export function clearActiveLocalStoreSession(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(ACTIVE_STORE_STORAGE_KEY);
    window.localStorage.removeItem(LAST_BRANDING_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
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
  productId: number;
  quantity: number;
  /** Subtotal exacto en CLP cuando el cajero ingresó monto en pesos para un producto a granel (ej. $1.000 de pan) */
  lineTotalGrossOverride?: number;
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

  // Agrupar por productId para validar stock/cantidad real acumulada
  const aggByProduct = new Map<
    number,
    { quantity: number; lineTotalOverride: number | null }
  >();
  for (const line of params.lines) {
    const cleanQty = Math.round(line.quantity * 1000) / 1000;
    if (!Number.isFinite(cleanQty) || cleanQty <= 0) {
      throw new Error("Todas las cantidades deben ser mayores a 0.");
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

      if (totalAmount <= 0) {
        throw new Error(
          "No es posible registrar una venta con total $0 CLP."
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
        clientSaleId: crypto.randomUUID(),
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
      const clientProductId = crypto.randomUUID();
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
        clientMutationId: crypto.randomUUID(),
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
        clientMutationId: crypto.randomUUID(),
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
        clientMutationId: crypto.randomUUID(),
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
    id: crypto.randomUUID(),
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
    id: input.id ?? crypto.randomUUID(),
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
    productId: number;
    productNameSnapshot: string;
    barcodeSnapshot: string | null;
    departmentSnapshot?: string | null;
    unitCostNetSnapshot: number;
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
          productNameSnapshot: item.productNameSnapshot,
          barcodeSnapshot: item.barcodeSnapshot,
          departmentSnapshot: item.departmentSnapshot ?? null,
          unitCostNetSnapshot: item.unitCostNetSnapshot,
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
