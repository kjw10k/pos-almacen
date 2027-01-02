"use client";

import { useEffect, type RefObject } from "react";
import type { CardType, PaymentMethod } from "@/lib/currency";
import type { LocalProduct, LocalSaleOutbox } from "@/lib/offline/db";
import type { CartLine, RestockModalState } from "../types";

interface UsePosKeyboardShortcutsParams {
  scannerFirst: boolean;
  completedSale: LocalSaleOutbox | null;
  mpPointModalOpen: boolean;
  commonProductsEnabled: boolean;
  commonModalOpen: boolean;
  cashMovementsEnabled: boolean;
  cashMovementModalOpen: boolean;
  restockModal: RestockModalState | null;
  bulkModalProduct: LocalProduct | null;
  cart: CartLine[];
  paymentMethod: PaymentMethod;
  parsedCashReceived: number;
  parsedMixedCash: number;
  totalGross: number;
  searchQuery: string;
  lastTouchedLineKey: string | null;
  canUseMercadoPagoPoint: boolean;
  canConfirmSale: boolean;
  isSubmitting: boolean;
  submittingRef: RefObject<boolean>;
  searchInputRef: RefObject<HTMLInputElement | null>;
  cashInputRef: RefObject<HTMLInputElement | null>;
  mixedCashInputRef: RefObject<HTMLInputElement | null>;
  openCommonProductModal: () => void;
  closeCommonProductModal: () => void;
  openCashMovementModal: () => void;
  closeCashMovementModal: () => void;
  setRestockModal: (state: RestockModalState | null) => void;
  setBulkModalProduct: (product: LocalProduct | null) => void;
  setSearchQuery: (query: string) => void;
  startMercadoPagoPointCharge: () => void;
  handleConfirmSale: (
    overrideCardType?: CardType | null,
    mpReceiptIssued?: boolean
  ) => Promise<void>;
  handleCloseCompletedSaleModal: () => void;
  updateCartQuantity: (lineKey: string, nextQuantity: number) => void;
}

/**
 * Atajos de teclado de caja rápida: F1 (buscar), F2 (producto común), F3 (entrada/salida efectivo), F4 (cobrar), +, -, Escape y Enter (post-venta).
 * F12 queda libre.
 */
export function usePosKeyboardShortcuts({
  scannerFirst,
  completedSale,
  mpPointModalOpen,
  commonProductsEnabled,
  commonModalOpen,
  cashMovementsEnabled,
  cashMovementModalOpen,
  restockModal,
  bulkModalProduct,
  cart,
  paymentMethod,
  parsedCashReceived,
  parsedMixedCash,
  totalGross,
  searchQuery,
  lastTouchedLineKey,
  canUseMercadoPagoPoint,
  canConfirmSale,
  isSubmitting,
  submittingRef,
  searchInputRef,
  cashInputRef,
  mixedCashInputRef,
  openCommonProductModal,
  closeCommonProductModal,
  openCashMovementModal,
  closeCashMovementModal,
  setRestockModal,
  setBulkModalProduct,
  setSearchQuery,
  startMercadoPagoPointCharge,
  handleConfirmSale,
  handleCloseCompletedSaleModal,
  updateCartQuantity,
}: UsePosKeyboardShortcutsParams): void {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (completedSale) {
        if (e.key === "Enter" || e.key === "Escape") {
          e.preventDefault();
          handleCloseCompletedSaleModal();
        }
        return;
      }

      if (mpPointModalOpen) {
        return;
      }

      if (commonModalOpen) {
        if (e.key === "Escape") {
          e.preventDefault();
          closeCommonProductModal();
        }
        return;
      }

      if (cashMovementModalOpen) {
        if (e.key === "Escape") {
          e.preventDefault();
          closeCashMovementModal();
        }
        return;
      }

      if (restockModal) {
        if (e.key === "Escape") {
          e.preventDefault();
          setRestockModal(null);
          searchInputRef.current?.focus();
        }
        return;
      }

      if (bulkModalProduct) {
        if (e.key === "Escape") {
          e.preventDefault();
          setBulkModalProduct(null);
          searchInputRef.current?.focus();
        }
        return;
      }

      if (
        scannerFirst &&
        !e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        e.key === "F1"
      ) {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }

      if (
        commonProductsEnabled &&
        !e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        e.key === "F2"
      ) {
        e.preventDefault();
        openCommonProductModal();
        return;
      }

      if (
        cashMovementsEnabled &&
        !e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        e.key === "F3"
      ) {
        e.preventDefault();
        openCashMovementModal();
        return;
      }

      if (!e.altKey && !e.ctrlKey && !e.metaKey && e.key === "F4") {
        e.preventDefault();
        if (e.repeat || submittingRef.current || isSubmitting) return;
        if (cart.length === 0 || totalGross <= 0) return;
        if (paymentMethod === "cash" && parsedCashReceived < totalGross) {
          cashInputRef.current?.focus();
          cashInputRef.current?.select();
        } else if (
          paymentMethod === "mixed" &&
          (parsedMixedCash <= 0 || parsedMixedCash >= totalGross)
        ) {
          mixedCashInputRef.current?.focus();
          mixedCashInputRef.current?.select();
        } else if (canUseMercadoPagoPoint && canConfirmSale) {
          startMercadoPagoPointCharge();
        } else {
          void handleConfirmSale();
        }
        return;
      }

      if (e.key === "Escape" && searchQuery) {
        e.preventDefault();
        setSearchQuery("");
        searchInputRef.current?.focus();
        return;
      }

      // Teclas + / - para ajustar la última línea cuando no se está escribiendo texto
      const activeEl = document.activeElement;
      const isCashInputFocused =
        activeEl === cashInputRef.current ||
        activeEl === mixedCashInputRef.current;
      const isSearchWithText =
        activeEl === searchInputRef.current && searchQuery.length > 0;

      if (
        !isCashInputFocused &&
        !isSearchWithText &&
        (e.key === "+" || e.key === "-")
      ) {
        const targetKey =
          lastTouchedLineKey ?? cart[cart.length - 1]?.lineKey ?? null;
        if (targetKey !== null) {
          const line = cart.find((l) => l.lineKey === targetKey);
          if (line) {
            e.preventDefault();
            updateCartQuantity(
              targetKey,
              e.key === "+" ? line.quantity + 1 : line.quantity - 1
            );
          }
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    scannerFirst,
    completedSale,
    mpPointModalOpen,
    commonProductsEnabled,
    commonModalOpen,
    cashMovementsEnabled,
    cashMovementModalOpen,
    restockModal,
    bulkModalProduct,
    cart,
    paymentMethod,
    parsedCashReceived,
    parsedMixedCash,
    totalGross,
    searchQuery,
    lastTouchedLineKey,
    canUseMercadoPagoPoint,
    canConfirmSale,
    isSubmitting,
    submittingRef,
    searchInputRef,
    cashInputRef,
    mixedCashInputRef,
    openCommonProductModal,
    closeCommonProductModal,
    openCashMovementModal,
    closeCashMovementModal,
    setRestockModal,
    setBulkModalProduct,
    setSearchQuery,
    startMercadoPagoPointCharge,
    handleConfirmSale,
    handleCloseCompletedSaleModal,
    updateCartQuantity,
  ]);
}
