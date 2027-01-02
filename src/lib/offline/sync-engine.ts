"use client";

import { normalizePaymentFields } from "@/lib/currency";
import { normalizeSaleItemType } from "@/lib/sale-item-types";
import { generateUUID } from "@/lib/uuid";
import {
  clearActiveLocalStoreSession,
  posDb,
  saveLastStoreBranding,
  saveLastStoreConfigSnapshot,
  setActiveLocalStoreId,
  SYNC_META_KEYS,
  type LocalCreditCustomer,
  type LocalInventoryOutbox,
  type LocalProduct,
  type LocalSaleOutbox,
  type LocalStoreInfo,
  type SaleConflictItem,
} from "./db";

function handleUnauthorizedSession(): void {
  clearActiveLocalStoreSession();
  if (
    typeof window !== "undefined" &&
    !window.location.pathname.startsWith("/login") &&
    !window.location.pathname.startsWith("/admin")
  ) {
    window.location.href = "/login";
  }
}

export interface SyncEngineState {
  isOnline: boolean;
  isSyncing: boolean;
  hasInitialCatalog: boolean;
  lastCheckedAt: string | null;
  lastCatalogSyncAt: string | null;
  lastError: string | null;
}

type StateListener = (state: SyncEngineState) => void;

interface SyncSaleApiSuccess {
  status: "synced" | "already_synced";
  serverSaleId: number;
  syncedAt: string;
}

interface SyncSaleApiConflict {
  error: string;
  code: "INSUFFICIENT_STOCK";
  conflicts: SaleConflictItem[];
}

interface SyncInventoryApiSuccess {
  status: "synced" | "already_synced";
  serverProductId: number;
  syncedAt: string;
  product: LocalProduct | null;
}

interface CatalogDeltaResponse {
  store: LocalStoreInfo;
  products: LocalProduct[];
  creditCustomers?: LocalCreditCustomer[];
  serverTimestamp: string;
  fullSync: boolean;
}

export const INITIAL_SYNC_ENGINE_STATE: SyncEngineState = {
  isOnline: true,
  isSyncing: false,
  hasInitialCatalog: false,
  lastCheckedAt: null,
  lastCatalogSyncAt: null,
  lastError: null,
};

let engineState: SyncEngineState = {
  ...INITIAL_SYNC_ENGINE_STATE,
  isOnline:
    typeof window !== "undefined" &&
    typeof navigator !== "undefined" &&
    typeof navigator.onLine === "boolean"
      ? navigator.onLine
      : true,
};

const listeners = new Set<StateListener>();
let inMemoryLock = false;
let started = false;
let backoffTimer: ReturnType<typeof setTimeout> | null = null;
let consecutiveFailures = 0;
let lastUnlimitedFlagsSignature: string | null = null;

/**
 * Época de catálogo: al cambiar este identificador, los navegadores fuerzan un
 * fullCatalogReset automático una sola vez (limpiando productos locales borrados/duplicados
 * en Neon sin afectar productos offline aún pendientes de subir).
 */
const CATALOG_RESET_EPOCH = "2026-12-31-dedup-v1";

/**
 * 0° PASO ESTRICTO (antes de inventoryOutbox y salesOutbox):
 * Sincroniza hacia Neon Postgres todos los productos locales con unlimited_stock = true
 * (y su is_bulk actual) para que ningún perecible/granel (como Pan) bloquee ventas
 * pendientes con CHECK (stock >= 0).
 */
async function pushUnlimitedFlagsToNeon(
  force = false
): Promise<{ synced: boolean; networkFailed: boolean }> {
  const allLocalProducts = await posDb.products.toArray();
  const unlimitedItems = allLocalProducts
    .filter((p) => p.id > 0 && Boolean(p.unlimitedStock))
    .map((p) => ({
      productId: p.id,
      isBulk: Boolean(p.isBulk),
    }))
    .sort((a, b) => a.productId - b.productId);

  if (unlimitedItems.length === 0) {
    return { synced: true, networkFailed: false };
  }

  const signature = unlimitedItems
    .map((item) => `${item.productId}:${item.isBulk ? 1 : 0}`)
    .join(",");

  if (!force && signature === lastUnlimitedFlagsSignature) {
    const [pendingSalesCount, conflictSalesCount] = await Promise.all([
      posDb.salesOutbox.where("syncStatus").equals("pending").count(),
      posDb.salesOutbox.where("syncStatus").equals("conflict").count(),
    ]);
    if (pendingSalesCount === 0 && conflictSalesCount === 0) {
      return { synced: true, networkFailed: false };
    }
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    let response: Response;
    try {
      response = await fetch("/api/sync/unlimited-flags", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: unlimitedItems }),
        cache: "no-store",
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    if (response.status === 401) {
      handleUnauthorizedSession();
      return { synced: false, networkFailed: false };
    }

    if (response.status === 403) {
      // Módulo desactivado en servidor: detener reintentos sobre este endpoint
      lastUnlimitedFlagsSignature = signature;
      return { synced: true, networkFailed: false };
    }

    if (response.ok) {
      lastUnlimitedFlagsSignature = signature;
      return { synced: true, networkFailed: false };
    }

    return { synced: false, networkFailed: false };
  } catch {
    return { synced: false, networkFailed: true };
  }
}

