"use client";

import { useEffect, type RefObject } from "react";
import type { CardType, PaymentMethod } from "@/lib/currency";
import type { LocalProduct, LocalSaleOutbox } from "@/lib/offline/db";
import type { CartLine, RestockModalState } from "../types";

interface UsePosKeyboardShortcutsParams {
  scannerFirst: boolean;
  completedSale: LocalSaleOutbox | null;
  mpPointModalOpen: boolean;
  restockModal: RestockModalState | null;
  bulkModalProduct: LocalProduct | null;
  cart: CartLine[];
  paymentMethod: PaymentMethod;
  parsedCashReceived: number;
  parsedMixedCash: number;
  totalGross: number;
  searchQuery: string;
  lastTouchedProductId: number | null;
  canUseMercadoPagoPoint: boolean;
  canConfirmSale: boolean;
  isSubmitting: boolean;
  submittingRef: RefObject<boolean>;
  searchInputRef: RefObject<HTMLInputElement | null>;
  cashInputRef: RefObject<HTMLInputElement | null>;
  mixedCashInputRef: RefObject<HTMLInputElement | null>;
  setRestockModal: (state: RestockModalState | null) => void;
  setBulkModalProduct: (product: LocalProduct | null) => void;
  setSearchQuery: (query: string) => void;
  startMercadoPagoPointCharge: () => void;
  handleConfirmSale: (
    overrideCardType?: CardType | null,
    mpReceiptIssued?: boolean
  ) => Promise<void>;
  handleCloseCompletedSaleModal: () => void;
  updateCartQuantity: (productId: number, nextQuantity: number) => void;
}

/**
 * Atajos de teclado de caja rápida: F1 (buscar), F2 (cobrar), +, -, Escape y Enter (post-venta).
 */
export function usePosKeyboardShortcuts({
  scannerFirst,
  completedSale,
  mpPointModalOpen,
  restockModal,
  bulkModalProduct,
  cart,
  paymentMethod,
  parsedCashReceived,
  parsedMixedCash,
  totalGross,
  searchQuery,
  lastTouchedProductId,
  canUseMercadoPagoPoint,
  canConfirmSale,
  isSubmitting,
  submittingRef,
  searchInputRef,
  cashInputRef,
  mixedCashInputRef,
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

      if (scannerFirst && e.key === "F1") {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }

      if (e.key === "F2") {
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
        const targetId =
          lastTouchedProductId ?? cart[cart.length - 1]?.productId ?? null;
        if (targetId !== null) {
          const line = cart.find((l) => l.productId === targetId);
          if (line) {
            e.preventDefault();
            updateCartQuantity(
              targetId,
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
    restockModal,
    bulkModalProduct,
    cart,
    paymentMethod,
    parsedCashReceived,
    parsedMixedCash,
    totalGross,
    searchQuery,
    lastTouchedProductId,
    canUseMercadoPagoPoint,
    canConfirmSale,
    isSubmitting,
    submittingRef,
    searchInputRef,
    cashInputRef,
    mixedCashInputRef,
    setRestockModal,
    setBulkModalProduct,
    setSearchQuery,
    startMercadoPagoPointCharge,
    handleConfirmSale,
    handleCloseCompletedSaleModal,
    updateCartQuantity,
  ]);
}
