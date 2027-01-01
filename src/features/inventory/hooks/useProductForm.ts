"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { createProductAction } from "@/actions/inventory";
import { lookupBarcodeProductName } from "@/lib/barcode-lookup";
import {
  breakdownGrossCLP,
  calculateSurchargeOverGrossCost,
  type PricingMode,
} from "@/lib/currency";
import {
  createProductOffline,
  posDb,
  registerStockEntryOffline,
  updateProductOffline,
  type LocalProduct,
} from "@/lib/offline/db";
import { pullCatalogDelta } from "@/lib/offline/sync-engine";
import type { FilterMode, InventoryToast } from "../types";
import { parseIntField } from "../utils/inventory-utils";

interface UseProductFormParams {
  products: LocalProduct[] | undefined;
  filterMode: FilterMode;
  isOnline: boolean;
  isEffectivelyOffline: boolean;
  defaultTargetMarginPercent?: number;
  setToast: (toast: InventoryToast | null) => void;
}

export function useProductForm({
  products,
  filterMode,
  isOnline,
  isEffectivelyOffline,
  defaultTargetMarginPercent = 30,
  setToast,
}: UseProductFormParams) {
  const [productModalOpen, setProductModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<LocalProduct | null>(
    null
  );
  const [formBarcode, setFormBarcode] = useState("");
  const [formName, setFormName] = useState("");
  const [formDepartment, setFormDepartment] = useState("");
  const [formFamilyGroup, setFormFamilyGroup] = useState("");
  const [formCostNet, setFormCostNet] = useState("");
  const [formCostInputMode, setFormCostInputMode] = useState<"net" | "gross">(
    "net"
  );
  const [formAdvancedOpen, setFormAdvancedOpen] = useState(false);
  const [formSalePriceGross, setFormSalePriceGross] = useState("");
  const [formPricingMode, setFormPricingMode] = useState<PricingMode>("margin");
  const [formTargetMarginPercent, setFormTargetMarginPercent] = useState("30");
  const [formStock, setFormStock] = useState("0");
  const [formMinStock, setFormMinStock] = useState("5");
  const [formUnlimitedStock, setFormUnlimitedStock] = useState(false);
  const [formIsBulk, setFormIsBulk] = useState(false);
  const [formIsActive, setFormIsActive] = useState(true);
  const [formMetadata, setFormMetadata] = useState<Record<string, unknown>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [formSaving, setFormSaving] = useState(false);

  const [barcodeScannerOpen, setBarcodeScannerOpen] = useState(false);
  const [offLoading, setOffLoading] = useState(false);
  const [offSuggestedName, setOffSuggestedName] = useState<string | null>(null);
  const offTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const formBarcodeRef = useRef("");

  useEffect(() => {
    formBarcodeRef.current = formBarcode;
  }, [formBarcode]);

  useEffect(() => {
    return () => {
      if (offTimerRef.current) {
        clearTimeout(offTimerRef.current);
      }
    };
  }, []);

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

  const openCreateModal = useCallback(() => {
    setEditingProduct(null);
    setFormBarcode("");
    setFormName("");
    setFormDepartment(filterMode === "perishables" ? "Frutas y Verduras" : "");
    setFormFamilyGroup("");
    setFormCostNet("");
    setFormCostInputMode("net");
    setFormAdvancedOpen(false);
    setFormSalePriceGross("");
    setFormPricingMode("margin");
    setFormTargetMarginPercent(String(defaultTargetMarginPercent));
    setFormStock("0");
    setFormMinStock("5");
    setFormUnlimitedStock(filterMode === "perishables");
    setFormIsBulk(filterMode === "perishables");
    setFormIsActive(true);
    setFormMetadata({});
    setFormError(null);
    setOffLoading(false);
    setOffSuggestedName(null);
    setProductModalOpen(true);
  }, [filterMode, defaultTargetMarginPercent]);

  const openEditModal = useCallback((product: LocalProduct) => {
    setEditingProduct(product);
    setFormBarcode(product.barcode ?? "");
    setFormName(product.name);
    setFormDepartment(product.department ?? "");
    setFormFamilyGroup(product.familyGroup ?? "");
    setFormCostNet(String(product.costNet));
    setFormCostInputMode("net");
    setFormAdvancedOpen(false);
    setFormSalePriceGross(String(product.salePriceGross));
    setFormPricingMode(product.pricingMode ?? "margin");
    setFormTargetMarginPercent(String(product.targetMarginPercent ?? 30));
    setFormStock(String(product.stock));
    setFormMinStock(String(product.minStock));
    setFormUnlimitedStock(Boolean(product.unlimitedStock));
    setFormIsBulk(Boolean(product.isBulk));
    setFormIsActive(product.isActive);
    setFormMetadata(product.metadata ?? {});
    setFormError(null);
    setOffLoading(false);
    setOffSuggestedName(null);
    setProductModalOpen(true);
  }, []);

  const closeProductModal = useCallback(() => {
    setProductModalOpen(false);
  }, []);

  const handleBarcodeScanned = useCallback(
    (code: string) => {
      setBarcodeScannerOpen(false);
      setFormBarcode(code);
      if (isOnline) {
        triggerManualOffLookup(code, true);
      }
    },
    [isOnline, triggerManualOffLookup]
  );

  const handleProductSubmit = useCallback(
    async (e: FormEvent) => {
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
            p.isActive &&
            p.barcode !== null &&
            p.barcode.trim().toLowerCase() === cleanBarcode.toLowerCase() &&
            p.id !== (editingProduct?.id ?? null)
        );
        if (conflictProd) {
          setFormError(`Código ya usado por "${conflictProd.name}"`);
          return;
        }
      }

      const rawCostEntered = parseIntField(formCostNet);
      const costNet =
        formCostInputMode === "gross"
          ? breakdownGrossCLP(rawCostEntered).netAmount
          : rawCostEntered;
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
          const editedStock = formUnlimitedStock ? 0 : parseIntField(formStock);
          if (!shouldUseOffline) {
            try {
              const response = await fetch(
                `/api/products/${editingProduct.id}`,
                {
                  method: "PATCH",
                  headers: { "Content-Type": "application/json" },
                  cache: "no-store",
                  body: JSON.stringify({
                    barcode: cleanBarcode,
                    name: cleanName,
                    department: cleanDepartment,
                    familyGroup: cleanFamilyGroup,
                    costNet,
                    salePriceGross,
                    pricingMode: formPricingMode,
                    targetMarginPercent,
                    stock: editedStock,
                    minStock: formUnlimitedStock ? 0 : minStock,
                    unlimitedStock: formUnlimitedStock,
                    isBulk: formIsBulk,
                    isActive: formIsActive,
                    metadata: formMetadata,
                  }),
                }
              );
              const data = (await response.json().catch(() => null)) as
                | { ok?: boolean; product?: LocalProduct; error?: string }
                | null;

              if (!response.ok || !data?.ok || !data.product) {
                setFormError(data?.error ?? "Error al actualizar producto.");
                return;
              }

              // Persistir de inmediato en Dexie.js local para reflejar en /inventario y /caja al instante
              await posDb.products.put(data.product);
              void pullCatalogDelta();
              setProductModalOpen(false);
              setToast({
                type: "success",
                text: `Producto "${cleanName}" guardado en Neon y sincronizado en Caja.`,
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
              metadata: formMetadata,
            },
          });
          if (!formUnlimitedStock && editedStock !== editingProduct.stock) {
            const delta = editedStock - editingProduct.stock;
            if (delta !== 0) {
              await registerStockEntryOffline({
                productId: editingProduct.id,
                payload: {
                  movementType: "adjustment",
                  quantityDelta: delta,
                  unitCostNet: costNet,
                  note: `Edición de producto offline (${editingProduct.stock} → ${editedStock})`,
                },
              });
            }
          }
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
                metadata: formMetadata,
              });
              if (!res.ok || !res.data) {
                setFormError(res.error ?? "Error al crear producto.");
                return;
              }
              await posDb.products.put(res.data);
              void pullCatalogDelta();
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
            metadata: formMetadata,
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
    },
    [
      formName,
      formBarcode,
      formDepartment,
      formFamilyGroup,
      formCostNet,
      formCostInputMode,
      formSalePriceGross,
      formMinStock,
      formTargetMarginPercent,
      formStock,
      formPricingMode,
      formUnlimitedStock,
      formIsBulk,
      formIsActive,
      formMetadata,
      products,
      editingProduct,
      isEffectivelyOffline,
      setToast,
    ]
  );

  // Vista previa tributaria en vivo dentro del modal de producto
  const rawCostEntered = parseIntField(formCostNet);
  const previewCostNet =
    formCostInputMode === "gross"
      ? breakdownGrossCLP(rawCostEntered).netAmount
      : rawCostEntered;
  const previewSaleGross = parseIntField(formSalePriceGross);
  const previewMargin = calculateSurchargeOverGrossCost(
    previewCostNet,
    previewSaleGross
  );

  const duplicateBarcodeOwner = useMemo(() => {
    const clean = formBarcode.trim().toLowerCase();
    if (!clean) return null;
    return (
      (products ?? []).find(
        (p) =>
          p.isActive &&
          p.barcode !== null &&
          p.barcode.trim().toLowerCase() === clean &&
          p.id !== (editingProduct?.id ?? null)
      ) ?? null
    );
  }, [formBarcode, products, editingProduct]);

  return {
    productModalOpen,
    editingProduct,
    formBarcode,
    setFormBarcode,
    formName,
    setFormName,
    formDepartment,
    setFormDepartment,
    formFamilyGroup,
    setFormFamilyGroup,
    formCostNet,
    setFormCostNet,
    formCostInputMode,
    setFormCostInputMode,
    formAdvancedOpen,
    setFormAdvancedOpen,
    formSalePriceGross,
    setFormSalePriceGross,
    formPricingMode,
    setFormPricingMode,
    formTargetMarginPercent,
    setFormTargetMarginPercent,
    formStock,
    setFormStock,
    formMinStock,
    setFormMinStock,
    formUnlimitedStock,
    setFormUnlimitedStock,
    formIsBulk,
    setFormIsBulk,
    formIsActive,
    setFormIsActive,
    formMetadata,
    setFormMetadata,
    formError,
    formSaving,
    barcodeScannerOpen,
    setBarcodeScannerOpen,
    offLoading,
    offSuggestedName,
    triggerManualOffLookup,
    rawCostEntered,
    previewCostNet,
    previewSaleGross,
    previewMargin,
    duplicateBarcodeOwner,
    openCreateModal,
    openEditModal,
    closeProductModal,
    handleProductSubmit,
    handleBarcodeScanned,
  };
}

export type ProductFormState = ReturnType<typeof useProductForm>;
