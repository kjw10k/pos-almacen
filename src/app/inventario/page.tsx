"use client";

import { useLiveQuery } from "dexie-react-hooks";
import {
  AlertTriangle,
  ArrowDownUp,
  Barcode,
  Clock,
  FileText,
  History,
  Layers,
  Loader2,
  Lock,
  Package,
  Pencil,
  Percent,
  Plus,
  RefreshCw,
  Save,
  Scale,
  Search,
  Sparkles,
  Tag,
  Trash2,
  WifiOff,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  bulkUpdateQuickPricesAction,
  clearStoreInventoryAction,
  createProductAction,
  deleteProductsAction,
  getProductMovementsAction,
  registerStockEntryAction,
  toggleProductBulkModeAction,
  updateProductAction,
  type ProductMovementView,
} from "@/actions/inventory";
import { BarcodeCameraScanner } from "@/components/barcode-camera-scanner";
import { BulkPriceModal } from "@/components/bulk-price-modal";
import { FamilyMismatchModal } from "@/components/family-mismatch-modal";
import { ImportCatalogModal } from "@/components/import-catalog-modal";
import { InvoiceScannerModal } from "@/components/invoice-scanner-modal";
import { StandardizeNamesModal } from "@/components/standardize-names-modal";
import { lookupBarcodeProductName } from "@/lib/barcode-lookup";
import {
  breakdownGrossCLP,
  calculateSuggestedGrossFromMarginCLP,
  calculateSurchargeOverGrossCost,
  formatCLP,
  formatDateTimeCL,
  formatSurchargeLabel,
  type PricingMode,
} from "@/lib/currency";
import { detectFamilyPriceMismatches } from "@/lib/family-pricing";
import {
  createProductOffline,
  posDb,
  registerStockEntryOffline,
  removeQueuedInvoice,
  updateProductOffline,
  type LocalProduct,
  type LocalQueuedInvoice,
} from "@/lib/offline/db";
import {
  getSyncEngineState,
  pullCatalogDelta,
  retryAllConflictSales,
  subscribeSyncEngine,
  type SyncEngineState,
} from "@/lib/offline/sync-engine";

type FilterMode = "active" | "perishables" | "low_stock" | "all";

const MOVEMENT_TYPE_LABELS: Record<
  string,
  { label: string; badgeClass: string }
> = {
  initial: { label: "Stock Inicial", badgeClass: "bg-slate-100 text-slate-700" },
  sale: { label: "Venta POS", badgeClass: "bg-sky-100 text-sky-800" },
  manual_entry: {
    label: "Entrada Mercadería",
    badgeClass: "bg-emerald-100 text-emerald-800",
  },
  adjustment: { label: "Ajuste / Merma", badgeClass: "bg-amber-100 text-amber-800" },
  invoice_entry: {
    label: "Factura IA",
    badgeClass: "bg-purple-100 text-purple-800",
  },
  void_reversal: { label: "Reversa Anulación", badgeClass: "bg-rose-100 text-rose-800" },
};