async function resetConflictsToPending(): Promise<void> {
  const [conflictInv, conflictSales] = await Promise.all([
    posDb.inventoryOutbox.where("syncStatus").equals("conflict").toArray(),
    posDb.salesOutbox.where("syncStatus").equals("conflict").toArray(),
  ]);

  if (conflictInv.length > 0) {
    await posDb.inventoryOutbox.bulkPut(
      conflictInv.map((m) => ({
        ...m,
        syncStatus: "pending" as const,
        lastError: null,
      }))
    );
  }

  if (conflictSales.length > 0) {
    await posDb.salesOutbox.bulkPut(
      conflictSales.map((sale) => ({
        ...sale,
        syncStatus: "pending" as const,
        lastError: null,
        conflictItems: null,
      }))
    );
  }
}

function emitState(patch: Partial<SyncEngineState>) {
  engineState = { ...engineState, ...patch };
  for (const listener of listeners) {
    listener(engineState);
  }
}

export function getSyncEngineState(): SyncEngineState {
  return engineState;
}

export function subscribeSyncEngine(listener: StateListener): () => void {
  listeners.add(listener);
  listener(engineState);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Ejecuta una función con exclusión mutua entre pestañas usando Web Locks API.
 */
async function withSyncLock<T>(fn: () => Promise<T>): Promise<T | null> {
  if (typeof navigator !== "undefined" && navigator.locks?.request) {
    return navigator.locks.request(
      "pos-almacen-sync-lock",
      { ifAvailable: true },
      async (lock) => {
        if (!lock) return null;
        return fn();
      }
    );
  }

  if (inMemoryLock) return null;
  inMemoryLock = true;
  try {
    return await fn();
  } finally {
    inMemoryLock = false;
  }
}

/**
 * Verifica salida real a internet + servidor Next.js/Neon (no confía solo en navigator.onLine).
 */
export async function checkRealConnectivity(): Promise<boolean> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 4500);

  try {
    const res = await fetch("/api/health", {
      method: "GET",
      cache: "no-store",
      signal: controller.signal,
    });
    if (res.status === 401 && typeof window !== "undefined") {
      // Sesión vencida o clave cambiada: volver a la pantalla de acceso.
      window.location.href = `/login?next=${encodeURIComponent(
        window.location.pathname
      )}`;
      return false;
    }
    const ok = res.ok;
    emitState({
      isOnline: ok,
      lastCheckedAt: new Date().toISOString(),
    });
    return ok;
  } catch {
    emitState({
      isOnline: false,
      lastCheckedAt: new Date().toISOString(),
    });
    return false;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Remapea atómicamente en IndexedDB un ID temporal negativo (producto creado offline)
 * al serverProductId asignado por Neon Postgres, actualizando el catálogo local,
 * mutaciones pendientes posteriores en inventoryOutbox y ventas pendientes en salesOutbox.
 */
async function remapTempProductIdInDexie(params: {
  oldLocalId: number;
  serverProductId: number;
  clientProductId: string | null;
  serverProduct: LocalProduct | null;
}): Promise<void> {
  const { oldLocalId, serverProductId, clientProductId, serverProduct } = params;
  if (oldLocalId === serverProductId) return;

  await posDb.transaction(
    "rw",
    posDb.products,
    posDb.inventoryOutbox,
    posDb.salesOutbox,
    async () => {
      const localProd = await posDb.products.get(oldLocalId);

      // 1. Remapear mutaciones restantes en inventoryOutbox que apuntaban al ID temporal
      const allInvMutations = await posDb.inventoryOutbox.toArray();
      const invUpdates: LocalInventoryOutbox[] = [];
      let hasMorePendingInvForProduct = false;

      for (const m of allInvMutations) {
        const matches =
          m.productId === oldLocalId ||
          (clientProductId !== null && m.clientProductId === clientProductId);
        if (!matches) continue;

        if (m.syncStatus === "pending" || m.syncStatus === "syncing") {
          hasMorePendingInvForProduct = true;
        }
        if (m.productId !== serverProductId) {
          invUpdates.push({ ...m, productId: serverProductId });
        }
      }
      if (invUpdates.length > 0) {
        await posDb.inventoryOutbox.bulkPut(invUpdates);
      }

      // 2. Remapear líneas de ventas pendientes/conflicto en salesOutbox que vendieron este producto offline
      const allSales = await posDb.salesOutbox.toArray();
      const saleUpdates: LocalSaleOutbox[] = [];
      let hasPendingSalesForProduct = false;

      for (const sale of allSales) {
        let touched = false;
        const nextItems = sale.items.map((item) => {
          if (item.productId === oldLocalId) {
            touched = true;
            return { ...item, productId: serverProductId };
          }
          return item;
        });

        if (touched) {
          if (sale.syncStatus === "pending" || sale.syncStatus === "syncing") {
            hasPendingSalesForProduct = true;
          }
          saleUpdates.push({ ...sale, items: nextItems });
        }
      }
      if (saleUpdates.length > 0) {
        await posDb.salesOutbox.bulkPut(saleUpdates);
      }

      // 3. Mover el producto en posDb.products al ID real de Neon preservando el stock local
      // si todavía quedan mutaciones de inventario o ventas pendientes por sincronizar
      await posDb.products.delete(oldLocalId);

      if (localProd) {
        const preserveLocalState =
          hasMorePendingInvForProduct || hasPendingSalesForProduct;
        const merged: LocalProduct =
          serverProduct && !preserveLocalState
            ? {
                ...serverProduct,
                clientProductId: clientProductId ?? localProd.clientProductId,
                isPendingSync: false,
              }
            : {
                ...(serverProduct ?? localProd),
                id: serverProductId,
                name: localProd.name,
                barcode: localProd.barcode,
                department: localProd.department ?? null,
                familyGroup: localProd.familyGroup,
                costNet: localProd.costNet,
                salePriceGross: localProd.salePriceGross,
                pricingMode: localProd.pricingMode,
                targetMarginPercent: localProd.targetMarginPercent,
                stock: localProd.stock,
                minStock: localProd.minStock,
                unlimitedStock: localProd.unlimitedStock,
                isBulk: localProd.isBulk,
                isActive: localProd.isActive,
                clientProductId: clientProductId ?? localProd.clientProductId,
                isPendingSync: preserveLocalState,
              };
        await posDb.products.put(merged);
      } else if (serverProduct) {
        await posDb.products.put({
          ...serverProduct,
          clientProductId,
          isPendingSync: false,
        });
      }
    }
  );
}

/**
 * 1° PASO ESTRICTO: Push FIFO de mutaciones de inventario pendientes (inventoryOutbox)
 * ANTES de subir ventas, para que productos nuevos y entradas de stock offline existan en Neon
 * antes de descontar ventas realizadas sin internet.
 */
async function pushPendingInventoryFIFO(): Promise<{
  networkFailed: boolean;
  pushedCount: number;
}> {
  const stuckSyncing = await posDb.inventoryOutbox
    .where("syncStatus")
    .equals("syncing")
    .toArray();
  if (stuckSyncing.length > 0) {
    await posDb.inventoryOutbox.bulkPut(
      stuckSyncing.map((m) => ({ ...m, syncStatus: "pending" as const }))
    );
  }

  const pendingOrder = await posDb.inventoryOutbox
    .where("syncStatus")
    .equals("pending")
    .sortBy("createdAt");

  let pushedCount = 0;

  for (const stub of pendingOrder) {
    // Releer desde Dexie en cada iteración para recibir productId recién remapeado
    const mutation = await posDb.inventoryOutbox.get(stub.clientMutationId);
    if (!mutation || mutation.syncStatus !== "pending") continue;

    // Si es una edición o entrada de stock sobre un producto creado offline cuyo create_product aún no tiene ID real
    if (mutation.mutationType !== "create_product" && mutation.productId <= 0) {
      await posDb.inventoryOutbox.update(mutation.clientMutationId, {
        syncStatus: "conflict",
        retryCount: mutation.retryCount + 1,
        lastError:
          "Depende de la creación de un producto offline que aún no pudo sincronizarse en Neon.",
      });
      continue;
    }

    await posDb.inventoryOutbox.update(mutation.clientMutationId, {
      syncStatus: "syncing",
      lastError: null,
    });

    try {
      const bodyPayload =
        mutation.mutationType === "create_product"
          ? {
              clientMutationId: mutation.clientMutationId,
              mutationType: "create_product" as const,
              clientProductId: mutation.clientProductId ?? generateUUID(),
              createdAt: mutation.createdAt,
              payload: mutation.payload,
            }
          : {
              clientMutationId: mutation.clientMutationId,
              mutationType: mutation.mutationType,
              productId: mutation.productId,
              clientProductId: mutation.clientProductId,
              createdAt: mutation.createdAt,
              payload: mutation.payload,
            };

      const response = await fetch("/api/sync/inventory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify(bodyPayload),
      });

      if (response.ok) {
        const data = (await response.json()) as SyncInventoryApiSuccess;

        await posDb.inventoryOutbox.update(mutation.clientMutationId, {
          syncStatus: "synced",
          productId: data.serverProductId,
          syncedAt: data.syncedAt,
          lastError: null,
        });

        if (
          mutation.mutationType === "create_product" &&
          mutation.productId < 0 &&
          data.serverProductId > 0
        ) {
          await remapTempProductIdInDexie({
            oldLocalId: mutation.productId,
            serverProductId: data.serverProductId,
            clientProductId: mutation.clientProductId,
            serverProduct: data.product,
          });
        } else if (data.product) {
          // Si ya no quedan más mutaciones ni ventas pendientes para este producto, quitar marca pendiente
          const remainingForProd = await posDb.inventoryOutbox
            .where("syncStatus")
            .anyOf(["pending", "syncing"])
            .filter((m) => m.productId === data.serverProductId)
            .count();
          if (remainingForProd === 0) {
            const currentLocal = await posDb.products.get(data.serverProductId);
            if (currentLocal) {
              await posDb.products.put({
                ...currentLocal,
                isPendingSync: false,
              });
            }
          }
        }

        pushedCount += 1;
        continue;
      }

      if (response.status === 401) {
        await posDb.inventoryOutbox.update(mutation.clientMutationId, {
          syncStatus: "pending",
        });
        handleUnauthorizedSession();
        return { networkFailed: true, pushedCount };
      }

      if (response.status === 403) {
        const errBody = (await response.json().catch(() => null)) as {
          error?: string;
          module?: string;
          message?: string;
        } | null;
        await posDb.inventoryOutbox.update(mutation.clientMutationId, {
          syncStatus: "conflict",
          retryCount: mutation.retryCount + 1,
          lastError:
            errBody?.message ||
            (errBody?.module
              ? `Módulo desactivado (${errBody.module}). Actualiza la configuración del local.`
              : "Módulo desactivado para este local (HTTP 403)."),
        });
        continue;
      }

      if (
        response.status === 409 ||
        response.status === 400 ||
        response.status === 422
      ) {
        const errBody = (await response.json().catch(() => null)) as {
          error?: string;
        } | null;
        await posDb.inventoryOutbox.update(mutation.clientMutationId, {
          syncStatus: "conflict",
          retryCount: mutation.retryCount + 1,
          lastError:
            errBody?.error ||
            `Conflicto al sincronizar inventario (HTTP ${response.status}).`,
        });
        continue;
      }

      // 5xx: reintento automático con backoff
      await posDb.inventoryOutbox.update(mutation.clientMutationId, {
        syncStatus: "pending",
        retryCount: mutation.retryCount + 1,
        lastError: `Error temporal del servidor (HTTP ${response.status}). Se reintentará automáticamente.`,
      });
      return { networkFailed: true, pushedCount };
    } catch {
      await posDb.inventoryOutbox.update(mutation.clientMutationId, {
        syncStatus: "pending",
        retryCount: mutation.retryCount + 1,
        lastError:
          "Sin conexión al sincronizar inventario. Se reintentará automáticamente.",
      });
      return { networkFailed: true, pushedCount };
    }
  }

  return { networkFailed: false, pushedCount };
}

