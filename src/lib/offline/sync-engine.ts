"use client";

import {
  clearActiveLocalStoreSession,
  posDb,
  saveLastStoreBranding,
  setActiveLocalStoreId,
  SYNC_META_KEYS,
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

interface CatalogDeltaResponse {
  store: LocalStoreInfo;
  products: LocalProduct[];
  serverTimestamp: string;
  fullSync: boolean;
}

let engineState: SyncEngineState = {
  isOnline: typeof navigator !== "undefined" ? navigator.onLine : true,
  isSyncing: false,
  hasInitialCatalog: false,
  lastCheckedAt: null,
  lastCatalogSyncAt: null,
  lastError: null,
};

const listeners = new Set<StateListener>();
let inMemoryLock = false;
let started = false;
let backoffTimer: ReturnType<typeof setTimeout> | null = null;
let consecutiveFailures = 0;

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
 * 1° PASO ESTRICTO: Push FIFO de ventas pendientes en salesOutbox hacia Neon.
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

  for (const sale of pendingSales) {
    await posDb.salesOutbox.update(sale.clientSaleId, {
      syncStatus: "syncing",
      lastError: null,
    });

    try {
      const response = await fetch("/api/sync/sales", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          clientSaleId: sale.clientSaleId,
          soldAt: sale.soldAt,
          paymentMethod: sale.paymentMethod,
          cashReceived: sale.cashReceived,
          changeGiven: sale.changeGiven,
          netAmount: sale.netAmount,
          taxAmount: sale.taxAmount,
          totalAmount: sale.totalAmount,
          taxRate: sale.taxRate,
          items: sale.items,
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

      if (response.status === 400 || response.status === 422) {
        const body = (await response.json().catch(() => null)) as {
          error?: string;
        } | null;
        await posDb.salesOutbox.update(sale.clientSaleId, {
          syncStatus: "conflict",
          retryCount: sale.retryCount + 1,
          lastError:
            body?.error || `Error de validación del servidor (HTTP ${response.status}).`,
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
 * 2° PASO ESTRICTO: Pull incremental del catálogo por cursor updated_at.
 * Jamás pisa descuentos locales de ventas todavía pendientes.
 */
async function pullCatalogDeltaInternal(): Promise<void> {
  // Seguridad: si aún hay ventas pendientes sin subir, no pisar el stock local
  const remainingPending = await posDb.salesOutbox
    .where("syncStatus")
    .anyOf(["pending", "syncing"])
    .count();

  if (remainingPending > 0) {
    return;
  }

  const lastMeta = await posDb.syncMeta.get(SYNC_META_KEYS.LAST_CATALOG_SYNC_AT);
  const localProductsSample = await posDb.products.limit(1).toArray();
  const needsSchemaBackfill =
    localProductsSample.length > 0 &&
    (localProductsSample[0].pricingMode === undefined ||
      localProductsSample[0].familyGroup === undefined);
  const since =
    localProductsSample.length > 0 && !needsSchemaBackfill && lastMeta?.value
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

  await posDb.transaction("rw", posDb.products, posDb.syncMeta, async () => {
    if (payload.products.length > 0) {
      await posDb.products.bulkPut(payload.products);
    }

    await posDb.syncMeta.bulkPut([
      {
        key: SYNC_META_KEYS.LAST_CATALOG_SYNC_AT,
        value: payload.serverTimestamp,
      },
      {
        key: SYNC_META_KEYS.ACTIVE_STORE,
        value: JSON.stringify(payload.store),
      },
    ]);
  });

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

/**
 * Ejecuta un ciclo completo de sincronización (1° Health -> 2° Push FIFO -> 3° Pull Delta).
 */
export async function runSyncCycle(): Promise<boolean> {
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
  return runSyncCycle();
}

/**
 * Reintenta con 1 clic una venta marcada en conflicto (rojo) luego de ajustar stock en /inventario.
 */
export async function retryConflictSale(clientSaleId: string): Promise<boolean> {
  const existing: LocalSaleOutbox | undefined =
    await posDb.salesOutbox.get(clientSaleId);
  if (!existing) return false;

  await posDb.salesOutbox.update(clientSaleId, {
    syncStatus: "pending",
    lastError: null,
  });

  return runSyncCycle();
}

/**
 * Reintenta con 1 clic todas las ventas en conflicto.
 */
export async function retryAllConflictSales(): Promise<boolean> {
  const conflicts = await posDb.salesOutbox
    .where("syncStatus")
    .equals("conflict")
    .toArray();

  if (conflicts.length === 0) return true;

  await posDb.salesOutbox.bulkPut(
    conflicts.map((sale) => ({
      ...sale,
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

  // Hidratar estado inicial desde IndexedDB
  void (async () => {
    const [count, lastMeta] = await Promise.all([
      posDb.products.count(),
      posDb.syncMeta.get(SYNC_META_KEYS.LAST_CATALOG_SYNC_AT),
    ]);
    emitState({
      hasInitialCatalog: count > 0,
      lastCatalogSyncAt: lastMeta?.value ?? null,
    });
    await runSyncCycle();
  })();

  const handleOnline = () => {
    consecutiveFailures = 0;
    void runSyncCycle();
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

  // Latido cada 45s para confirmar salida real a internet o drenar cola pendiente
  const heartbeatId = setInterval(() => {
    if (document.visibilityState === "visible") {
      void (async () => {
        const pending = await posDb.salesOutbox
          .where("syncStatus")
          .equals("pending")
          .count();
        if (pending > 0 || !engineState.isOnline) {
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