function normalizeText(str: string): string {
  return str
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function parseIntField(val: string): number {
  const digits = val.replace(/[^\d]/g, "");
  return digits ? Number.parseInt(digits, 10) : 0;
}

export default function InventarioPage() {
  const [syncState, setSyncState] = useState<SyncEngineState>(getSyncEngineState);
  const [search, setSearch] = useState("");
  const [filterMode, setFilterMode] = useState<FilterMode>("active");
  const [visibleLimit, setVisibleLimit] = useState(200);
  const [toast, setToast] = useState<{
    type: "success" | "error";
    text: string;
    showRetryConflicts?: boolean;
  } | null>(null);

  // Modal Crear / Editar producto
  const [productModalOpen, setProductModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<LocalProduct | null>(
    null
  );
  const [formBarcode, setFormBarcode] = useState("");
  const [formName, setFormName] = useState("");
  const [formDepartment, setFormDepartment] = useState("");
  const [formFamilyGroup, setFormFamilyGroup] = useState("");
  const [formCostNet, setFormCostNet] = useState("");
  const [formSalePriceGross, setFormSalePriceGross] = useState("");
  const [formPricingMode, setFormPricingMode] = useState<PricingMode>("margin");
  const [formTargetMarginPercent, setFormTargetMarginPercent] = useState("30");
  const [formStock, setFormStock] = useState("0");
  const [formMinStock, setFormMinStock] = useState("5");
  const [formUnlimitedStock, setFormUnlimitedStock] = useState(false);
  const [formIsBulk, setFormIsBulk] = useState(false);
  const [formIsActive, setFormIsActive] = useState(true);
  const [formError, setFormError] = useState<string | null>(null);
  const [formSaving, setFormSaving] = useState(false);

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
  const [barcodeScannerOpen, setBarcodeScannerOpen] = useState(false);
  const [offLoading, setOffLoading] = useState(false);
  const [offSuggestedName, setOffSuggestedName] = useState<string | null>(null);
  const offTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const formBarcodeRef = useRef("");

  useEffect(() => {
    formBarcodeRef.current = formBarcode;
  }, [formBarcode]);

  const triggerManualOffLookup = useCallback(
    (rawBarcode: string, immediate = false) => {
      const clean = rawBarcode.trim();
      if (offTimerRef.current) {
        clearTimeout(offTimerRef.current);
        offTimerRef.current = null;
      }

      if (clean.length < 8) {
        setOffLoading(false);
        setOffSuggestedName(null);
        return;
      }

      const run = async () => {
        setOffLoading(true);
        setOffSuggestedName(null);
        const res = await lookupBarcodeProductName(clean);
        if (formBarcodeRef.current.trim() !== clean) {
          setOffLoading(false);
          return;
        }
        setOffLoading(false);
        setOffSuggestedName(res.found ? (res.suggestedName ?? null) : null);
      };

      if (immediate) {
        void run();
      } else {
        offTimerRef.current = setTimeout(() => {
          offTimerRef.current = null;
          void run();
        }, 550);
      }
    },
    []
  );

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

  // Modales Importar Excel/CSV (eleventa) y Ordenar Nombres con IA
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
    const changes: Array<{
      product: LocalProduct;
      nextPrice: number;
      nextIsBulk: boolean;
    }> = [];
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
    const defaults = [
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
    ];
    const set = new Set<string>(defaults);
    for (const p of products ?? []) {
      if (p.department && p.department.trim()) {
        set.add(p.department.trim());
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, "es-CL"));
  }, [products]);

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

  function toggleSelectProduct(id: number) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelectAllFiltered() {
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
  }

  const isOnline = syncState.isOnline;
  const isEffectivelyOffline =
    !isOnline || (typeof navigator !== "undefined" && !navigator.onLine);

  function openCreateModal() {
    setEditingProduct(null);
    setFormBarcode("");
    setFormName("");
    setFormDepartment(filterMode === "perishables" ? "Frutas y Verduras" : "");
    setFormFamilyGroup("");
    setFormCostNet("");
    setFormSalePriceGross("");
    setFormPricingMode("margin");
    setFormTargetMarginPercent("30");
    setFormStock("0");
    setFormMinStock("5");
    setFormUnlimitedStock(filterMode === "perishables");
    setFormIsBulk(filterMode === "perishables");
    setFormIsActive(true);
    setFormError(null);
    setOffLoading(false);
    setOffSuggestedName(null);
    setProductModalOpen(true);
  }

  function openEditModal(product: LocalProduct) {
    setEditingProduct(product);
    setFormBarcode(product.barcode ?? "");
    setFormName(product.name);
    setFormDepartment(product.department ?? "");
    setFormFamilyGroup(product.familyGroup ?? "");
    setFormCostNet(String(product.costNet));
    setFormSalePriceGross(String(product.salePriceGross));
    setFormPricingMode(product.pricingMode ?? "margin");
    setFormTargetMarginPercent(String(product.targetMarginPercent ?? 30));
    setFormStock(String(product.stock));
    setFormMinStock(String(product.minStock));
    setFormUnlimitedStock(Boolean(product.unlimitedStock));
    setFormIsBulk(Boolean(product.isBulk));
    setFormIsActive(product.isActive);
    setFormError(null);
    setOffLoading(false);
    setOffSuggestedName(null);
    setProductModalOpen(true);
  }

  function openStockModal(product: LocalProduct) {
    setStockModalProduct(product);
    setStockMode("entry");
    setStockQty("1");
    setStockNewCostNet(String(product.costNet));
    setStockNote("");
    setStockError(null);
  }

  function openDeleteModal(targets: LocalProduct[]) {
    if (targets.length === 0) return;
    setDeleteTargets(targets);
    setDeleteCheckboxChecked(false);
    setDeleteError(null);
  }

  function openClearInventoryModal() {
    setClearModalOpen(true);
    setClearCheckboxChecked(false);
    setClearWordInput("");
    setClearError(null);
  }

  async function applyLocalCleanupAfterDelete(params: {
    deletedIds: number[];
    deactivatedIds: number[];
    tempLocalIds: number[];
  }) {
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
          const existing = await posDb.products.bulkGet(params.deactivatedIds);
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
  }

  async function handleConfirmDelete() {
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
  }

  async function handleConfirmClearInventory() {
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
  }

  async function openKardexModal(product: LocalProduct) {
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
  }

  async function handleProductSubmit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);

    const cleanName = formName.trim();
    const cleanBarcode = formBarcode.trim() || null;
    const cleanDepartment = formDepartment.trim() || null;
    const cleanFamilyGroup = formFamilyGroup.trim() || null;

    if (!cleanName) {
      setFormError("Nombre obligatorio");
      return;
    }

    if (cleanBarcode) {
      const conflictProd = (products ?? []).find(
        (p) =>
          p.barcode !== null &&
          p.barcode.trim() === cleanBarcode &&
          p.id !== (editingProduct?.id ?? null)
      );
      if (conflictProd) {
        setFormError(`Código ya usado por "${conflictProd.name}"`);
        return;
      }
    }

    const costNet = parseIntField(formCostNet);
    const salePriceGross = parseIntField(formSalePriceGross);
    const minStock = parseIntField(formMinStock);
    const rawMarginPercent = parseIntField(formTargetMarginPercent);

    if (costNet < 0) {
      setFormError("Costo inválido");
      return;
    }
    if (salePriceGross < 1) {
      setFormError("Precio mínimo: $1");
      return;
    }
    if (rawMarginPercent < 0 || rawMarginPercent > 500) {
      setFormError("Recargo entre 0% y 500%");
      return;
    }
    if (minStock < 0) {
      setFormError("Stock mínimo inválido");
      return;
    }
    if (!editingProduct && parseIntField(formStock) < 0) {
      setFormError("Stock inicial inválido");
      return;
    }

    setFormSaving(true);

    try {
      const targetMarginPercent = rawMarginPercent;
      const shouldUseOffline =
        isEffectivelyOffline ||
        (editingProduct !== null && editingProduct.id < 0);

      if (editingProduct) {
        if (!shouldUseOffline) {
          try {
            const res = await updateProductAction({
              id: editingProduct.id,
              barcode: cleanBarcode,
              name: cleanName,
              department: cleanDepartment,
              familyGroup: cleanFamilyGroup,
              costNet,
              salePriceGross,
              pricingMode: formPricingMode,
              targetMarginPercent,
              minStock: formUnlimitedStock ? 0 : minStock,
              unlimitedStock: formUnlimitedStock,
              isBulk: formIsBulk,
              isActive: formIsActive,
            });
            if (!res.ok) {
              setFormError(res.error ?? "Error al actualizar producto.");
              return;
            }
            await pullCatalogDelta();
            setProductModalOpen(false);
            setToast({
              type: "success",
              text: `Producto "${cleanName}" actualizado y sincronizado en Caja.`,
            });
            return;
          } catch {
            // Si cayó internet en el envío, encolar automáticamente en Dexie.js
          }
        }

        await updateProductOffline({
          id: editingProduct.id,
          payload: {
            barcode: cleanBarcode,
            name: cleanName,
            department: cleanDepartment,
            familyGroup: cleanFamilyGroup,
            costNet,
            salePriceGross,
            pricingMode: formPricingMode,
            targetMarginPercent,
            minStock: formUnlimitedStock ? 0 : minStock,
            unlimitedStock: formUnlimitedStock,
            isBulk: formIsBulk,
            isActive: formIsActive,
          },
        });
        setProductModalOpen(false);
        setToast({
          type: "success",
          text: `Producto "${cleanName}" actualizado offline en Caja e Inventario. Se sincronizará con Neon al volver internet.`,
        });
      } else {
        const stock = formUnlimitedStock ? 0 : parseIntField(formStock);
        if (!shouldUseOffline) {
          try {
            const res = await createProductAction({
              barcode: cleanBarcode,
              name: cleanName,
              department: cleanDepartment,
              familyGroup: cleanFamilyGroup,
              costNet,
              salePriceGross,
              pricingMode: formPricingMode,
              targetMarginPercent,
              stock,
              minStock: formUnlimitedStock ? 0 : minStock,
              unlimitedStock: formUnlimitedStock,
              isBulk: formIsBulk,
            });
            if (!res.ok) {
              setFormError(res.error ?? "Error al crear producto.");
              return;
            }
            await pullCatalogDelta();
            setProductModalOpen(false);
            setToast({
              type: "success",
              text: `Producto "${cleanName}" creado en Neon y disponible en Caja.`,
            });
            return;
          } catch {
            // Caída de red durante la solicitud: crear offline en Dexie.js
          }
        }

        await createProductOffline({
          barcode: cleanBarcode,
          name: cleanName,
          familyGroup: cleanFamilyGroup,
          costNet,
          salePriceGross,
          pricingMode: formPricingMode,
          targetMarginPercent,
          stock,
          minStock: formUnlimitedStock ? 0 : minStock,
          unlimitedStock: formUnlimitedStock,
          isBulk: formIsBulk,
        });
        setProductModalOpen(false);
        setToast({
          type: "success",
          text: `Producto "${cleanName}" creado offline. Ya puedes venderlo en Caja y se subirá a Neon apenas vuelva internet.`,
        });
      }
    } catch (err) {
      setFormError(
        err instanceof Error
          ? err.message
          : "No fue posible guardar el producto."
      );
    } finally {
      setFormSaving(false);
    }
  }

  async function handleToggleBulkMode(product: LocalProduct) {
    if (togglingBulkId !== null) return;
    const nextIsBulk = !Boolean(product.isBulk);
    const nextUnlimited = nextIsBulk ? true : Boolean(product.unlimitedStock);
    setTogglingBulkId(product.id);
    try {
      if (!isEffectivelyOffline && product.id > 0) {
        const res = await toggleProductBulkModeAction({
          id: product.id,
          isBulk: nextIsBulk,
        });
        if (!res.ok || !res.data) {
          setToast({
            type: "error",
            text: res.error ?? "No se pudo cambiar el modo de venta.",
          });
          return;
        }
        await posDb.products.put(res.data);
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
    } finally {
      setTogglingBulkId(null);
    }
  }

  async function handleSaveQuickPrices() {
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
        } catch {
          // Caída de red: aplicar cada edición en Dexie.js offline
          for (const c of serverChanges) {
            await updateProductOffline({
              id: c.product.id,
              payload: {
                barcode: c.product.barcode,
                name: c.product.name,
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
  }

  async function handleStockSubmit(e: FormEvent) {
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
    const shouldUseOffline = isEffectivelyOffline || stockModalProduct.id < 0;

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
  }

  // Vista previa tributaria en vivo dentro del modal de producto
  const previewCostNet = parseIntField(formCostNet);
  const previewSaleGross = parseIntField(formSalePriceGross);
  const previewTax = breakdownGrossCLP(previewSaleGross);
  const previewMargin = calculateSurchargeOverGrossCost(
    previewCostNet,
    previewSaleGross
  );
  const duplicateBarcodeOwner = useMemo(() => {
    const clean = formBarcode.trim();
    if (!clean) return null;
    return (
      (products ?? []).find(
        (p) =>
          p.barcode !== null &&
          p.barcode.trim() === clean &&
          p.id !== (editingProduct?.id ?? null)
      ) ?? null
    );
  }, [formBarcode, products, editingProduct]);

  // Vista previa stock en modal entrada/ajuste
  const previewQty = parseIntField(stockQty);
  const previewStockAfter = stockModalProduct
    ? stockModalProduct.stock +
      (stockMode === "entry" ? previewQty : -previewQty)
    : 0;

  return (
    <div className="mx-auto max-w-[1600px] space-y-5 p-4 sm:p-6">
      {/* Banner explícito de modo Offline activo (100% operativo en Dexie.js) */}
      {isEffectivelyOffline && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-amber-300 bg-amber-50 px-4 py-3 text-amber-950">
          <div className="flex items-start gap-3">
            <WifiOff className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
            <div className="text-sm">
              <span className="font-extrabold">
                Modo Offline activo (Sin internet):
              </span>{" "}
              Puedes crear productos nuevos, editar precios, ingresar stock y
              tomar/encolar fotos de facturas normalmente. Todo se refleja al
              instante en <strong>Caja</strong> y se sincronizará con Neon
              automáticamente (antes que las ventas) apenas vuelva la conexión.
            </div>
          </div>
          {pendingInventoryCount > 0 && (
            <span className="rounded-full bg-amber-200 px-3 py-1 text-xs font-extrabold text-amber-950">
              {pendingInventoryCount}{" "}
              {pendingInventoryCount === 1
                ? "cambio de inventario en cola"
                : "cambios de inventario en cola"}
            </span>
          )}
        </div>
      )}

      {/* Toast de confirmación / reintento de conflictos */}
      {toast && (
        <div
          className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm font-semibold ${
            toast.type === "success"
              ? "border-emerald-300 bg-emerald-50 text-emerald-900"
              : "border-red-300 bg-red-50 text-red-800"
          }`}
        >
          <span>{toast.text}</span>
          <div className="flex items-center gap-2">
            {toast.showRetryConflicts && (
              <button
                type="button"
                onClick={() => void retryAllConflictSales()}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-red-700"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Reintentar ventas en conflicto
              </button>
            )}
            <button
              type="button"
              onClick={() => setToast(null)}
              className="cursor-pointer rounded p-1 hover:bg-black/5"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* Cabecera + KPIs */}
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="flex items-center gap-2.5 text-3xl font-black tracking-tight text-slate-900">
            <Package className="h-8 w-8 text-emerald-600" />
            Inventario y Catálogo
          </h1>
          <p className="mt-1 text-base text-slate-600">
            Costos netos (sin IVA), precios de venta con IVA 19% y control de
            stock atómico con Kardex en Neon.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setActiveQueuedInvoice(null);
              setInvoiceModalOpen(true);
            }}
            title={
              isEffectivelyOffline
                ? "Sin internet: toma o sube fotos de facturas para encolarlas y procesarlas luego con Gemini"
                : "Escanear factura de proveedor con IA"
            }
            className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-slate-900 px-5 py-3 text-sm font-black text-white shadow-md transition-colors hover:bg-slate-800"
          >
            <span className="text-base leading-none" aria-hidden="true">
              📸
            </span>
            <span>
              {isEffectivelyOffline
                ? "Encolar Factura (Offline)"
                : "Escanear Factura"}
            </span>
            {queuedInvoices.length > 0 && (
              <span className="rounded-full bg-amber-400 px-2 py-0.5 text-xs font-black text-slate-950">
                {queuedInvoices.length}
              </span>
            )}
          </button>

          <button
            type="button"
            disabled={!isOnline}
            onClick={() => setImportModalOpen(true)}
            title={
              isOnline
                ? "Importar productos desde archivo Excel (.xlsx) o CSV (compatible con eleventa)"
                : "Requiere conexión a internet para importar catálogo"
            }
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border-2 border-slate-300 bg-white px-3.5 py-3 text-sm font-extrabold text-slate-800 hover:border-emerald-600 hover:bg-emerald-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <span aria-hidden="true">📥</span>
            <span>Importar Excel / CSV (eleventa)</span>
          </button>

          <button
            type="button"
            disabled={!isOnline || (products?.length ?? 0) === 0}
            onClick={() => setStandardizeModalOpen(true)}
            title={
              isOnline
                ? "Estandarizar nombres del catálogo con IA"
                : "Requiere conexión a internet para usar IA"
            }
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border-2 border-indigo-200 bg-indigo-50 px-3.5 py-3 text-sm font-extrabold text-indigo-900 hover:border-indigo-400 hover:bg-indigo-100 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <span aria-hidden="true">✨</span>
            <span>Ordenar Nombres con IA</span>
          </button>

          <button
            type="button"
            onClick={openCreateModal}
            title={
              isEffectivelyOffline
                ? "Crear producto nuevo offline (disponible de inmediato en Caja)"
                : "Crear un nuevo producto en Neon"
            }
            className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-emerald-600 px-4 py-3 text-sm font-extrabold text-white shadow-xs hover:bg-emerald-700"
          >
            <Plus className="h-4 w-4" />
            Nuevo Producto
          </button>

          <button
            type="button"
            disabled={!isOnline || syncState.isSyncing}
            onClick={() => void pullCatalogDelta()}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RefreshCw
              className={`h-4 w-4 ${syncState.isSyncing ? "animate-spin" : ""}`}
            />
            Actualizar
          </button>
        </div>
      </div>

      {/* Sección: Facturas en cola (esperando internet) */}
      {queuedInvoices.length > 0 && (
        <section className="rounded-2xl border-2 border-sky-300 bg-sky-50/80 p-4 shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <Clock className="h-5 w-5 text-sky-700" />
              <div>
                <h2 className="text-sm font-black text-sky-950">
                  Facturas en cola ({queuedInvoices.length}){" "}
                  {isEffectivelyOffline
                    ? "— Esperando internet"
                    : "— ¡Listas para procesar con Gemini!"}
                </h2>
                <p className="text-xs text-sky-900/80">
                  Guardadas comprimidas localmente en este equipo.{" "}
                  {isEffectivelyOffline
                    ? "Apenas vuelva la conexión podrás leerlas con IA en 1 clic."
                    : "Presiona Procesar con Gemini en cada factura para revisar e ingresar su stock."}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setActiveQueuedInvoice(null);
                setInvoiceModalOpen(true);
              }}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-sky-300 bg-white px-3 py-2 text-xs font-extrabold text-sky-900 hover:bg-sky-100"
            >
              <Plus className="h-3.5 w-3.5" />
              Agregar otra foto
            </button>
          </div>

          <div className="mt-3 grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-3">
            {queuedInvoices.map((qi) => (
              <div
                key={qi.id}
                className="flex items-center justify-between gap-3 rounded-xl border border-sky-200 bg-white p-3 shadow-2xs"
              >
                <div className="flex min-w-0 items-center gap-3">
                  {qi.previewDataUrl ? (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img
                      src={qi.previewDataUrl}
                      alt={qi.fileName}
                      className="h-12 w-12 shrink-0 rounded-lg border border-slate-200 object-cover"
                    />
                  ) : (
                    <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
                      <FileText className="h-6 w-6" />
                    </div>
                  )}
                  <div className="min-w-0">
                    <div className="truncate text-xs font-extrabold text-slate-900">
                      {qi.fileName}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {formatDateTimeCL(qi.createdAt)}
                    </div>
                    {qi.compressionLabel && (
                      <div className="truncate text-[10px] font-semibold text-emerald-700">
                        {qi.compressionLabel}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    disabled={isEffectivelyOffline}
                    onClick={() => {
                      setActiveQueuedInvoice(qi);
                      setInvoiceModalOpen(true);
                    }}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-black text-white shadow-2xs hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {isEffectivelyOffline ? "Esperando red" : "Procesar"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void removeQueuedInvoice(qi.id)}
                    title="Eliminar de la cola"
                    className="cursor-pointer rounded-lg border border-slate-200 p-2 text-slate-400 hover:border-red-200 hover:bg-red-50 hover:text-red-600"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Banner de Alerta: Precios desfasados dentro de una misma Familia */}
      {familyMismatches.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border-2 border-amber-300 bg-amber-50 px-4 py-3.5 text-amber-950 shadow-2xs">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
            <div className="text-sm">
              <div className="font-black">
                ⚠️ Precios desfasados en familias detectados (
                {familyMismatches.length}{" "}
                {familyMismatches.length === 1 ? "familia" : "familias"})
              </div>
              <div className="mt-0.5 text-xs text-amber-900">
                Ej.{" "}
                <strong>{familyMismatches[0].familyName}</strong> tiene
                variantes entre{" "}
                <span className="font-bold tabular-nums">
                  {formatCLP(familyMismatches[0].minPrice)}
                </span>{" "}
                y{" "}
                <span className="font-bold tabular-nums">
                  {formatCLP(familyMismatches[0].maxPrice)}
                </span>
                . Nivela los precios de toda la familia con un clic.
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setFamilyMismatchModalOpen(true)}
            className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-black text-white shadow-xs hover:bg-slate-800"
          >
            <Layers className="h-4 w-4 text-amber-400" />
            Ver diferencias y nivelar
          </button>
        </div>
      )}

      {/* Tarjetas de resumen */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
          <div className="text-sm font-bold uppercase tracking-wide text-slate-600">
            Productos Activos
          </div>
          <div className="mt-1 text-3xl font-black text-slate-900 tabular-nums">
            {kpis.activeCount}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
          <div className="text-sm font-bold uppercase tracking-wide text-slate-600">
            Stock Bajo / Crítico
          </div>
          <div
            className={`mt-1 text-3xl font-black tabular-nums ${
              kpis.lowStockCount > 0 ? "text-amber-600" : "text-emerald-600"
            }`}
          >
            {kpis.lowStockCount}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
          <div className="text-sm font-bold uppercase tracking-wide text-slate-600">
            Valorización Inventario (Costo Neto)
          </div>
          <div className="mt-1 text-3xl font-black text-slate-900 tabular-nums">
            {formatCLP(kpis.totalInventoryCostNet)}
          </div>
        </div>
      </div>

      {/* Barra de búsqueda y filtros */}
      <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-3.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1 max-w-md">
          <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar por nombre o código de barras..."
            className="w-full rounded-xl border-2 border-slate-300 bg-slate-50 py-3 pr-3 pl-11 text-base font-medium text-slate-900 focus:border-emerald-600 focus:bg-white focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: "active", label: "Activos" },
              {
                id: "perishables",
                label: `🥬 Precios Granel / Perecibles (${kpis.unlimitedCount})`,
              },
              { id: "low_stock", label: `Stock bajo (${kpis.lowStockCount})` },
              { id: "all", label: "Todos" },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilterMode(tab.id)}
              className={`cursor-pointer rounded-xl px-4 py-2.5 text-sm font-bold transition-colors ${
                filterMode === tab.id
                  ? tab.id === "perishables"
                    ? "bg-emerald-700 text-white shadow-xs"
                    : "bg-slate-900 text-white"
                  : tab.id === "perishables"
                    ? "border border-emerald-200 bg-emerald-50 text-emerald-900 hover:bg-emerald-100"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200"
              }`}
            >
              {tab.label}
            </button>
          ))}

          {kpis.activeCount > 0 && (
            <button
              type="button"
              disabled={!isOnline}
              onClick={openClearInventoryModal}
              title={
                isOnline
                  ? "Vaciar todo el inventario activo de esta tienda (requiere doble confirmación)"
                  : "Requiere conexión a internet para vaciar inventario"
              }
              className="ml-1 inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-rose-200 bg-white px-3 py-2.5 text-xs font-bold text-rose-700 transition-colors hover:border-rose-300 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Vaciar Inventario
            </button>
          )}
        </div>
      </div>

      {/* VISTA PLANILLA: Pestaña '🥬 Precios Granel / Perecibles' (edición rápida en línea) */}
      {filterMode === "perishables" ? (
        <div className="overflow-hidden rounded-2xl border-2 border-emerald-200 bg-white shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-emerald-200 bg-emerald-50/80 px-5 py-4">
            <div>
              <h2 className="flex items-center gap-2 text-lg font-black text-emerald-950">
                <span aria-hidden="true">🥬</span>
                Lista Rápida de Precios — Granel y Perecibles
              </h2>
              <p className="mt-0.5 text-xs font-medium text-emerald-900/80">
                Edita los precios del día (feria, panadería, cecinas) en línea y
                guarda todos los cambios con un solo clic. Todos tienen Stock
                Ilimitado (∞).
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {dirtyQuickPriceChanges.length > 0 && (
                <button
                  type="button"
                  disabled={savingQuickPrices}
                  onClick={() => {
                    setQuickPriceEdits({});
                    setQuickBulkEdits({});
                  }}
                  className="cursor-pointer rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-100"
                >
                  Descartar ({dirtyQuickPriceChanges.length})
                </button>
              )}
              <button
                type="button"
                disabled={
                  savingQuickPrices ||
                  dirtyQuickPriceChanges.length === 0 ||
                  hasInvalidQuickPrice
                }
                onClick={() => void handleSaveQuickPrices()}
                className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-black text-white shadow-sm hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600"
              >
                {savingQuickPrices ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Save className="h-4 w-4" />
                )}
                {savingQuickPrices
                  ? "Guardando precios..."
                  : dirtyQuickPriceChanges.length > 0
                    ? `Guardar Todos los Cambios (${dirtyQuickPriceChanges.length})`
                    : "Guardar Todos los Cambios"}
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-extrabold uppercase tracking-wide text-slate-600">
                  <th className="px-4 py-3">Producto Perecible / Granel</th>
                  <th className="px-4 py-3 text-center">Modalidad Venta</th>
                  <th className="px-4 py-3 text-center">Stock</th>
                  <th className="px-4 py-3 text-right">Precio Actual</th>
                  <th className="w-52 px-4 py-3 text-right">
                    Nuevo Precio Venta ($ CLP)
                  </th>
                  <th className="px-4 py-3 text-right">Ficha</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {products === undefined ? (
                  <tr>
                    <td
                      colSpan={6}
                      className="px-4 py-10 text-center text-slate-500"
                    >
                      Cargando productos perecibles...
                    </td>
                  </tr>
                ) : perishableProducts.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-6 py-12 text-center">
                      <div className="mx-auto max-w-md space-y-2">
                        <p className="text-base font-extrabold text-slate-800">
                          Aún no tienes productos en modo Stock Ilimitado
                        </p>
                        <p className="text-xs text-slate-500">
                          Al importar tu CSV de eleventa, el pan, frutas,
                          verduras, carnes, quesos y huevos aparecerán aquí
                          automáticamente. También puedes crear uno con{" "}
                          <strong>Nuevo Producto</strong> o editar cualquier
                          producto y activar <strong>∞ Stock Ilimitado</strong>.
                        </p>
                      </div>
                    </td>
                  </tr>
                ) : (
                  perishableProducts.map((product) => {
                    const editedPriceStr =
                      quickPriceEdits[product.id] ??
                      String(product.salePriceGross);
                    const editedPrice = parseIntField(editedPriceStr);
                    const editedIsBulk =
                      quickBulkEdits[product.id] ?? Boolean(product.isBulk);
                    const priceDiff = editedPrice - product.salePriceGross;
                    const isDirty =
                      priceDiff !== 0 ||
                      editedIsBulk !== Boolean(product.isBulk);

                    return (
                      <tr
                        key={product.id}
                        className={`transition-colors ${
                          isDirty
                            ? "bg-emerald-50/70"
                            : "hover:bg-slate-50/80"
                        }`}
                      >
                        <td className="px-4 py-3">
                          <div className="font-bold text-slate-900">
                            {product.name}
                          </div>
                          {product.barcode && (
                            <div className="font-mono text-[11px] text-slate-400">
                              {product.barcode}
                            </div>
                          )}
                        </td>

                        <td className="px-4 py-3 text-center">
                          <button
                            type="button"
                            onClick={() =>
                              setQuickBulkEdits((prev) => ({
                                ...prev,
                                [product.id]: !editedIsBulk,
                              }))
                            }
                            title="Haz clic para alternar entre venta por kilo (kg) o unidad entera"
                            className={`inline-flex cursor-pointer items-center gap-1 rounded-full px-3 py-1 text-xs font-extrabold transition-colors ${
                              editedIsBulk
                                ? "bg-emerald-100 text-emerald-900 hover:bg-emerald-200"
                                : "bg-amber-100 text-amber-950 hover:bg-amber-200"
                            }`}
                          >
                            {editedIsBulk ? (
                              <>
                                <Scale className="h-3.5 w-3.5" />
                                Por Kilo (kg)
                              </>
                            ) : (
                              <>1u Por Unidad</>
                            )}
                          </button>
                        </td>

                        <td className="px-4 py-3 text-center">
                          <span className="inline-flex items-center gap-1 rounded-full bg-blue-100 px-3 py-0.5 text-xs font-black text-blue-800">
                            ∞ Ilimitado
                          </span>
                        </td>

                        <td className="px-4 py-3 text-right font-semibold text-slate-600 tabular-nums">
                          {formatCLP(product.salePriceGross)}
                          <span className="ml-0.5 text-[11px] text-slate-400">
                            {editedIsBulk ? "/kg" : " c/u"}
                          </span>
                        </td>

                        <td className="px-4 py-2.5 text-right">
                          <div className="flex items-center justify-end gap-2">
                            {priceDiff !== 0 && (
                              <span
                                className={`rounded-md px-1.5 py-0.5 text-[11px] font-black tabular-nums ${
                                  priceDiff > 0
                                    ? "bg-emerald-100 text-emerald-800"
                                    : "bg-rose-100 text-rose-800"
                                }`}
                              >
                                {priceDiff > 0
                                  ? `+${formatCLP(priceDiff)}`
                                  : `-${formatCLP(Math.abs(priceDiff))}`}
                              </span>
                            )}
                            <div className="relative w-32">
                              <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-xs font-bold text-slate-400">
                                $
                              </span>
                              <input
                                type="text"
                                inputMode="numeric"
                                aria-label={`Nuevo precio para ${product.name}`}
                                value={editedPriceStr}
                                onChange={(e) => {
                                  const cleaned = e.target.value.replace(
                                    /[^\d]/g,
                                    ""
                                  );
                                  setQuickPriceEdits((prev) => ({
                                    ...prev,
                                    [product.id]: cleaned,
                                  }));
                                }}
                                className={`w-full rounded-xl border-2 py-2 pr-3 pl-7 text-right text-base font-black tabular-nums focus:outline-none ${
                                  editedPrice < 1
                                    ? "border-red-400 bg-red-50 text-red-800"
                                    : isDirty
                                      ? "border-emerald-500 bg-white text-emerald-950"
                                      : "border-slate-300 bg-white text-slate-900 focus:border-emerald-600"
                                }`}
                              />
                            </div>
                          </div>
                        </td>

                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => openEditModal(product)}
                            className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            Editar
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {dirtyQuickPriceChanges.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-emerald-200 bg-emerald-50 px-5 py-3">
              <span className="text-xs font-extrabold text-emerald-950">
                Tienes {dirtyQuickPriceChanges.length}{" "}
                {dirtyQuickPriceChanges.length === 1
                  ? "cambio pendiente"
                  : "cambios pendientes"}{" "}
                por guardar.
              </span>
              <button
                type="button"
                disabled={savingQuickPrices || hasInvalidQuickPrice}
                onClick={() => void handleSaveQuickPrices()}
                className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-black text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50"
              >
                {savingQuickPrices ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Save className="h-4 w-4" />
                )}
                Guardar Todos los Cambios ({dirtyQuickPriceChanges.length})
              </button>
            </div>
          )}
        </div>
      ) : (
      /* Tabla principal de inventario */
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b-2 border-slate-200 bg-slate-100 text-sm font-extrabold uppercase tracking-wide text-slate-700">
                <th className="w-10 px-3 py-3 text-center">
                  <input
                    type="checkbox"
                    checked={allFilteredSelected}
                    onChange={toggleSelectAllFiltered}
                    aria-label="Seleccionar todos los productos visibles"
                    className="h-4 w-4 cursor-pointer rounded accent-emerald-600"
                  />
                </th>
                <th className="px-4 py-3">Código de Barras</th>
                <th className="px-4 py-3">Producto</th>
                <th className="px-4 py-3 text-right">Costo Neto</th>
                <th className="px-4 py-3 text-right">Venta c/IVA 19%</th>
                <th className="px-4 py-3 text-right">Recargo y Ganancia</th>
                <th className="px-4 py-3 text-center">Stock Actual</th>
                <th className="px-4 py-3 text-right">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {products === undefined ? (
                <tr>
                  <td
                    colSpan={8}
                    className="px-4 py-10 text-center text-slate-500"
                  >
                    Cargando inventario local...
                  </td>
                </tr>
              ) : filteredProducts.length === 0 ? (
                <tr>
                  <td
                    colSpan={8}
                    className="px-4 py-10 text-center text-slate-500"
                  >
                    No hay productos que coincidan con el filtro actual.
                  </td>
                </tr>
              ) : (
                visibleProducts.map((product) => {
                  const isSelected = selectedIds.has(product.id);
                  const pricingMode = product.pricingMode ?? "margin";
                  const targetMargin = product.targetMarginPercent ?? 30;
                  const margin = calculateSurchargeOverGrossCost(
                    product.costNet,
                    product.salePriceGross
                  );
                  const pendingQty =
                    outboxSnapshot?.reservedByProduct.get(product.id) ?? 0;

                  let stockBadgeClass = "bg-emerald-100 text-emerald-800";
                  if (product.stock === 0) {
                    stockBadgeClass = "bg-red-100 text-red-700";
                  } else if (product.stock <= product.minStock) {
                    stockBadgeClass = "bg-amber-100 text-amber-900";
                  }

                  return (
                    <tr
                      key={product.id}
                      className={`hover:bg-slate-50/80 ${
                        isSelected
                          ? "bg-emerald-50/60"
                          : !product.isActive
                            ? "bg-slate-50 opacity-60"
                            : ""
                      }`}
                    >
                      <td className="px-3 py-3 text-center">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleSelectProduct(product.id)}
                          aria-label={`Seleccionar ${product.name}`}
                          className="h-4 w-4 cursor-pointer rounded accent-emerald-600"
                        />
                      </td>

                      <td className="px-4 py-3 font-mono text-xs text-slate-600">
                        {product.barcode ? (
                          <span className="inline-flex items-center gap-1">
                            <Barcode className="h-3.5 w-3.5 text-slate-400" />
                            {product.barcode}
                          </span>
                        ) : (
                          <span className="text-slate-400 italic">Granel</span>
                        )}
                      </td>

                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-1.5 font-bold text-slate-900">
                          <span>{product.name}</span>
                          {(product.id < 0 ||
                            product.isPendingSync ||
                            outboxSnapshot?.pendingInventoryProductIds.has(
                              product.id
                            )) && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-extrabold text-amber-900">
                              <Clock className="h-2.5 w-2.5" />
                              Pendiente sync
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                          {pricingMode === "fixed_suggested" ? (
                            <span className="inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                              <Lock className="h-2.5 w-2.5" />
                              Precio Sugerido Fijo
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600">
                              <Percent className="h-2.5 w-2.5" />
                              Recargo +{targetMargin}%
                            </span>
                          )}
                          <button
                            type="button"
                            disabled={togglingBulkId === product.id}
                            onClick={() => void handleToggleBulkMode(product)}
                            title={
                              product.isBulk
                                ? "Clic para cambiar a venta Por Unidad Entera"
                                : "Clic para cambiar a venta Por Kilo (Granel / Balanza)"
                            }
                            className={`inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-bold transition-colors disabled:opacity-50 ${
                              product.isBulk
                                ? "bg-emerald-100 text-emerald-900 hover:bg-emerald-200"
                                : "bg-slate-100 text-slate-600 hover:bg-slate-200 hover:text-slate-900"
                            }`}
                          >
                            {product.isBulk ? (
                              <>
                                <Scale className="h-2.5 w-2.5" />
                                Por Kilo (kg)
                              </>
                            ) : (
                              <>1u Por Unidad</>
                            )}
                          </button>
                          {product.department && (
                            <span className="inline-flex items-center gap-1 rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-bold text-sky-900">
                              <Tag className="h-2.5 w-2.5" />
                              {product.department}
                            </span>
                          )}
                          {product.familyGroup && (
                            <span className="inline-flex items-center gap-1 rounded bg-purple-100 px-1.5 py-0.5 text-[10px] font-bold text-purple-900">
                              <Layers className="h-2.5 w-2.5" />
                              {product.familyGroup}
                            </span>
                          )}
                          {!product.isActive && (
                            <span className="inline-block rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-bold uppercase text-slate-600">
                              Inactivo
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="px-4 py-3 text-right font-semibold text-slate-700 tabular-nums">
                        {formatCLP(product.costNet)}
                      </td>

                      <td className="px-4 py-3 text-right font-extrabold text-slate-950 tabular-nums">
                        {formatCLP(product.salePriceGross)}
                        {product.isBulk && (
                          <span className="ml-0.5 text-[11px] font-bold text-emerald-700">
                            /kg
                          </span>
                        )}
                      </td>

                      <td className="px-4 py-3 text-right tabular-nums">
                        <span
                          className={`inline-block rounded-lg px-2.5 py-1 text-xs font-extrabold ${
                            !margin.hasValidCost
                              ? "bg-amber-100 text-amber-900"
                              : margin.profit < 0
                                ? "bg-red-100 text-red-800"
                                : margin.surchargePercent < 15
                                  ? "bg-amber-100 text-amber-900"
                                  : "bg-emerald-100 text-emerald-900"
                          }`}
                        >
                          {formatSurchargeLabel(
                            product.costNet,
                            product.salePriceGross
                          )}
                        </span>
                      </td>

                      <td className="px-4 py-3 text-center">
                        {product.unlimitedStock ? (
                          <div className="flex flex-col items-center gap-0.5">
                            <span className="inline-flex items-center gap-1 rounded-full bg-blue-100 px-3 py-0.5 text-xs font-black text-blue-800">
                              ∞ Ilimitado
                            </span>
                            <span className="text-[10px] font-semibold text-slate-400">
                              {product.isBulk ? "Granel (kg)" : "Perecible (un.)"}
                            </span>
                          </div>
                        ) : (
                          <div className="flex flex-col items-center gap-0.5">
                            <span
                              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-extrabold tabular-nums ${stockBadgeClass}`}
                            >
                              {product.stock <= product.minStock && (
                                <AlertTriangle className="h-3 w-3" />
                              )}
                              {product.stock} un.
                            </span>
                            <span className="text-[11px] text-slate-400 tabular-nums">
                              mín {product.minStock}
                            </span>
                            {pendingQty > 0 && (
                              <span className="rounded bg-orange-100 px-1.5 py-0.5 text-[10px] font-bold text-orange-800">
                                {pendingQty} en cola offline
                              </span>
                            )}
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {!product.unlimitedStock && (
                            <button
                              type="button"
                              onClick={() => openStockModal(product)}
                              title={
                                isEffectivelyOffline
                                  ? "Ingresar o ajustar stock offline (se sincronizará al volver internet)"
                                  : "Ingresar mercadería o ajustar stock"
                              }
                              className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-emerald-50 px-2.5 py-1.5 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
                            >
                              <ArrowDownUp className="h-3.5 w-3.5" />
                              Stock
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => openEditModal(product)}
                            title={
                              isEffectivelyOffline
                                ? "Editar producto offline (se sincronizará al volver internet)"
                                : "Editar ficha del producto"
                            }
                            className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            Editar
                          </button>

                          <button
                            type="button"
                            onClick={() => void openKardexModal(product)}
                            title="Ver historial de movimientos (Kardex)"
                            className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-100"
                          >
                            <History className="h-3.5 w-3.5" />
                          </button>

                          <button
                            type="button"
                            disabled={product.id > 0 && isEffectivelyOffline}
                            onClick={() => openDeleteModal([product])}
                            title={
                              product.id > 0 && isEffectivelyOffline
                                ? "Requiere conexión a internet para eliminar"
                                : "Eliminar producto (con doble confirmación)"
                            }
                            aria-label={`Eliminar ${product.name}`}
                            className="inline-flex cursor-pointer items-center justify-center rounded-lg border border-rose-200 bg-white px-2 py-1.5 text-xs font-semibold text-rose-600 hover:border-rose-300 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        {visibleProducts.length < filteredProducts.length && (
          <div className="flex flex-wrap items-center justify-center gap-3 border-t border-slate-200 bg-slate-50 px-4 py-3.5">
            <span className="text-xs font-semibold text-slate-600 tabular-nums">
              Mostrando {visibleProducts.length.toLocaleString("es-CL")} de{" "}
              {filteredProducts.length.toLocaleString("es-CL")} productos
            </span>
            <button
              type="button"
              onClick={() => setVisibleLimit((n) => n + 200)}
              className="cursor-pointer rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-extrabold text-slate-800 hover:bg-slate-100"
            >
              Cargar 200 más
            </button>
            <button
              type="button"
              onClick={() => setVisibleLimit(filteredProducts.length)}
              className="cursor-pointer rounded-xl bg-slate-900 px-4 py-2 text-xs font-extrabold text-white hover:bg-slate-800"
            >
              Mostrar todos ({filteredProducts.length.toLocaleString("es-CL")})
            </button>
          </div>
        )}
      </div>
      )}

      {/* MODAL 1: Crear / Editar Producto */}
      {productModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[1px]">
          <div className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <h2 className="text-base font-extrabold text-slate-900">
                {editingProduct ? "Editar Producto" : "Nuevo Producto"}
              </h2>
              <button
                type="button"
                onClick={() => setProductModalOpen(false)}
                className="cursor-pointer rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleProductSubmit} className="space-y-4 p-5">
              {formError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">
                  {formError}
                </div>
              )}

              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">
                  Código de Barras (opcional para pan/granel)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={formBarcode}
                    onChange={(e) => {
                      const val = e.target.value;
                      setFormBarcode(val);
                      if (isOnline) {
                        triggerManualOffLookup(val, false);
                      }
                    }}
                    onKeyDown={(e) => {
                      // Evita enviar el formulario al escanear código con pistola USB
                      if (e.key === "Enter") {
                        e.preventDefault();
                        const clean = formBarcode.trim();
                        setFormBarcode(clean);
                        if (isOnline) {
                          triggerManualOffLookup(clean, true);
                        }
                      }
                    }}
                    placeholder="Ej. 7801610001622"
                    className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm focus:border-emerald-600 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setBarcodeScannerOpen(true)}
                    title="Escanear código de barras con la cámara trasera"
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-extrabold text-slate-800 hover:border-emerald-600 hover:bg-emerald-50"
                  >
                    <span aria-hidden="true">📷</span>
                    <span>Escanear</span>
                  </button>
                </div>

                {duplicateBarcodeOwner && (
                  <div className="mt-2 flex items-center gap-1.5 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs font-bold text-red-800">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-600" />
                    <span>
                      Código duplicado: ya pertenece a{" "}
                      <strong>&ldquo;{duplicateBarcodeOwner.name}&rdquo;</strong>.
                    </span>
                  </div>
                )}

                {offLoading && (
                  <div className="mt-1.5 flex items-center gap-1.5 text-xs font-medium text-slate-500">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-600" />
                    Consultando Open Food Facts...
                  </div>
                )}

                {offSuggestedName && (
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-950">
                    <span className="flex items-center gap-1.5">
                      <Sparkles className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                      <span>
                        Open Food Facts: <strong>{offSuggestedName}</strong>
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setFormName(offSuggestedName)}
                      className="cursor-pointer rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-extrabold text-white hover:bg-emerald-700"
                    >
                      Usar este nombre
                    </button>
                  </div>
                )}
              </div>

              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">
                  Nombre del Producto *
                </label>
                <input
                  type="text"
                  required
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="Ej. Coca-Cola Original 1.5 L"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-600 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Departamento / Categoría
                  </label>
                  <input
                    type="text"
                    list="existing-departments-datalist"
                    maxLength={80}
                    value={formDepartment}
                    onChange={(e) => setFormDepartment(e.target.value)}
                    placeholder="Ej. Bebidas, Abarrotes, Lácteos"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-sky-600 focus:outline-none"
                  />
                  <datalist id="existing-departments-datalist">
                    {existingDepartments.map((dep) => (
                      <option key={dep} value={dep} />
                    ))}
                  </datalist>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Familia de Producto (opcional)
                  </label>
                  <input
                    type="text"
                    list="existing-families-datalist"
                    maxLength={120}
                    value={formFamilyGroup}
                    onChange={(e) => setFormFamilyGroup(e.target.value)}
                    placeholder="Ej. Coca-Cola 3 L"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-purple-600 focus:outline-none"
                  />
                  <datalist id="existing-families-datalist">
                    {existingFamilies.map((fam) => (
                      <option key={fam} value={fam} />
                    ))}
                  </datalist>
                </div>
              </div>

              {/* Regla de Precio por Producto (pricing_mode + target_margin_percent) */}
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-extrabold text-slate-700">
                    Regla de Precio del Producto
                  </span>
                  <div className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        setFormPricingMode("margin");
                        const costVal = parseIntField(formCostNet);
                        const marginVal = parseIntField(formTargetMarginPercent);
                        if (costVal > 0) {
                          setFormSalePriceGross(
                            String(
                              calculateSuggestedGrossFromMarginCLP(
                                costVal,
                                marginVal
                              )
                            )
                          );
                        }
                      }}
                      className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 text-xs font-extrabold transition-colors ${
                        formPricingMode === "margin"
                          ? "bg-emerald-600 text-white"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      <Percent className="h-3 w-3" />
                      Por Recargo
                    </button>
                    <button
                      type="button"
                      onClick={() => setFormPricingMode("fixed_suggested")}
                      className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 text-xs font-extrabold transition-colors ${
                        formPricingMode === "fixed_suggested"
                          ? "bg-amber-600 text-white"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      <Lock className="h-3 w-3" />
                      Precio Sugerido Fijo
                    </button>
                  </div>
                </div>

                {formPricingMode === "margin" ? (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="text-xs font-semibold text-slate-600">
                      Recargo sobre costo con IVA:
                    </label>
                    <div className="flex items-center gap-1.5">
                      {[25, 30, 40].map((pct) => (
                        <button
                          key={pct}
                          type="button"
                          disabled={previewCostNet <= 0}
                          title={
                            previewCostNet <= 0
                              ? "Costo $0 — Ingresa precio manual"
                              : `Calcular precio con +${pct}%`
                          }
                          onClick={() => {
                            setFormTargetMarginPercent(String(pct));
                            const costVal = parseIntField(formCostNet);
                            if (costVal > 0) {
                              setFormSalePriceGross(
                                String(
                                  calculateSuggestedGrossFromMarginCLP(
                                    costVal,
                                    pct
                                  )
                                )
                              );
                            }
                          }}
                          className={`cursor-pointer rounded-md px-2 py-1 text-xs font-bold disabled:cursor-not-allowed disabled:opacity-45 ${
                            parseIntField(formTargetMarginPercent) === pct
                              ? "bg-emerald-600 text-white"
                              : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                          }`}
                        >
                          +{pct}%
                        </button>
                      ))}
                      <div className="relative w-20">
                        <input
                          type="text"
                          inputMode="numeric"
                          value={formTargetMarginPercent}
                          onChange={(e) => {
                            const nextRaw = e.target.value.replace(/[^\d]/g, "");
                            const parsedVal = nextRaw
                              ? Number.parseInt(nextRaw, 10)
                              : 0;
                            const clampedRaw =
                              nextRaw === ""
                                ? ""
                                : String(Math.min(500, parsedVal));
                            setFormTargetMarginPercent(clampedRaw);
                            const costVal = parseIntField(formCostNet);
                            const marginVal = Math.min(
                              500,
                              parseIntField(clampedRaw)
                            );
                            if (costVal > 0 && clampedRaw !== "") {
                              setFormSalePriceGross(
                                String(
                                  calculateSuggestedGrossFromMarginCLP(
                                    costVal,
                                    marginVal
                                  )
                                )
                              );
                            }
                          }}
                          className="w-full rounded-lg border border-slate-300 bg-white py-1 pr-6 pl-2 text-right text-xs font-black text-slate-900 tabular-nums focus:border-emerald-600 focus:outline-none"
                        />
                        <span className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-xs font-bold text-slate-400">
                          %
                        </span>
                      </div>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-amber-900">
                    Respeta el precio de venta manual (ideal para bebidas,
                    helados o snacks con precio de lista). En facturas futuras
                    avisará si sube el costo sin alterar el precio
                    automáticamente.
                  </p>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Precio Costo Neto (sin IVA, $0 si no aplica)
                  </label>
                  <div className="relative">
                    <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-xs font-bold text-slate-400">
                      $
                    </span>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={formCostNet}
                      onChange={(e) => {
                        const cleaned = e.target.value.replace(/[^\d]/g, "");
                        setFormCostNet(cleaned);
                        if (formPricingMode === "margin") {
                          const costVal = parseIntField(cleaned);
                          const marginVal = parseIntField(
                            formTargetMarginPercent
                          );
                          if (costVal > 0) {
                            setFormSalePriceGross(
                              String(
                                calculateSuggestedGrossFromMarginCLP(
                                  costVal,
                                  marginVal
                                )
                              )
                            );
                          }
                        }
                      }}
                      placeholder="0"
                      className="w-full rounded-lg border border-slate-300 py-2 pr-3 pl-7 text-right text-sm font-bold tabular-nums focus:border-emerald-600 focus:outline-none"
                    />
                  </div>
                  {previewCostNet <= 0 && (
                    <p className="mt-1 text-[11px] font-bold text-amber-800">
                      Costo $0 — Ingresa precio manual
                    </p>
                  )}
                </div>

                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <label className="text-xs font-bold text-slate-700">
                      Precio Venta c/IVA 19% *
                    </label>
                    {formPricingMode === "margin" && previewCostNet > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          const suggested = calculateSuggestedGrossFromMarginCLP(
                            previewCostNet,
                            parseIntField(formTargetMarginPercent)
                          );
                          setFormSalePriceGross(String(suggested));
                        }}
                        className="inline-flex cursor-pointer items-center gap-0.5 text-[11px] font-bold text-emerald-700 hover:underline"
                      >
                        <Sparkles className="h-3 w-3" />
                        Aplicar +{parseIntField(formTargetMarginPercent)}%
                      </button>
                    )}
                  </div>
                  <div className="relative">
                    <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-xs font-bold text-slate-400">
                      $
                    </span>
                    <input
                      type="text"
                      inputMode="numeric"
                      required
                      value={formSalePriceGross}
                      onChange={(e) =>
                        setFormSalePriceGross(
                          e.target.value.replace(/[^\d]/g, "")
                        )
                      }
                      placeholder="1990"
                      className="w-full rounded-lg border border-slate-300 py-2 pr-3 pl-7 text-right text-sm font-bold tabular-nums focus:border-emerald-600 focus:outline-none"
                    />
                  </div>
                </div>
              </div>

              {/* Vista previa tributaria y margen */}
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs">
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div>
                    <div className="text-slate-500">Venta Neta</div>
                    <div className="font-bold text-slate-900 tabular-nums">
                      {formatCLP(previewTax.netAmount)}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">IVA 19%</div>
                    <div className="font-bold text-slate-900 tabular-nums">
                      {formatCLP(previewTax.taxAmount)}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Recargo s/ costo c/IVA</div>
                    <div
                      className={`font-extrabold tabular-nums ${
                        !previewMargin.hasValidCost
                          ? "text-amber-800"
                          : previewMargin.profit < 0
                            ? "text-red-600"
                            : "text-emerald-700"
                      }`}
                    >
                      {formatSurchargeLabel(previewCostNet, previewSaleGross)}
                    </div>
                  </div>
                </div>
              </div>

              {/* Modo Stock Ilimitado y Venta a Granel (kg) */}
              <div className="space-y-2 rounded-xl border border-blue-200 bg-blue-50/70 p-3.5">
                <label className="flex cursor-pointer items-start gap-2.5 text-xs text-slate-800">
                  <input
                    type="checkbox"
                    checked={formUnlimitedStock}
                    onChange={(e) => setFormUnlimitedStock(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded accent-blue-600"
                  />
                  <span>
                    <strong className="text-blue-950">
                      ∞ Stock Ilimitado (Perecibles / Pan / Verduras)
                    </strong>
                    <span className="block text-[11px] text-slate-600">
                      Nunca bloquea la venta en Caja por falta de stock ni
                      muestra alertas de stock bajo.
                    </span>
                  </span>
                </label>

                <label className="flex cursor-pointer items-start gap-2.5 text-xs text-slate-800">
                  <input
                    type="checkbox"
                    checked={formIsBulk}
                    onChange={(e) => setFormIsBulk(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded accent-emerald-600"
                  />
                  <span>
                    <strong className="text-emerald-950">
                      ⚖️ Venta a Granel por Kilo (peso decimal en kg)
                    </strong>
                    <span className="block text-[11px] text-slate-600">
                      Permite cobrar en Caja por peso decimal (ej. 0,45 kg) o
                      por monto pedido en pesos (ej. &ldquo;$1.000 de pan&rdquo;).
                    </span>
                  </span>
                </label>
              </div>

              {formUnlimitedStock ? (
                <div className="rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2.5 text-xs font-bold text-blue-900">
                  ∞ Stock Ilimitado activo: este producto aparecerá en la pestaña{" "}
                  <strong>🥬 Precios Granel / Perecibles</strong> para editar su
                  precio del día al instante.
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-3">
                  {!editingProduct ? (
                    <div>
                      <label className="mb-1 block text-xs font-bold text-slate-700">
                        Stock Inicial *
                      </label>
                      <input
                        type="text"
                        inputMode="numeric"
                        required
                        value={formStock}
                        onChange={(e) =>
                          setFormStock(e.target.value.replace(/[^\d]/g, ""))
                        }
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-right text-sm font-bold tabular-nums focus:border-emerald-600 focus:outline-none"
                      />
                    </div>
                  ) : (
                    <div>
                      <label className="mb-1 block text-xs font-bold text-slate-500">
                        Stock Actual (usar botón Stock)
                      </label>
                      <input
                        type="text"
                        disabled
                        value={`${editingProduct.stock} un.`}
                        className="w-full rounded-lg border border-slate-200 bg-slate-100 px-3 py-2 text-right text-sm font-bold text-slate-500 tabular-nums"
                      />
                    </div>
                  )}

                  <div>
                    <label className="mb-1 block text-xs font-bold text-slate-700">
                      Stock Mínimo (alerta) *
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      required
                      value={formMinStock}
                      onChange={(e) =>
                        setFormMinStock(e.target.value.replace(/[^\d]/g, ""))
                      }
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-right text-sm font-bold tabular-nums focus:border-emerald-600 focus:outline-none"
                    />
                  </div>
                </div>
              )}

              {editingProduct && (
                <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700">
                  <input
                    type="checkbox"
                    checked={formIsActive}
                    onChange={(e) => setFormIsActive(e.target.checked)}
                    className="h-4 w-4 rounded accent-emerald-600"
                  />
                  Producto activo (visible para venta en Caja)
                </label>
              )}

              <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setProductModalOpen(false)}
                  className="cursor-pointer rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={formSaving}
                  className="cursor-pointer rounded-xl bg-emerald-600 px-5 py-2 text-sm font-extrabold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  {formSaving
                    ? "Guardando..."
                    : editingProduct
                      ? "Guardar Cambios"
                      : "Crear Producto"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: Entrada / Ajuste Transaccional de Stock */}
      {stockModalProduct && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[1px]">
          <div className="w-full max-w-md rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <h2 className="text-base font-extrabold text-slate-900">
                  Entrada / Ajuste de Stock
                </h2>
                <p className="text-xs font-medium text-slate-500">
                  {stockModalProduct.name}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setStockModalProduct(null)}
                className="cursor-pointer rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleStockSubmit} className="space-y-4 p-5">
              {stockError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">
                  {stockError}
                </div>
              )}

              {/* Selector Entrada (+) vs Merma/Ajuste (-) */}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setStockMode("entry")}
                  className={`cursor-pointer rounded-xl border-2 py-2.5 text-xs font-extrabold transition-colors ${
                    stockMode === "entry"
                      ? "border-emerald-600 bg-emerald-50 text-emerald-800"
                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  + Ingresar Mercadería
                </button>
                <button
                  type="button"
                  onClick={() => setStockMode("decrease")}
                  className={`cursor-pointer rounded-xl border-2 py-2.5 text-xs font-extrabold transition-colors ${
                    stockMode === "decrease"
                      ? "border-amber-600 bg-amber-50 text-amber-900"
                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  − Ajuste / Merma
                </button>
              </div>

              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">
                  Cantidad de Unidades *
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  required
                  value={stockQty}
                  onChange={(e) =>
                    setStockQty(e.target.value.replace(/[^\d]/g, ""))
                  }
                  className="w-full rounded-lg border-2 border-slate-300 px-3 py-2.5 text-right text-lg font-black tabular-nums focus:border-emerald-600 focus:outline-none"
                />
              </div>

              {/* Resumen del cambio de stock */}
              <div
                className={`flex items-center justify-between rounded-xl border px-3.5 py-2.5 text-xs font-bold ${
                  previewStockAfter < 0
                    ? "border-red-300 bg-red-50 text-red-700"
                    : "border-slate-200 bg-slate-50 text-slate-800"
                }`}
              >
                <span>Stock actual: {stockModalProduct.stock} un.</span>
                <span className="text-sm font-black tabular-nums">
                  Nuevo stock: {previewStockAfter} un.
                </span>
              </div>

              {stockMode === "entry" && (
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Costo Unitario Neto CLP (opcional, actualiza costo del
                    producto)
                  </label>
                  <div className="relative">
                    <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-xs font-bold text-slate-400">
                      $
                    </span>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={stockNewCostNet}
                      onChange={(e) =>
                        setStockNewCostNet(e.target.value.replace(/[^\d]/g, ""))
                      }
                      className="w-full rounded-lg border border-slate-300 py-2 pr-3 pl-7 text-right text-sm font-bold tabular-nums focus:border-emerald-600 focus:outline-none"
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">
                  Observación / Referencia (Kardex)
                </label>
                <input
                  type="text"
                  value={stockNote}
                  onChange={(e) => setStockNote(e.target.value)}
                  placeholder={
                    stockMode === "entry"
                      ? "Ej. Compra distribuidora / reposición"
                      : "Ej. Producto vencido o dañado"
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-600 focus:outline-none"
                />
              </div>

              <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setStockModalProduct(null)}
                  className="cursor-pointer rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={
                    stockSaving ||
                    !isOnline ||
                    previewQty <= 0 ||
                    previewStockAfter < 0
                  }
                  className={`cursor-pointer rounded-xl px-5 py-2 text-sm font-extrabold text-white disabled:opacity-50 ${
                    stockMode === "entry"
                      ? "bg-emerald-600 hover:bg-emerald-700"
                      : "bg-amber-600 hover:bg-amber-700"
                  }`}
                >
                  {stockSaving
                    ? "Aplicando en Neon..."
                    : stockMode === "entry"
                      ? "Confirmar Entrada"
                      : "Confirmar Ajuste"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 3: Kardex / Movimientos de Stock */}
      {kardexProduct && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[1px]">
          <div className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <h2 className="text-base font-extrabold text-slate-900">
                  Kardex — {kardexProduct.name}
                </h2>
                <p className="text-xs text-slate-500">
                  Últimos 30 movimientos auditables en Neon Postgres
                </p>
              </div>
              <button
                type="button"
                onClick={() => setKardexProduct(null)}
                className="cursor-pointer rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5">
              {kardexLoading ? (
                <div className="py-10 text-center text-sm text-slate-500">
                  Consultando Kardex en Neon...
                </div>
              ) : kardexError ? (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                  {kardexError}
                </div>
              ) : kardexMovements.length === 0 ? (
                <div className="py-10 text-center text-sm text-slate-500">
                  Sin movimientos registrados para este producto.
                </div>
              ) : (
                <div className="space-y-2">
                  {kardexMovements.map((m) => {
                    const meta = MOVEMENT_TYPE_LABELS[m.movementType] ?? {
                      label: m.movementType,
                      badgeClass: "bg-slate-100 text-slate-700",
                    };
                    return (
                      <div
                        key={m.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 px-3.5 py-2.5 text-xs"
                      >
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-2">
                            <span
                              className={`rounded-full px-2 py-0.5 font-bold ${meta.badgeClass}`}
                            >
                              {meta.label}
                            </span>
                            <span className="text-slate-500">
                              {formatDateTimeCL(m.createdAt)}
                            </span>
                          </div>
                          {m.note && (
                            <div className="text-slate-700">{m.note}</div>
                          )}
                        </div>

                        <div className="text-right tabular-nums">
                          <div
                            className={`text-sm font-black ${
                              m.quantityDelta > 0
                                ? "text-emerald-700"
                                : "text-rose-700"
                            }`}
                          >
                            {m.quantityDelta > 0
                              ? `+${m.quantityDelta}`
                              : m.quantityDelta}{" "}
                            un.
                          </div>
                          <div className="text-slate-500">
                            Saldo: <strong>{m.stockAfter}</strong>
                            {m.unitCostNet !== null
                              ? ` • Costo ${formatCLP(m.unitCostNet)}`
                              : ""}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {/* MODAL 4: Escáner de Facturas IA (Gemini + Revisión Humana + Cola Offline) */}
      <InvoiceScannerModal
        open={invoiceModalOpen}
        products={products ?? []}
        initialQueuedInvoice={activeQueuedInvoice}
        onClose={() => {
          setInvoiceModalOpen(false);
          setActiveQueuedInvoice(null);
        }}
        onConfirmed={(result) => {
          setActiveQueuedInvoice(null);
          setToast({
            type: "success",
            text: `Factura de "${result.supplierName}" ingresada: +${result.totalUnitsAdded} un. (${result.updatedProductsCount} actualizados, ${result.createdProductsCount} nuevos).`,
            showRetryConflicts: (outboxSnapshot?.conflictCount ?? 0) > 0,
          });
        }}
      />
      {/* Barra flotante inferior de Edición Masiva de Precios */}
      {selectedProducts.length > 0 && (
        <div className="fixed right-4 bottom-5 left-4 z-40 mx-auto flex max-w-2xl flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-700 bg-slate-950 px-5 py-3.5 text-white shadow-2xl">
          <div className="flex items-center gap-3">
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-emerald-500 text-sm font-black text-slate-950 tabular-nums">
              {selectedProducts.length}
            </span>
            <div className="text-sm">
              <div className="font-extrabold">
                {selectedProducts.length}{" "}
                {selectedProducts.length === 1
                  ? "producto seleccionado"
                  : "productos seleccionados"}
              </div>
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                className="cursor-pointer text-xs text-slate-400 hover:text-white hover:underline"
              >
                Limpiar selección
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!isOnline}
              onClick={() => setStandardizeModalOpen(true)}
              title={
                isOnline
                  ? "Estandarizar los nombres de los productos seleccionados con Gemini 4 Hydrogen"
                  : "Requiere conexión a internet"
              }
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-indigo-400/50 bg-indigo-500/20 px-4 py-2.5 text-sm font-extrabold text-indigo-200 hover:bg-indigo-500/30 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span aria-hidden="true">✨</span>
              <span>Ordenar Nombres</span>
            </button>

            <button
              type="button"
              disabled={!isOnline}
              onClick={() => setBulkPriceModalOpen(true)}
              title={
                isOnline
                  ? "Cambiar precio de todos los productos seleccionados en una transacción"
                  : "Requiere conexión a internet"
              }
              className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-emerald-500 px-5 py-2.5 text-sm font-black text-slate-950 shadow-sm hover:bg-emerald-400 disabled:cursor-not-allowed disabled:bg-slate-700 disabled:text-slate-400"
            >
              <Tag className="h-4 w-4" />
              Cambiar Precio en Lote
            </button>

            <button
              type="button"
              disabled={
                selectedProducts.some((p) => p.id > 0) && isEffectivelyOffline
              }
              onClick={() => openDeleteModal(selectedProducts)}
              title="Eliminar todos los productos seleccionados (con doble confirmación)"
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-rose-400/50 bg-rose-600 px-4 py-2.5 text-sm font-black text-white shadow-sm hover:bg-rose-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Trash2 className="h-4 w-4" />
              Eliminar seleccionados
            </button>
          </div>
        </div>
      )}

      {/* MODAL 10: Doble-Check de Eliminación (Individual o en Lote) */}
      {deleteTargets && deleteTargets.length > 0 && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-[2px]">
          <div className="w-full max-w-lg overflow-hidden rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-rose-200 bg-rose-600 px-5 py-4 text-white">
              <div className="flex items-center gap-2.5">
                <Trash2 className="h-5 w-5" />
                <h2 className="text-base font-black">
                  {deleteTargets.length === 1
                    ? "Confirmar Eliminación de Producto"
                    : `Confirmar Eliminación (${deleteTargets.length} productos)`}
                </h2>
              </div>
              <button
                type="button"
                disabled={deletingProducts}
                onClick={() => setDeleteTargets(null)}
                className="cursor-pointer rounded-lg p-1 text-rose-100 hover:bg-rose-700 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-4 p-5">
              {deleteError && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-bold text-red-800">
                  {deleteError}
                </div>
              )}

              {deleteTargets.length === 1 ? (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                  <div className="text-xs font-bold uppercase tracking-wide text-slate-500">
                    Producto a eliminar
                  </div>
                  <div className="mt-1 text-base font-black text-slate-950">
                    {deleteTargets[0].name}
                  </div>
                  <div className="mt-0.5 text-xs text-slate-600 tabular-nums">
                    Stock actual: {deleteTargets[0].stock} un. • Venta:{" "}
                    {formatCLP(deleteTargets[0].salePriceGross)}
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                  <div className="text-xs font-extrabold uppercase tracking-wide text-slate-600">
                    Se eliminarán {deleteTargets.length} productos seleccionados:
                  </div>
                  <ul className="mt-2 max-h-36 space-y-1 overflow-y-auto text-xs font-semibold text-slate-800">
                    {deleteTargets.slice(0, 12).map((p) => (
                      <li key={p.id} className="truncate">
                        • {p.name}
                      </li>
                    ))}
                    {deleteTargets.length > 12 && (
                      <li className="font-bold text-slate-500">
                        ... y {deleteTargets.length - 12} productos más
                      </li>
                    )}
                  </ul>
                </div>
              )}

              <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950">
                <strong>Protección contable:</strong> Si un producto ya tiene
                ventas, facturas o movimientos de stock, se marcará como{" "}
                <strong>inactivo</strong> para desaparecer de Caja e Inventario
                sin dañar tu historial de <strong>/ventas</strong>. Si nunca tuvo
                movimientos, se borrará definitivamente.
              </div>

              <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border-2 border-rose-200 bg-rose-50/60 p-3 text-sm font-bold text-rose-950">
                <input
                  type="checkbox"
                  checked={deleteCheckboxChecked}
                  onChange={(e) => setDeleteCheckboxChecked(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-rose-600"
                />
                <span>
                  {deleteTargets.length === 1
                    ? "Sí, confirmo que deseo eliminar este producto"
                    : `Sí, confirmo que deseo eliminar estos ${deleteTargets.length} productos`}
                </span>
              </label>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={deletingProducts}
                  onClick={() => setDeleteTargets(null)}
                  className="cursor-pointer rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={!deleteCheckboxChecked || deletingProducts}
                  onClick={() => void handleConfirmDelete()}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-rose-600 px-5 py-2.5 text-xs font-black text-white shadow-sm hover:bg-rose-700 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-500"
                >
                  {deletingProducts && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  )}
                  Confirmar Eliminación
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 11: Doble-Check Reforzado para Vaciar Inventario Completo */}
      {clearModalOpen && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-[2px]">
          <div className="w-full max-w-lg overflow-hidden rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-red-200 bg-red-700 px-5 py-4 text-white">
              <div className="flex items-center gap-2.5">
                <AlertTriangle className="h-5 w-5" />
                <h2 className="text-base font-black">
                  Vaciar Inventario Completo
                </h2>
              </div>
              <button
                type="button"
                disabled={clearingInventory}
                onClick={() => setClearModalOpen(false)}
                className="cursor-pointer rounded-lg p-1 text-red-100 hover:bg-red-800 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-4 p-5">
              {clearError && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-bold text-red-800">
                  {clearError}
                </div>
              )}

              <div className="rounded-xl border-2 border-red-200 bg-red-50 p-3.5 text-sm text-red-950">
                <div className="font-black">
                  Vas a vaciar {kpis.activeCount}{" "}
                  {kpis.activeCount === 1
                    ? "producto activo"
                    : "productos activos"}{" "}
                  de esta tienda.
                </div>
                <p className="mt-1 text-xs text-red-900">
                  Los productos con ventas o movimientos previos quedarán
                  inactivos (ocultos en Caja e Inventario, preservando tu
                  historial de <strong>/ventas</strong>). Los productos sin
                  historial se borrarán definitivamente de Neon y Dexie.js.
                </p>
              </div>

              <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border-2 border-slate-200 bg-slate-50 p-3 text-sm font-bold text-slate-900">
                <input
                  type="checkbox"
                  checked={clearCheckboxChecked}
                  onChange={(e) => setClearCheckboxChecked(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-red-600"
                />
                <span>
                  Entiendo que se ocultarán/eliminarán todos los productos de
                  esta tienda
                </span>
              </label>

              <div>
                <label className="mb-1.5 block text-xs font-extrabold text-slate-700">
                  Paso 2: Escribe la palabra exacta{" "}
                  <code className="rounded bg-red-100 px-1.5 py-0.5 font-mono text-red-800">
                    VACIAR
                  </code>{" "}
                  para habilitar el botón
                </label>
                <input
                  type="text"
                  autoComplete="off"
                  value={clearWordInput}
                  onChange={(e) => setClearWordInput(e.target.value)}
                  placeholder="Escribe VACIAR"
                  className="w-full rounded-xl border-2 border-slate-300 px-3.5 py-2.5 font-mono text-sm font-black uppercase text-slate-900 focus:border-red-600 focus:outline-none"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={clearingInventory}
                  onClick={() => setClearModalOpen(false)}
                  className="cursor-pointer rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={
                    !clearCheckboxChecked ||
                    clearWordInput.trim() !== "VACIAR" ||
                    clearingInventory
                  }
                  onClick={() => void handleConfirmClearInventory()}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-red-700 px-5 py-2.5 text-xs font-black text-white shadow-sm hover:bg-red-800 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-500"
                >
                  {clearingInventory && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  )}
                  Confirmar Vaciar Inventario
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 9: Nivelación de Precios Desfasados por Familia */}
      <FamilyMismatchModal
        open={familyMismatchModalOpen}
        mismatches={familyMismatches}
        isOnline={isOnline}
        onClose={() => setFamilyMismatchModalOpen(false)}
        onLeveled={(summaryText) => {
          setToast({
            type: "success",
            text: summaryText,
          });
        }}
      />

      {/* MODAL 7: Importar Excel / CSV (eleventa) + Estandarización IA */}
      <ImportCatalogModal
        open={importModalOpen}
        existingProducts={products ?? []}
        onClose={() => setImportModalOpen(false)}
        onImported={(res) => {
          setToast({
            type: "success",
            text: `Importación completada: ${res.createdCount} creados, ${res.updatedCount} actualizados, ${res.skippedCount} omitidos. Catálogo sincronizado en Caja.`,
          });
        }}
      />

      {/* MODAL 8: Ordenar Nombres con IA (Gemini 4 Hydrogen) */}
      <StandardizeNamesModal
        open={standardizeModalOpen}
        allProducts={products ?? []}
        filteredProducts={filteredProducts}
        selectedProducts={selectedProducts}
        onClose={() => setStandardizeModalOpen(false)}
        onSaved={(updatedCount) => {
          setStandardizeModalOpen(false);
          setSelectedIds(new Set());
          setToast({
            type: "success",
            text: `Se estandarizaron ${updatedCount} ${updatedCount === 1 ? "nombre" : "nombres"} en Neon y Dexie.js.`,
          });
        }}
      />

      {/* MODAL 6: Edición Masiva de Precios en Lote */}
      <BulkPriceModal
        open={bulkPriceModalOpen}
        products={selectedProducts}
        onClose={() => setBulkPriceModalOpen(false)}
        onSaved={(updatedCount, summaryLabel) => {
          setBulkPriceModalOpen(false);
          setSelectedIds(new Set());
          setToast({
            type: "success",
            text: `Precios actualizados en lote (${updatedCount} ${updatedCount === 1 ? "producto" : "productos"}: ${summaryLabel}) y sincronizados en Caja.`,
          });
        }}
      />

      {/* MODAL 5: Escáner de código de barras con cámara trasera */}
      <BarcodeCameraScanner
        open={barcodeScannerOpen}
        title="Escanear Código de Barras"
        subtitle="Apunta al código EAN-13 del producto"
        onClose={() => setBarcodeScannerOpen(false)}
        onDetected={(code) => {
          setBarcodeScannerOpen(false);
          setFormBarcode(code);
          if (isOnline) {
            triggerManualOffLookup(code, true);
          }
        }}
      />
    </div>
  );
}