/**
 * 2° PASO ESTRICTO: Push FIFO de ventas pendientes en salesOutbox hacia Neon.
 */
async function pushPendingSalesFIFO(): Promise<{
  networkFailed: boolean;
  pushedCount: number;
}> {
  // Recuperar ventas que quedaron en 'syncing' por cierre abrupto de pestaña
  const stuckSyncing = await posDb.salesOutbox
    .where("syncStatus")
    .equals("syncing")
    .toArray();
  if (stuckSyncing.length > 0) {
    await posDb.salesOutbox.bulkPut(
      stuckSyncing.map((s) => ({ ...s, syncStatus: "pending" as const }))
    );
  }

  const pendingSales = await posDb.salesOutbox
    .where("syncStatus")
    .equals("pending")
    .sortBy("soldAt");

  let pushedCount = 0;

  for (const stub of pendingSales) {
    // Releer desde Dexie por si un producto offline recién fue remapeado a su ID real
    const sale = await posDb.salesOutbox.get(stub.clientSaleId);
    if (!sale || sale.syncStatus !== "pending") continue;

    // Si algún ítem todavía tiene ID temporal negativo, la creación del producto falló y requiere resolver conflicto primero
    if (sale.items.some((item) => item.productId !== null && item.productId <= 0)) {
      await posDb.salesOutbox.update(sale.clientSaleId, {
        syncStatus: "conflict",
        retryCount: sale.retryCount + 1,
        lastError:
          "Esta venta incluye un producto creado sin internet cuya sincronización en Neon tiene un conflicto pendiente.",
      });
      continue;
    }

    await posDb.salesOutbox.update(sale.clientSaleId, {
      syncStatus: "syncing",
      lastError: null,
    });

    try {
      const normPay = normalizePaymentFields(sale);
      const response = await fetch("/api/sync/sales", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          clientSaleId: sale.clientSaleId,
          soldAt: sale.soldAt,
          paymentMethod: normPay.paymentMethod,
          cardType: normPay.cardType,
          cashAmount: normPay.cashAmount,
          cardAmount: normPay.cardAmount,
          creditAmount: normPay.creditAmount,
          creditCustomerId: sale.creditCustomerId ?? null,
          creditCustomerNameSnapshot: sale.creditCustomerNameSnapshot ?? null,
          creditCustomerPhoneSnapshot: sale.creditCustomerPhoneSnapshot ?? null,
          creditCustomerNotesSnapshot: sale.creditCustomerNotesSnapshot ?? null,
          cashReceived:
            normPay.paymentMethod === "cash" ? sale.cashReceived : null,
          changeGiven:
            normPay.paymentMethod === "cash" ? sale.changeGiven : null,
          netAmount: sale.netAmount,
          taxAmount: sale.taxAmount,
          totalAmount: sale.totalAmount,
          taxRate: sale.taxRate,
          metadata: sale.metadata ?? {},
          items: sale.items.map((item) => {
            const itemType = normalizeSaleItemType(
              item.itemType,
              item.productId
            );
            return {
              ...item,
              itemType,
              unitCostNetSnapshot:
                itemType === "CATALOG"
                  ? (item.unitCostNetSnapshot ?? 0)
                  : itemType === "AD_HOC"
                    ? (item.unitCostNetSnapshot ?? null)
                    : null,
            };
          }),
        }),
      });

      if (response.ok) {
        const data = (await response.json()) as SyncSaleApiSuccess;
        await posDb.salesOutbox.update(sale.clientSaleId, {
          syncStatus: "synced",
          serverSaleId: data.serverSaleId,
          syncedAt: data.syncedAt,
          lastError: null,
          conflictItems: null,
        });
        pushedCount += 1;
        continue;
      }

      if (response.status === 401) {
        await posDb.salesOutbox.update(sale.clientSaleId, {
          syncStatus: "pending",
        });
        handleUnauthorizedSession();
        return { networkFailed: true, pushedCount };
      }

      if (response.status === 409) {
        const conflictData = (await response.json()) as SyncSaleApiConflict;
        await posDb.salesOutbox.update(sale.clientSaleId, {
          syncStatus: "conflict",
          retryCount: sale.retryCount + 1,
          lastError:
            conflictData.error ||
            "Stock insuficiente en servidor al sincronizar la venta.",
          conflictItems: conflictData.conflicts ?? null,
        });
        // No bloquea el resto de la cola FIFO
        continue;
      }

      if (response.status === 403) {
        const body = (await response.json().catch(() => null)) as {
          error?: string;
          module?: string;
          message?: string;
        } | null;
        await posDb.salesOutbox.update(sale.clientSaleId, {
          syncStatus: "conflict",
          retryCount: sale.retryCount + 1,
          lastError:
            body?.message ||
            (body?.module
              ? `Módulo desactivado (${body.module}): esta venta no puede sincronizarse hasta reactivar el módulo.`
              : "Operación bloqueada: módulo desactivado para este local (HTTP 403)."),
        });
        continue;
      }

      if (response.status === 400 || response.status === 422) {
        const body = (await response.json().catch(() => null)) as {
          error?: string;
          details?: Array<{ path?: string; message?: string }>;
        } | null;
        const firstDetail = body?.details?.[0]?.message;
        const composedError = firstDetail
          ? `${body?.error || "Datos de venta inválidos"}: ${firstDetail}`
          : body?.error ||
            `Error de validación del servidor (HTTP ${response.status}).`;
        await posDb.salesOutbox.update(sale.clientSaleId, {
          syncStatus: "conflict",
          retryCount: sale.retryCount + 1,
          lastError: composedError,
        });
        continue;
      }

      // 5xx: error transitorio de servidor, volver a pending y reintentar con backoff
      await posDb.salesOutbox.update(sale.clientSaleId, {
        syncStatus: "pending",
        retryCount: sale.retryCount + 1,
        lastError: `Error temporal del servidor (HTTP ${response.status}). Se reintentará automáticamente.`,
      });
      return { networkFailed: true, pushedCount };
    } catch {
      await posDb.salesOutbox.update(sale.clientSaleId, {
        syncStatus: "pending",
        retryCount: sale.retryCount + 1,
        lastError: "Sin conexión al intentar sincronizar. Se reintentará automáticamente.",
      });
      return { networkFailed: true, pushedCount };
    }
  }

  return { networkFailed: false, pushedCount };
}

