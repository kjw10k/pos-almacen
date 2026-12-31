"use client";

import { useCallback, useRef, useState, type FormEvent, type RefObject } from "react";
import { registerStockEntryAction } from "@/actions/inventory";
import {
  posDb,
  registerStockEntryOffline,
  type LocalProduct,
} from "@/lib/offline/db";
import { pullCatalogDelta, type SyncEngineState } from "@/lib/offline/sync-engine";
import type { RestockModalState } from "../types";

interface UsePosQuickRestockParams {
  syncState: SyncEngineState;
  flashFeedback: (type: "success" | "error", text: string) => void;
  searchInputRef: RefObject<HTMLInputElement | null>;
  setSuggestOpen: (open: boolean) => void;
  onRestockApplied: (product: LocalProduct, desiredNextCartQty: number) => void;
}

export function usePosQuickRestock({
  syncState,
  flashFeedback,
  searchInputRef,
  setSuggestOpen,
  onRestockApplied,
}: UsePosQuickRestockParams) {
  const [restockModal, setRestockModal] = useState<RestockModalState | null>(
    null
  );
  const [restockQtyInput, setRestockQtyInput] = useState("");
  const [restockSaving, setRestockSaving] = useState(false);
  const [restockError, setRestockError] = useState<string | null>(null);

  const restockInputRef = useRef<HTMLInputElement>(null);

  const openRestockModal = useCallback(
    (product: LocalProduct, desiredNextCartQty: number) => {
      setRestockModal({ product, desiredNextCartQty });
      setRestockQtyInput("");
      setRestockError(null);
      setSuggestOpen(false);
      setTimeout(() => {
        restockInputRef.current?.focus();
      }, 25);
    },
    [setSuggestOpen]
  );

  const closeRestockModal = useCallback(() => {
    setRestockModal(null);
    searchInputRef.current?.focus();
  }, [searchInputRef]);

  const handleQuickRestockSubmit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      if (!restockModal || restockSaving) return;

      const { product, desiredNextCartQty } = restockModal;
      const digits = restockQtyInput.replace(/[^\d]/g, "");
      const addedQty = digits ? Number.parseInt(digits, 10) : 0;
      const neededMin = Math.max(1, desiredNextCartQty - product.stock);

      if (addedQty <= 0) {
        setRestockError("Ingresa una cantidad mayor a 0.");
        restockInputRef.current?.focus();
        return;
      }
      if (product.stock + addedQty < desiredNextCartQty) {
        setRestockError(
          `Necesitas agregar al menos ${neededMin} ${neededMin === 1 ? "unidad" : "unidades"}.`
        );
        restockInputRef.current?.focus();
        return;
      }

      setRestockSaving(true);
      setRestockError(null);

      try {
        const shouldUseOffline = !syncState.isOnline || product.id < 0;
        let syncedOnline = false;

        if (!shouldUseOffline) {
          try {
            const res = await registerStockEntryAction({
              productId: product.id,
              movementType: "manual_entry",
              quantityDelta: addedQty,
              unitCostNet: null,
              note: "Reposición rápida en Caja",
            });
            if (!res.ok) {
              setRestockError(res.error ?? "No se pudo actualizar el stock.");
              return;
            }
            const nextStock = res.data?.stock ?? product.stock + addedQty;
            await posDb.products.update(product.id, {
              stock: nextStock,
              updatedAt: new Date().toISOString(),
            });
            syncedOnline = true;
            void pullCatalogDelta();
          } catch {
            // Caída de red durante la petición: encolar offline
          }
        }

        if (!syncedOnline) {
          await registerStockEntryOffline({
            productId: product.id,
            payload: {
              movementType: "manual_entry",
              quantityDelta: addedQty,
              unitCostNet: null,
              note: "Reposición rápida en Caja",
            },
          });
        }

        // Sumar automáticamente el producto al carrito de venta
        onRestockApplied(product, desiredNextCartQty);
        setRestockModal(null);
        setRestockQtyInput("");
        flashFeedback(
          "success",
          `+${addedQty} stock · ${product.name} al carrito`
        );
        searchInputRef.current?.focus();
      } catch (err) {
        setRestockError(
          err instanceof Error ? err.message : "No se pudo reponer el stock."
        );
      } finally {
        setRestockSaving(false);
      }
    },
    [
      restockModal,
      restockQtyInput,
      restockSaving,
      syncState.isOnline,
      onRestockApplied,
      flashFeedback,
      searchInputRef,
    ]
  );

  return {
    restockModal,
    setRestockModal,
    restockQtyInput,
    setRestockQtyInput,
    restockSaving,
    restockError,
    setRestockError,
    restockInputRef,
    openRestockModal,
    closeRestockModal,
    handleQuickRestockSubmit,
  };
}
