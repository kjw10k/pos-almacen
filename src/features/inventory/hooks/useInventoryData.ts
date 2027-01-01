"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  bulkUpdateQuickPricesAction,
  clearStoreInventoryAction,
  deleteProductsAction,
  getProductMovementsAction,
  registerStockEntryAction,
  type ProductMovementView,
} from "@/actions/inventory";
import { detectFamilyPriceMismatches } from "@/lib/family-pricing";
import {
  posDb,
  registerStockEntryOffline,
  updateProductOffline,
  type LocalProduct,
  type LocalQueuedInvoice,
} from "@/lib/offline/db";
import {
  INITIAL_SYNC_ENGINE_STATE,
  pullCatalogDelta,
  subscribeSyncEngine,
  type SyncEngineState,
} from "@/lib/offline/sync-engine";
import {
  DEFAULT_ALMACEN_DEPARTMENTS,
  type FilterMode,
  type InventoryToast,
  type QuickPriceChange,
} from "../types";
import { normalizeText, parseIntField } from "../utils/inventory-utils";

interface UseInventoryDataOptions {
  defaultDepartments?: readonly string[];
}

export function useInventoryData(options?: UseInventoryDataOptions) {
  const baseDepartments =
    options?.defaultDepartments ?? DEFAULT_ALMACEN_DEPARTMENTS;
  const [syncState, setSyncState] = useState<SyncEngineState>(
    INITIAL_SYNC_ENGINE_STATE
  );
  const [hasMounted, setHasMounted] = useState(false);
  const [search, setSearch] = useState("");
  const [filterMode, setFilterMode] = useState<FilterMode>("active");
  const [visibleLimit, setVisibleLimit] = useState(200);
  const [toast, setToast] = useState<InventoryToast | null>(null);

  // Lista Rápida de Precios (Pestaña '🥬 Precios Granel / Perecibles')
  const [quickPriceEdits, setQuickPriceEdits] = useState<
    Record<number, string>
  >({});
  const [quickBulkEdits, setQuickBulkEdits] = useState<Record<number, boolean>>(
    {}
  );
  const [savingQuickPrices, setSavingQuickPrices] = useState(false);
  const [togglingBulkId, setTogglingBulkId] = useState<number | null>(null);

  // Selección múltiple y Edición Masiva de Precios en Lote
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [bulkPriceModalOpen, setBulkPriceModalOpen] = useState(false);

  // Modal Entrada / Ajuste de Stock
  const [stockModalProduct, setStockModalProduct] =
    useState<LocalProduct | null>(null);
  const [stockMode, setStockMode] = useState<"entry" | "decrease">("entry");
  const [stockQty, setStockQty] = useState("1");
  const [stockNewCostNet, setStockNewCostNet] = useState("");
  const [stockNote, setStockNote] = useState("");
  const [stockError, setStockError] = useState<string | null>(null);
  const [stockSaving, setStockSaving] = useState(false);

  // Modal Escáner de Facturas IA (Fase 2 + Cola Offline)
  const [invoiceModalOpen, setInvoiceModalOpen] = useState(false);
  const [activeQueuedInvoice, setActiveQueuedInvoice] =
    useState<LocalQueuedInvoice | null>(null);

  // Modales Importar Excel/CSV (eleventa), Ordenar Nombres con IA y Familias
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [standardizeModalOpen, setStandardizeModalOpen] = useState(false);
  const [familyMismatchModalOpen, setFamilyMismatchModalOpen] = useState(false);

  // Modal Kardex (Historial de Movimientos)
  const [kardexProduct, setKardexProduct] = useState<LocalProduct | null>(null);
  const [kardexMovements, setKardexMovements] = useState<ProductMovementView[]>(
    []
  );
  const [kardexLoading, setKardexLoading] = useState(false);
  const [kardexError, setKardexError] = useState<string | null>(null);

  // Modal Doble-Check: Eliminar producto individual o en lote
  const [deleteTargets, setDeleteTargets] = useState<LocalProduct[] | null>(
    null
  );
  const [deleteCheckboxChecked, setDeleteCheckboxChecked] = useState(false);
  const [deletingProducts, setDeletingProducts] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Modal Doble-Check reforzado: Vaciar Inventario Completo
  const [clearModalOpen, setClearModalOpen] = useState(false);
  const [clearCheckboxChecked, setClearCheckboxChecked] = useState(false);
  const [clearWordInput, setClearWordInput] = useState("");
  const [clearingInventory, setClearingInventory] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);

  useEffect(() => {
    setHasMounted(true);
    return subscribeSyncEngine(setSyncState);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(t);
  }, [toast]);

  // Lectura siempre disponible (online u offline) desde espejo Dexie.js
  const products = useLiveQuery(async () => {
    const all = await posDb.products.toArray();
    return all.sort((a, b) => a.name.localeCompare(b.name, "es-CL"));
  }, []);

  // Calcular cuántas unidades están en ventas locales pendientes o en conflicto
  const outboxSnapshot = useLiveQuery(async () => {
    const [rows, invRows, queuedInvoiceRows] = await Promise.all([
      posDb.salesOutbox
        .where("syncStatus")
        .anyOf(["pending", "syncing", "conflict"])
        .toArray(),
      posDb.inventoryOutbox
        .where("syncStatus")
        .anyOf(["pending", "syncing", "conflict"])
        .toArray(),
      posDb.queuedInvoices.orderBy("createdAt").reverse().toArray(),
    ]);

    const reservedByProduct = new Map<number, number>();
    let conflictCount = 0;

    for (const sale of rows) {
      if (sale.syncStatus === "conflict") {
        conflictCount += 1;
      }
      for (const item of sale.items) {
        if (item.productId === null) continue;
        reservedByProduct.set(
          item.productId,
          (reservedByProduct.get(item.productId) ?? 0) + item.quantity
        );
      }
    }

    const pendingInventoryProductIds = new Set<number>();
    let pendingInventoryCount = 0;
    for (const m of invRows) {
      pendingInventoryProductIds.add(m.productId);
      if (m.syncStatus === "pending" || m.syncStatus === "syncing") {
        pendingInventoryCount += 1;
      }
    }

    return {
      reservedByProduct,
      conflictCount,
      pendingInventoryCount,
      pendingInventoryProductIds,
      queuedInvoices: queuedInvoiceRows,
    };
  }, []);

  const queuedInvoices = outboxSnapshot?.queuedInvoices ?? [];
  const pendingInventoryCount = outboxSnapshot?.pendingInventoryCount ?? 0;

  const filteredProducts = useMemo(() => {
    const all = products ?? [];
    const q = normalizeText(search);

    return all.filter((p) => {
      if (filterMode === "active" && !p.isActive) return false;
      if (filterMode === "perishables" && (!p.isActive || !p.unlimitedStock)) {
        return false;
      }
      if (
        filterMode === "low_stock" &&
        (!p.isActive || Boolean(p.unlimitedStock) || p.stock > p.minStock)
      ) {
        return false;
      }
      if (!q) return true;
      return (
        normalizeText(p.name).includes(q) ||
        (p.barcode !== null && p.barcode.toLowerCase().includes(q)) ||
        (p.department != null && normalizeText(p.department).includes(q)) ||
        (p.familyGroup != null && normalizeText(p.familyGroup).includes(q))
      );
    });
  }, [products, search, filterMode]);

  useEffect(() => {
    setVisibleLimit(200);
  }, [search, filterMode]);

  const visibleProducts = useMemo(
    () => filteredProducts.slice(0, visibleLimit),
    [filteredProducts, visibleLimit]
  );

  const perishableProducts = useMemo(() => {
    const all = products ?? [];
    const q = normalizeText(search);
    return all.filter((p) => {
      if (!p.isActive || !p.unlimitedStock) return false;
      if (!q) return true;
      return (
        normalizeText(p.name).includes(q) ||
        (p.barcode !== null && p.barcode.toLowerCase().includes(q)) ||
        (p.department != null && normalizeText(p.department).includes(q)) ||
        (p.familyGroup != null && normalizeText(p.familyGroup).includes(q))
      );
    });
  }, [products, search]);

  const dirtyQuickPriceChanges = useMemo(() => {
    const changes: QuickPriceChange[] = [];
    for (const prod of products ?? []) {
      if (!prod.isActive || !prod.unlimitedStock) continue;
      const rawPrice = quickPriceEdits[prod.id];
      const nextPrice =
        rawPrice !== undefined ? parseIntField(rawPrice) : prod.salePriceGross;
      const nextIsBulk =
        quickBulkEdits[prod.id] !== undefined
          ? quickBulkEdits[prod.id]
          : Boolean(prod.isBulk);
      if (
        (rawPrice !== undefined && nextPrice !== prod.salePriceGross) ||
        (quickBulkEdits[prod.id] !== undefined &&
          nextIsBulk !== Boolean(prod.isBulk))
      ) {
        changes.push({ product: prod, nextPrice, nextIsBulk });
      }
    }
    return changes;
  }, [products, quickPriceEdits, quickBulkEdits]);

  const hasInvalidQuickPrice = useMemo(
    () => dirtyQuickPriceChanges.some((c) => c.nextPrice < 1),
    [dirtyQuickPriceChanges]
  );

  // Departamentos y familias existentes para autocompletado + detector de precios desfasados por familia
  const existingDepartments = useMemo(() => {
    const set = new Set<string>(baseDepartments);
    for (const p of products ?? []) {
      if (p.department && p.department.trim()) {
        set.add(p.department.trim());
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, "es-CL"));
  }, [products, baseDepartments]);

  const existingFamilies = useMemo(() => {
    const set = new Set<string>();
    for (const p of products ?? []) {
      if (p.familyGroup && p.familyGroup.trim()) {
        set.add(p.familyGroup.trim());
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, "es-CL"));
  }, [products]);

  const familyMismatches = useMemo(() => {
    const active = (products ?? []).filter((p) => p.isActive);
    return detectFamilyPriceMismatches(active);
  }, [products]);

  const kpis = useMemo(() => {
    const active = (products ?? []).filter((p) => p.isActive);
    const unlimitedCount = active.filter((p) => Boolean(p.unlimitedStock)).length;
    const lowStockCount = active.filter(
      (p) => !p.unlimitedStock && p.stock <= p.minStock
    ).length;
    const totalInventoryCostNet = active.reduce(
      (sum, p) => (p.unlimitedStock ? sum : sum + p.costNet * p.stock),
      0
    );
    return {
      activeCount: active.length,
      unlimitedCount,
      lowStockCount,
      totalInventoryCostNet,
    };
  }, [products]);

  const selectedProducts = useMemo(() => {
    const all = products ?? [];
    return all.filter((p) => selectedIds.has(p.id));
  }, [products, selectedIds]);

  const allFilteredSelected =
    filteredProducts.length > 0 &&
    filteredProducts.every((p) => selectedIds.has(p.id));

  const toggleSelectProduct = useCallback((id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleSelectAllFiltered = useCallback(() => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allFilteredSelected) {
        for (const p of filteredProducts) {
          next.delete(p.id);
        }
      } else {
        for (const p of filteredProducts) {
          next.add(p.id);
        }
      }
      return next;
    });
  }, [allFilteredSelected, filteredProducts]);

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  const isOnline = syncState.isOnline;
  const isEffectivelyOffline =
    !isOnline ||
    (hasMounted &&
      typeof navigator !== "undefined" &&
      typeof navigator.onLine === "boolean" &&
      !navigator.onLine);

  const openStockModal = useCallback((product: LocalProduct) => {
    setStockModalProduct(product);
    setStockMode("entry");
    setStockQty("1");
    setStockNewCostNet(String(product.costNet));
    setStockNote("");
    setStockError(null);
  }, []);

  const closeStockModal = useCallback(() => {
    setStockModalProduct(null);
  }, []);

  const openDeleteModal = useCallback((targets: LocalProduct[]) => {
    if (targets.length === 0) return;
    setDeleteTargets(targets);
    setDeleteCheckboxChecked(false);
    setDeleteError(null);
  }, []);

  const closeDeleteModal = useCallback(() => {
    setDeleteTargets(null);
  }, []);

  const openClearInventoryModal = useCallback(() => {
    setClearModalOpen(true);
    setClearCheckboxChecked(false);
    setClearWordInput("");
    setClearError(null);
  }, []);

  const closeClearInventoryModal = useCallback(() => {
    setClearModalOpen(false);
  }, []);

  const applyLocalCleanupAfterDelete = useCallback(
    async (params: {
      deletedIds: number[];
      deactivatedIds: number[];
      tempLocalIds: number[];
    }) => {
      const allDeleted = [...params.deletedIds, ...params.tempLocalIds];
      await posDb.transaction(
        "rw",
        posDb.products,
        posDb.inventoryOutbox,
        async () => {
          if (allDeleted.length > 0) {
            await posDb.products.bulkDelete(allDeleted);
          }
          if (params.tempLocalIds.length > 0) {
            const tempSet = new Set(params.tempLocalIds);
            const pendingMut = await posDb.inventoryOutbox.toArray();
            const toRemove = pendingMut
              .filter((m) => tempSet.has(m.productId))
              .map((m) => m.clientMutationId);
            if (toRemove.length > 0) {
              await posDb.inventoryOutbox.bulkDelete(toRemove);
            }
          }
          if (params.deactivatedIds.length > 0) {
            const existing = await posDb.products.bulkGet(
              params.deactivatedIds
            );
            const updated: LocalProduct[] = [];
            const nowIso = new Date().toISOString();
            for (const row of existing) {
              if (row) {
                updated.push({
                  ...row,
                  isActive: false,
                  barcode: null,
                  updatedAt: nowIso,
                });
              }
            }
            if (updated.length > 0) {
              await posDb.products.bulkPut(updated);
            }
          }
        }
      );
    },
    []
  );

  const handleConfirmDelete = useCallback(async () => {
    if (!deleteTargets || deleteTargets.length === 0 || !deleteCheckboxChecked) {
      return;
    }

    const tempLocalIds = deleteTargets
      .filter((p) => p.id < 0)
      .map((p) => p.id);
    const serverIds = deleteTargets
      .filter((p) => p.id > 0)
      .map((p) => p.id);

    if (serverIds.length > 0 && isEffectivelyOffline) {
      setDeleteError(
        "Se requiere conexión a internet para eliminar productos sincronizados en Neon."
      );
      return;
    }

    setDeletingProducts(true);
    setDeleteError(null);

    try {
      let deletedIds: number[] = [];
      let deactivatedIds: number[] = [];

      if (serverIds.length > 0) {
        const res = await deleteProductsAction({ productIds: serverIds });
        if (!res.ok || !res.data) {
          setDeleteError(res.error ?? "No fue posible eliminar los productos.");
          return;
        }
        deletedIds = res.data.deletedIds;
        deactivatedIds = res.data.deactivatedIds;
      }

      await applyLocalCleanupAfterDelete({
        deletedIds,
        deactivatedIds,
        tempLocalIds,
      });

      if (serverIds.length > 0) {
        await pullCatalogDelta();
      }

      const removedSet = new Set(deleteTargets.map((p) => p.id));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of removedSet) next.delete(id);
        return next;
      });

      const hardCount = deletedIds.length + tempLocalIds.length;
      const softCount = deactivatedIds.length;
      const targetSummary =
        deleteTargets.length === 1
          ? `"${deleteTargets[0].name}"`
          : `${deleteTargets.length} productos`;

      const detailParts: string[] = [];
      if (hardCount > 0) {
        detailParts.push(
          `${hardCount} ${hardCount === 1 ? "borrado" : "borrados"}`
        );
      }
      if (softCount > 0) {
        detailParts.push(
          `${softCount} ${softCount === 1 ? "ocultado" : "ocultados"} (is_active=false para conservar historial de ventas)`
        );
      }

      setDeleteTargets(null);
      setToast({
        type: "success",
        text: `Eliminación completada (${targetSummary}): ${detailParts.join(" • ")}.`,
      });
    } finally {
      setDeletingProducts(false);
    }
  }, [
    deleteTargets,
    deleteCheckboxChecked,
    isEffectivelyOffline,
    applyLocalCleanupAfterDelete,
  ]);

  const handleConfirmClearInventory = useCallback(async () => {
    if (!clearCheckboxChecked || clearWordInput.trim() !== "VACIAR") {
      return;
    }
    if (isEffectivelyOffline) {
      setClearError(
        "Se requiere conexión a internet para vaciar el inventario en Neon."
      );
      return;
    }

    setClearingInventory(true);
    setClearError(null);

    try {
      const res = await clearStoreInventoryAction({
        confirmationWord: "VACIAR",
      });
      if (!res.ok || !res.data) {
        setClearError(res.error ?? "No fue posible vaciar el inventario.");
        return;
      }

      const tempLocalIds = (products ?? [])
        .filter((p) => p.id < 0)
        .map((p) => p.id);

      await applyLocalCleanupAfterDelete({
        deletedIds: res.data.deletedIds,
        deactivatedIds: res.data.deactivatedIds,
        tempLocalIds,
      });

      await pullCatalogDelta();
      setSelectedIds(new Set());
      setClearModalOpen(false);

      const hardCount = res.data.deletedIds.length + tempLocalIds.length;
      const softCount = res.data.deactivatedIds.length;
      setToast({
        type: "success",
        text: `Inventario vaciado: ${hardCount} borrados definitivamente y ${softCount} marcados inactivos para proteger el historial contable de /ventas.`,
      });
    } finally {
      setClearingInventory(false);
    }
  }, [
    clearCheckboxChecked,
    clearWordInput,
    isEffectivelyOffline,
    products,
    applyLocalCleanupAfterDelete,
  ]);

  const openKardexModal = useCallback(
    async (product: LocalProduct) => {
      setKardexProduct(product);
      setKardexMovements([]);
      setKardexError(null);
      if (!isOnline) {
        setKardexError(
          "El historial detallado de Kardex requiere conexión activa con Neon Postgres."
        );
        return;
      }

      setKardexLoading(true);
      try {
        const res = await getProductMovementsAction(product.id);
        if (!res.ok || !res.data) {
          setKardexError(res.error ?? "No fue posible cargar el Kardex.");
        } else {
          setKardexMovements(res.data);
        }
      } finally {
        setKardexLoading(false);
      }
    },
    [isOnline]
  );

  const closeKardexModal = useCallback(() => {
    setKardexProduct(null);
  }, []);

  const handleToggleBulkMode = useCallback(
    async (product: LocalProduct) => {
      if (togglingBulkId !== null) return;
      const nextIsBulk = !Boolean(product.isBulk);
      const nextUnlimited = nextIsBulk ? true : Boolean(product.unlimitedStock);
      setTogglingBulkId(product.id);
      try {
        if (!isEffectivelyOffline && product.id > 0) {
          const response = await fetch(`/api/products/${product.id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            cache: "no-store",
            body: JSON.stringify({
              isBulk: nextIsBulk,
            }),
          });
          const data = (await response.json().catch(() => null)) as
            | { ok?: boolean; product?: LocalProduct; error?: string }
            | null;

          if (!response.ok || !data?.ok || !data.product) {
            setToast({
              type: "error",
              text: data?.error ?? "No se pudo cambiar el modo de venta.",
            });
            return;
          }

          await posDb.products.put(data.product);
          setQuickBulkEdits((prev) => {
            if (!(product.id in prev)) return prev;
            const next = { ...prev };
            delete next[product.id];
            return next;
          });
          void pullCatalogDelta();
        } else {
          await updateProductOffline({
            id: product.id,
            payload: {
              barcode: product.barcode,
              name: product.name,
              department: product.department ?? null,
              familyGroup: product.familyGroup ?? null,
              costNet: product.costNet,
              salePriceGross: product.salePriceGross,
              pricingMode: product.pricingMode ?? "margin",
              targetMarginPercent: product.targetMarginPercent ?? 30,
              minStock: nextUnlimited ? 0 : product.minStock,
              unlimitedStock: nextUnlimited,
              isBulk: nextIsBulk,
              isActive: product.isActive,
            },
          });
        }

        setToast({
          type: "success",
          text: `"${product.name}" cambiado a ${nextIsBulk ? "⚖️ Por Kilo (kg)" : "1u Por Unidad Entera"}.`,
        });
      } catch {
        setToast({
          type: "error",
          text: "Error de conexión al cambiar el modo de venta.",
        });
      } finally {
        setTogglingBulkId(null);
      }
    },
    [togglingBulkId, isEffectivelyOffline]
  );

  const discardQuickPriceEdits = useCallback(() => {
    setQuickPriceEdits({});
    setQuickBulkEdits({});
  }, []);

  const handleSaveQuickPrices = useCallback(async () => {
    if (dirtyQuickPriceChanges.length === 0) return;
    if (hasInvalidQuickPrice) {
      setToast({
        type: "error",
        text: "Todos los precios de venta deben ser mayores o iguales a $1 CLP.",
      });
      return;
    }

    setSavingQuickPrices(true);
    try {
      const serverChanges = dirtyQuickPriceChanges.filter(
        (c) => c.product.id > 0
      );
      const localOnlyChanges = dirtyQuickPriceChanges.filter(
        (c) => c.product.id < 0
      );

      if (!isEffectivelyOffline && serverChanges.length > 0) {
        try {
          const res = await bulkUpdateQuickPricesAction({
            updates: serverChanges.map((c) => ({
              id: c.product.id,
              salePriceGross: c.nextPrice,
              isBulk: c.nextIsBulk,
            })),
          });
          if (!res.ok) {
            setToast({
              type: "error",
              text: res.error ?? "No se pudieron guardar los precios.",
            });
            return;
          }
          const nowIso = new Date().toISOString();
          await posDb.products.bulkPut(
            serverChanges.map((c) => ({
              ...c.product,
              salePriceGross: c.nextPrice,
              isBulk: c.nextIsBulk,
              updatedAt: nowIso,
            }))
          );
          void pullCatalogDelta();
        } catch {
          // Caída de red: aplicar cada edición en Dexie.js offline
          for (const c of serverChanges) {
            await updateProductOffline({
              id: c.product.id,
              payload: {
                barcode: c.product.barcode,
                name: c.product.name,
                department: c.product.department ?? null,
                familyGroup: c.product.familyGroup ?? null,
                costNet: c.product.costNet,
                salePriceGross: c.nextPrice,
                pricingMode: c.product.pricingMode ?? "margin",
                targetMarginPercent: c.product.targetMarginPercent ?? 30,
                minStock: 0,
                unlimitedStock: true,
                isBulk: c.nextIsBulk,
                isActive: c.product.isActive,
              },
            });
          }
        }
      } else {
        for (const c of serverChanges) {
          await updateProductOffline({
            id: c.product.id,
            payload: {
              barcode: c.product.barcode,
              name: c.product.name,
              department: c.product.department ?? null,
              familyGroup: c.product.familyGroup ?? null,
              costNet: c.product.costNet,
              salePriceGross: c.nextPrice,
              pricingMode: c.product.pricingMode ?? "margin",
              targetMarginPercent: c.product.targetMarginPercent ?? 30,
              minStock: 0,
              unlimitedStock: true,
              isBulk: c.nextIsBulk,
              isActive: c.product.isActive,
            },
          });
        }
      }

      for (const c of localOnlyChanges) {
        await updateProductOffline({
          id: c.product.id,
          payload: {
            barcode: c.product.barcode,
            name: c.product.name,
            department: c.product.department ?? null,
            familyGroup: c.product.familyGroup ?? null,
            costNet: c.product.costNet,
            salePriceGross: c.nextPrice,
            pricingMode: c.product.pricingMode ?? "margin",
            targetMarginPercent: c.product.targetMarginPercent ?? 30,
            minStock: 0,
            unlimitedStock: true,
            isBulk: c.nextIsBulk,
            isActive: c.product.isActive,
          },
        });
      }

      if (!isEffectivelyOffline) {
        await pullCatalogDelta();
      }

      const count = dirtyQuickPriceChanges.length;
      setQuickPriceEdits({});
      setQuickBulkEdits({});
      setToast({
        type: "success",
        text: isEffectivelyOffline
          ? `${count} ${count === 1 ? "precio actualizado" : "precios actualizados"} offline. Ya vigentes en Caja y en cola para Neon.`
          : `${count} ${count === 1 ? "precio actualizado" : "precios actualizados"} en Neon y sincronizados al instante en Caja.`,
      });
    } finally {
      setSavingQuickPrices(false);
    }
  }, [dirtyQuickPriceChanges, hasInvalidQuickPrice, isEffectivelyOffline]);

  const handleStockSubmit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      if (!stockModalProduct) return;

      const qty = parseIntField(stockQty);
      if (qty <= 0) {
        setStockError("Ingresa una cantidad entera mayor a 0.");
        return;
      }

      const quantityDelta = stockMode === "entry" ? qty : -qty;
      if (stockModalProduct.stock + quantityDelta < 0) {
        setStockError(
          `El stock no puede quedar negativo (disponible: ${stockModalProduct.stock}).`
        );
        return;
      }

      setStockSaving(true);
      setStockError(null);

      const movementType = stockMode === "entry" ? "manual_entry" : "adjustment";
      const unitCostNet =
        stockMode === "entry" && stockNewCostNet.trim() !== ""
          ? parseIntField(stockNewCostNet)
          : null;
      const note = stockNote.trim() || null;
      const shouldUseOffline =
        isEffectivelyOffline || stockModalProduct.id < 0;

      try {
        if (!shouldUseOffline) {
          try {
            const res = await registerStockEntryAction({
              productId: stockModalProduct.id,
              movementType,
              quantityDelta,
              unitCostNet,
              note,
            });

            if (!res.ok) {
              setStockError(res.error ?? "No se pudo registrar el movimiento.");
              return;
            }

            await pullCatalogDelta();
            const updatedName = stockModalProduct.name;
            const newStock =
              res.data?.stock ?? stockModalProduct.stock + quantityDelta;
            const hasConflicts = (outboxSnapshot?.conflictCount ?? 0) > 0;

            setStockModalProduct(null);
            setToast({
              type: "success",
              text: `Stock de "${updatedName}" actualizado a ${newStock} un. en Neon y Caja.`,
              showRetryConflicts: stockMode === "entry" && hasConflicts,
            });
            return;
          } catch {
            // Si falló la red al enviar, encolar en Dexie.js
          }
        }

        const { product: updatedLocal } = await registerStockEntryOffline({
          productId: stockModalProduct.id,
          payload: {
            movementType,
            quantityDelta,
            unitCostNet,
            note,
          },
        });

        setStockModalProduct(null);
        setToast({
          type: "success",
          text: `Stock de "${updatedLocal.name}" actualizado offline a ${updatedLocal.stock} un. Ya disponible en Caja; se sincronizará con Neon al volver internet.`,
        });
      } catch (err) {
        setStockError(
          err instanceof Error
            ? err.message
            : "No fue posible registrar el movimiento."
        );
      } finally {
        setStockSaving(false);
      }
    },
    [
      stockModalProduct,
      stockQty,
      stockMode,
      stockNewCostNet,
      stockNote,
      isEffectivelyOffline,
      outboxSnapshot?.conflictCount,
    ]
  );

  // Vista previa stock en modal entrada/ajuste
  const previewQty = parseIntField(stockQty);
  const previewStockAfter = stockModalProduct
    ? stockModalProduct.stock +
      (stockMode === "entry" ? previewQty : -previewQty)
    : 0;

  return {
    syncState,
    isOnline,
    isEffectivelyOffline,
    search,
    setSearch,
    filterMode,
    setFilterMode,
    visibleLimit,
    setVisibleLimit,
    toast,
    setToast,
    products,
    outboxSnapshot,
    queuedInvoices,
    pendingInventoryCount,
    filteredProducts,
    visibleProducts,
    perishableProducts,
    existingDepartments,
    existingFamilies,
    familyMismatches,
    kpis,
    selectedIds,
    selectedProducts,
    allFilteredSelected,
    toggleSelectProduct,
    toggleSelectAllFiltered,
    clearSelection,
    quickPriceEdits,
    setQuickPriceEdits,
    quickBulkEdits,
    setQuickBulkEdits,
    dirtyQuickPriceChanges,
    hasInvalidQuickPrice,
    savingQuickPrices,
    togglingBulkId,
    discardQuickPriceEdits,
    handleToggleBulkMode,
    handleSaveQuickPrices,
    stockModalProduct,
    stockMode,
    setStockMode,
    stockQty,
    setStockQty,
    stockNewCostNet,
    setStockNewCostNet,
    stockNote,
    setStockNote,
    stockError,
    stockSaving,
    previewQty,
    previewStockAfter,
    openStockModal,
    closeStockModal,
    handleStockSubmit,
    kardexProduct,
    kardexMovements,
    kardexLoading,
    kardexError,
    openKardexModal,
    closeKardexModal,
    deleteTargets,
    deleteCheckboxChecked,
    setDeleteCheckboxChecked,
    deletingProducts,
    deleteError,
    openDeleteModal,
    closeDeleteModal,
    handleConfirmDelete,
    clearModalOpen,
    clearCheckboxChecked,
    setClearCheckboxChecked,
    clearWordInput,
    setClearWordInput,
    clearingInventory,
    clearError,
    openClearInventoryModal,
    closeClearInventoryModal,
    handleConfirmClearInventory,
    invoiceModalOpen,
    setInvoiceModalOpen,
    activeQueuedInvoice,
    setActiveQueuedInvoice,
    importModalOpen,
    setImportModalOpen,
    standardizeModalOpen,
    setStandardizeModalOpen,
    bulkPriceModalOpen,
    setBulkPriceModalOpen,
    familyMismatchModalOpen,
    setFamilyMismatchModalOpen,
  };
}

export type InventoryDataState = ReturnType<typeof useInventoryData>;