/**
 * 2b° PASO: Push FIFO de egresos de caja pendientes (devoluciones de garantía/envases) hacia Neon.
 */
async function pushPendingCashMovementsFIFO(): Promise<{
  networkFailed: boolean;
  pushedCount: number;
}> {
  const stuckSyncing = await posDb.cashMovementsOutbox
    .where("syncStatus")
    .equals("syncing")
    .toArray();
  if (stuckSyncing.length > 0) {
    await posDb.cashMovementsOutbox.bulkPut(
      stuckSyncing.map((m) => ({ ...m, syncStatus: "pending" as const }))
    );
  }

  const pending = await posDb.cashMovementsOutbox
    .where("syncStatus")
    .equals("pending")
    .sortBy("occurredAt");

  let pushedCount = 0;

  for (const stub of pending) {
    const mov = await posDb.cashMovementsOutbox.get(stub.clientMovementId);
    if (!mov || mov.syncStatus !== "pending") continue;

    await posDb.cashMovementsOutbox.update(mov.clientMovementId, {
      syncStatus: "syncing",
      lastError: null,
    });

    try {
      const response = await fetch("/api/sync/cash-movements", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          clientMovementId: mov.clientMovementId,
          movementType: mov.movementType,
          paymentMethod: mov.paymentMethod,
          description: mov.description,
          quantity: mov.quantity,
          amount: mov.amount,
          occurredAt: mov.occurredAt,
        }),
      });

      if (response.ok) {
        const data = (await response.json()) as {
          serverMovementId: number;
          syncedAt: string;
        };
        await posDb.cashMovementsOutbox.update(mov.clientMovementId, {
          syncStatus: "synced",
          serverMovementId: data.serverMovementId,
          syncedAt: data.syncedAt,
          lastError: null,
        });
        pushedCount += 1;
        continue;
      }

      if (response.status === 401) {
        await posDb.cashMovementsOutbox.update(mov.clientMovementId, {
          syncStatus: "pending",
        });
        handleUnauthorizedSession();
        return { networkFailed: true, pushedCount };
      }

      if (response.status === 403) {
        const errBody = (await response.json().catch(() => null)) as {
          error?: string;
          module?: string;
          message?: string;
        } | null;
        await posDb.cashMovementsOutbox.update(mov.clientMovementId, {
          syncStatus: "conflict",
          retryCount: mov.retryCount + 1,
          lastError:
            errBody?.message ||
            (errBody?.module
              ? `Módulo desactivado (${errBody.module}): esta devolución no puede sincronizarse hasta reactivar el módulo.`
              : "Operación bloqueada: módulo desactivado para este local (HTTP 403)."),
        });
        continue;
      }

      if (
        response.status === 400 ||
        response.status === 409 ||
        response.status === 422
      ) {
        const errBody = (await response.json().catch(() => null)) as {
          error?: string;
        } | null;
        await posDb.cashMovementsOutbox.update(mov.clientMovementId, {
          syncStatus: "conflict",
          retryCount: mov.retryCount + 1,
          lastError:
            errBody?.error ||
            `Error al sincronizar devolución (HTTP ${response.status}).`,
        });
        continue;
      }

      await posDb.cashMovementsOutbox.update(mov.clientMovementId, {
        syncStatus: "pending",
        retryCount: mov.retryCount + 1,
        lastError: `Error temporal del servidor (HTTP ${response.status}). Se reintentará automáticamente.`,
      });
      return { networkFailed: true, pushedCount };
    } catch {
      await posDb.cashMovementsOutbox.update(mov.clientMovementId, {
        syncStatus: "pending",
        retryCount: mov.retryCount + 1,
        lastError:
          "Sin conexión al sincronizar devolución. Se reintentará automáticamente.",
      });
      return { networkFailed: true, pushedCount };
    }
  }

  return { networkFailed: false, pushedCount };
}

/**
 * 3° PASO ESTRICTO: Pull incremental del catálogo por cursor updated_at.
 * Jamás pisa cambios locales de inventario ni ventas todavía pendientes.
 */
async function pullCatalogDeltaInternal(): Promise<void> {
  // Seguridad: si aún hay mutaciones de inventario o ventas pendientes sin subir, no pisar el estado local
  const [remainingPendingSales, remainingPendingInventory] = await Promise.all([
    posDb.salesOutbox
      .where("syncStatus")
      .anyOf(["pending", "syncing"])
      .count(),
    posDb.inventoryOutbox
      .where("syncStatus")
      .anyOf(["pending", "syncing"])
      .count(),
  ]);

  if (remainingPendingSales > 0 || remainingPendingInventory > 0) {
    return;
  }

  const [lastMeta, resetMeta] = await Promise.all([
    posDb.syncMeta.get(SYNC_META_KEYS.LAST_CATALOG_SYNC_AT),
    posDb.syncMeta.get(SYNC_META_KEYS.CATALOG_RESET_EPOCH),
  ]);
  const localProductsSample = await posDb.products.limit(1).toArray();
  const needsCatalogReset = resetMeta?.value !== CATALOG_RESET_EPOCH;
  const needsSchemaBackfill =
    localProductsSample.length > 0 &&
    (localProductsSample[0].pricingMode === undefined ||
      localProductsSample[0].familyGroup === undefined ||
      localProductsSample[0].department === undefined ||
      localProductsSample[0].unlimitedStock === undefined ||
      localProductsSample[0].isBulk === undefined ||
      localProductsSample[0].ignorePriceAlert === undefined ||
      localProductsSample[0].metadata === undefined);
  const since =
    localProductsSample.length > 0 &&
    !needsCatalogReset &&
    !needsSchemaBackfill &&
    lastMeta?.value
      ? lastMeta.value
      : null;

  const url = since
    ? `/api/sync/catalog?since=${encodeURIComponent(since)}`
    : "/api/sync/catalog";

  const response = await fetch(url, {
    method: "GET",
    cache: "no-store",
  });

  if (response.status === 401) {
    handleUnauthorizedSession();
    return;
  }

  if (!response.ok) {
    throw new Error(`Error al descargar catálogo (HTTP ${response.status})`);
  }

  const payload = (await response.json()) as CatalogDeltaResponse;

  // Aislamiento estricto SaaS: si la sesión activa corresponde a otro store_id,
  // fijar ese store_id en localStorage y recargar para abrir su IndexedDB dedicado.
  if (posDb.boundStoreId !== payload.store.id) {
    setActiveLocalStoreId(payload.store.id);
    saveLastStoreBranding({
      name: payload.store.name,
      logoUrl: payload.store.logoUrl ?? null,
      primaryColor: payload.store.primaryColor || "#10b981",
    });
    saveLastStoreConfigSnapshot(payload.store);
    if (typeof window !== "undefined") {
      window.location.reload();
    }
    return;
  }

  saveLastStoreBranding({
    name: payload.store.name,
    logoUrl: payload.store.logoUrl ?? null,
    primaryColor: payload.store.primaryColor || "#10b981",
  });
  saveLastStoreConfigSnapshot(payload.store);

  await posDb.transaction(
    "rw",
    posDb.products,
    posDb.syncMeta,
    posDb.storeConfig,
    posDb.creditCustomers,
    async () => {
      // En fullSync (incluye fullCatalogReset tras deduplicación en Neon):
      // borrar todos los productos sincronizados (id > 0) antes de reinsertar el catálogo limpio
      // para eliminar inmediatamente cualquier duplicado o producto borrado en el servidor.
      if (payload.fullSync) {
        await posDb.products.where("id").above(0).delete();
      }

      if (payload.products.length > 0) {
        await posDb.products.bulkPut(payload.products);
      }

      if (payload.creditCustomers && payload.creditCustomers.length > 0) {
        await posDb.creditCustomers.bulkPut(
          payload.creditCustomers.map((c) => ({ ...c, isPendingSync: false }))
        );
      }

      await posDb.storeConfig.put(payload.store);
      await posDb.syncMeta.bulkPut([
        {
          key: SYNC_META_KEYS.LAST_CATALOG_SYNC_AT,
          value: payload.serverTimestamp,
        },
        {
          key: SYNC_META_KEYS.CATALOG_RESET_EPOCH,
          value: CATALOG_RESET_EPOCH,
        },
        {
          key: SYNC_META_KEYS.ACTIVE_STORE,
          value: JSON.stringify(payload.store),
        },
      ]);
    }
  );

  emitState({
    hasInitialCatalog: true,
    lastCatalogSyncAt: payload.serverTimestamp,
    lastError: null,
  });
}

function scheduleNextBackoff() {
  if (backoffTimer) {
    clearTimeout(backoffTimer);
    backoffTimer = null;
  }

  const delayMs = Math.min(30_000, 4_000 * Math.pow(2, Math.min(consecutiveFailures, 3)));
  backoffTimer = setTimeout(() => {
    backoffTimer = null;
    void runSyncCycle();
  }, delayMs);
}

export interface RunSyncCycleOptions {
  forceUnlimitedFlags?: boolean;
  autoRetryConflicts?: boolean;
}

/**
 * Ejecuta un ciclo completo de sincronización:
 * 1° Health -> 2° Push Unlimited Flags -> 3° (Opcional) Reintentar Conflictos ->
 * 4° Push FIFO Inventario -> 5° Push FIFO Ventas -> 6° Pull Delta Catálogo.
 */
export async function runSyncCycle(
  options?: RunSyncCycleOptions
): Promise<boolean> {
  const result = await withSyncLock(async () => {
    emitState({ isSyncing: true });

    try {
      const online = await checkRealConnectivity();
      if (!online) {
        consecutiveFailures += 1;
        emitState({
          isOnline: false,
          isSyncing: false,
        });
        scheduleNextBackoff();
        return false;
      }

      // 1° Sincronizar banderas unlimited_stock e is_bulk desde Dexie.js hacia Neon
      const flagsResult = await pushUnlimitedFlagsToNeon(
        Boolean(options?.forceUnlimitedFlags || options?.autoRetryConflicts)
      );
      if (flagsResult.networkFailed) {
        consecutiveFailures += 1;
        emitState({
          isOnline: false,
          isSyncing: false,
          lastError:
            "Conexión interrumpida al sincronizar productos de stock ilimitado.",
        });
        scheduleNextBackoff();
        return false;
      }

      // 2° Si corresponde (inicio online, reconexión o "Reintentar todo ahora"),
      // devolver conflictos a pending justo después de actualizar unlimited_stock en Neon
      if (options?.autoRetryConflicts) {
        await resetConflictsToPending();
      }

      const invPushResult = await pushPendingInventoryFIFO();
      if (invPushResult.networkFailed) {
        consecutiveFailures += 1;
        emitState({
          isOnline: false,
          isSyncing: false,
          lastError:
            "Conexión interrumpida al sincronizar cambios de inventario.",
        });
        scheduleNextBackoff();
        return false;
      }

      const pushResult = await pushPendingSalesFIFO();
      if (pushResult.networkFailed) {
        consecutiveFailures += 1;
        emitState({
          isOnline: false,
          isSyncing: false,
          lastError: "Conexión interrumpida durante la sincronización.",
        });
        scheduleNextBackoff();
        return false;
      }

      const cashMovResult = await pushPendingCashMovementsFIFO();
      if (cashMovResult.networkFailed) {
        consecutiveFailures += 1;
        emitState({
          isOnline: false,
          isSyncing: false,
          lastError: "Conexión interrumpida al sincronizar devoluciones.",
        });
        scheduleNextBackoff();
        return false;
      }

      await pullCatalogDeltaInternal();

      consecutiveFailures = 0;
      emitState({
        isOnline: true,
        isSyncing: false,
        lastError: null,
      });

      return true;
    } catch (err) {
      consecutiveFailures += 1;
      emitState({
        isSyncing: false,
        lastError:
          err instanceof Error ? err.message : "Error desconocido de sincronización",
      });
      scheduleNextBackoff();
      return false;
    }
  });

  return result ?? false;
}

/**
 * Fuerza un Pull incremental inmediato del catálogo (útil tras crear/editar productos o stock en /inventario).
 */
export async function pullCatalogDelta(): Promise<boolean> {
  return runSyncCycle({ forceUnlimitedFlags: true });
}

/**
 * Fuerza un reinicio y re-descarga completa del catálogo local en Dexie.js desde Neon
 * (borrando cualquier duplicado o producto eliminado en servidor).
 */
export async function fullCatalogReset(): Promise<boolean> {
  await posDb.syncMeta.bulkDelete([
    SYNC_META_KEYS.LAST_CATALOG_SYNC_AT,
    SYNC_META_KEYS.CATALOG_RESET_EPOCH,
  ]);
  return runSyncCycle({ forceUnlimitedFlags: true });
}

/**
 * Reintenta con 1 clic una venta marcada en conflicto (rojo) luego de ajustar stock en /inventario.
 * Sincroniza primero las banderas unlimited_stock hacia Neon.
 */
export async function retryConflictSale(clientSaleId: string): Promise<boolean> {
  const existing: LocalSaleOutbox | undefined =
    await posDb.salesOutbox.get(clientSaleId);
  if (!existing) return false;

  await posDb.salesOutbox.update(clientSaleId, {
    syncStatus: "pending",
    lastError: null,
    conflictItems: null,
  });

  return runSyncCycle({ forceUnlimitedFlags: true });
}

/**
 * Descarta una venta en conflicto no recuperable (ej. error de validación 400 o prueba inválida)
 * eliminándola de salesOutbox local.
 */
export async function discardConflictSale(clientSaleId: string): Promise<void> {
  const existing = await posDb.salesOutbox.get(clientSaleId);
  if (!existing || existing.syncStatus !== "conflict") return;
  await posDb.salesOutbox.delete(clientSaleId);
}

/**
 * Reintenta con 1 clic todas las ventas en conflicto (sincronizando primero unlimited_stock).
 */
export async function retryAllConflictSales(): Promise<boolean> {
  const conflicts = await posDb.salesOutbox
    .where("syncStatus")
    .equals("conflict")
    .toArray();

  if (conflicts.length > 0) {
    await posDb.salesOutbox.bulkPut(
      conflicts.map((sale) => ({
        ...sale,
        syncStatus: "pending" as const,
        lastError: null,
        conflictItems: null,
      }))
    );
  }

  return runSyncCycle({ forceUnlimitedFlags: true });
}

/**
 * Ejecuta sincronización completa de banderas unlimited_stock y reintenta automáticamente
 * todas las acciones en revisión (inventario y ventas en conflicto o pendientes).
 */
export async function retryAllPendingAndConflictActions(): Promise<boolean> {
  return runSyncCycle({
    forceUnlimitedFlags: true,
    autoRetryConflicts: true,
  });
}

/**
 * Reintenta con 1 clic una mutación de inventario en conflicto.
 */
export async function retryConflictInventoryMutation(
  clientMutationId: string
): Promise<boolean> {
  const existing = await posDb.inventoryOutbox.get(clientMutationId);
  if (!existing) return false;

  await posDb.inventoryOutbox.update(clientMutationId, {
    syncStatus: "pending",
    lastError: null,
  });

  return runSyncCycle();
}

/**
 * Descarta una mutación de inventario en conflicto si el usuario decide omitirla.
 */
export async function discardConflictInventoryMutation(
  clientMutationId: string
): Promise<void> {
  await posDb.inventoryOutbox.delete(clientMutationId);
}

/**
 * Reintenta todas las mutaciones de inventario en conflicto.
 */
export async function retryAllConflictInventoryMutations(): Promise<boolean> {
  const conflicts = await posDb.inventoryOutbox
    .where("syncStatus")
    .equals("conflict")
    .toArray();

  if (conflicts.length === 0) return true;

  await posDb.inventoryOutbox.bulkPut(
    conflicts.map((m) => ({
      ...m,
      syncStatus: "pending" as const,
      lastError: null,
    }))
  );

  return runSyncCycle();
}

/**
 * Inicia listeners globales del navegador y verificación periódica cuando hay cola pendiente.
 */
export function startSyncEngine(): () => void {
  if (typeof window === "undefined") return () => {};

  if (started) {
    return () => {};
  }
  started = true;

  // Hidratar estado inicial desde IndexedDB y ejecutar ciclo con sync de unlimited_stock + auto-reintento de conflictos
  void (async () => {
    const [count, lastMeta] = await Promise.all([
      posDb.products.count(),
      posDb.syncMeta.get(SYNC_META_KEYS.LAST_CATALOG_SYNC_AT),
    ]);
    emitState({
      hasInitialCatalog: count > 0,
      lastCatalogSyncAt: lastMeta?.value ?? null,
    });
    await runSyncCycle({
      forceUnlimitedFlags: true,
      autoRetryConflicts: true,
    });
  })();

  const handleOnline = () => {
    consecutiveFailures = 0;
    void runSyncCycle({
      forceUnlimitedFlags: true,
      autoRetryConflicts: true,
    });
  };

  const handleOffline = () => {
    emitState({ isOnline: false, lastCheckedAt: new Date().toISOString() });
    scheduleNextBackoff();
  };

  const handleVisibility = () => {
    if (document.visibilityState === "visible") {
      void runSyncCycle();
    }
  };

  // Latido cada 45s para confirmar salida real a internet o drenar colas pendientes
  const heartbeatId = setInterval(() => {
    if (document.visibilityState === "visible") {
      void (async () => {
        const [pendingSales, pendingInv] = await Promise.all([
          posDb.salesOutbox.where("syncStatus").equals("pending").count(),
          posDb.inventoryOutbox.where("syncStatus").equals("pending").count(),
        ]);
        if (pendingSales > 0 || pendingInv > 0 || !engineState.isOnline) {
          await runSyncCycle();
        } else {
          await checkRealConnectivity();
        }
      })();
    }
  }, 45_000);

  window.addEventListener("online", handleOnline);
  window.addEventListener("offline", handleOffline);
  document.addEventListener("visibilitychange", handleVisibility);

  return () => {
    started = false;
    clearInterval(heartbeatId);
    if (backoffTimer) {
      clearTimeout(backoffTimer);
      backoffTimer = null;
    }
    window.removeEventListener("online", handleOnline);
    window.removeEventListener("offline", handleOffline);
    document.removeEventListener("visibilitychange", handleVisibility);
  };
}
