"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  resolveStoreConfig,
  type ResolvedStoreConfig,
} from "@/config/verticals";
import {
  getContrastTextForHex,
  normalizeHexColor,
} from "@/lib/logo-resize";
import { formatCLP } from "@/lib/currency";
import {
  getLocalStoreConfig,
  recordCashMovementOffline,
  recordDepositReturnOffline,
  type LocalProduct,
} from "@/lib/offline/db";
import {
  INITIAL_SYNC_ENGINE_STATE,
  runSyncCycle,
  subscribeSyncEngine,
  type SyncEngineState,
} from "@/lib/offline/sync-engine";
import { DEFAULT_STORE_INFO } from "@/lib/thermal-ticket";
import { useMercadoPagoPoint } from "./useMercadoPagoPoint";
import { usePosCart } from "./usePosCart";
import { usePosCatalogSearch } from "./usePosCatalogSearch";
import { usePosCheckout } from "./usePosCheckout";
import { usePosKeyboardShortcuts } from "./usePosKeyboardShortcuts";
import { usePosQuickRestock } from "./usePosQuickRestock";

interface UsePosEngineOptions {
  scannerFirst: boolean;
  storeConfig?: ResolvedStoreConfig;
}

export function usePosEngine({
  scannerFirst,
  storeConfig: providedStoreConfig,
}: UsePosEngineOptions) {
  const [syncState, setSyncState] = useState<SyncEngineState>(
    INITIAL_SYNC_ENGINE_STATE
  );
  const [cashMovementModalOpen, setCashMovementModalOpen] = useState(false);

  useEffect(() => {
    return subscribeSyncEngine(setSyncState);
  }, []);

  const activeStore = useLiveQuery(async () => {
    const cfg = await getLocalStoreConfig();
    return cfg ?? DEFAULT_STORE_INFO;
  }, []);

  const resolvedStore = activeStore ?? DEFAULT_STORE_INFO;
  const storeConfig =
    providedStoreConfig ??
    resolvedStore.storeConfig ??
    resolveStoreConfig(resolvedStore);
  const brandColor = normalizeHexColor(storeConfig.theme.primaryColor);
  const brandContrast = getContrastTextForHex(brandColor);

  // Refs puente para evitar dependencias circulares entre catálogo, carrito y reposición
  const addProductToCartRef = useRef<(product: LocalProduct) => void>(() => {});
  const openRestockModalRef = useRef<
    (product: LocalProduct, desiredNextCartQty: number) => void
  >(() => {});

  const handleSelectProductFromSearch = useCallback((product: LocalProduct) => {
    addProductToCartRef.current(product);
  }, []);

  const handleRequestRestock = useCallback(
    (product: LocalProduct, desiredNextCartQty: number) => {
      openRestockModalRef.current(product, desiredNextCartQty);
    },
    []
  );

  const catalog = usePosCatalogSearch({
    onSelectProduct: handleSelectProductFromSearch,
  });

  const cart = usePosCart({
    activeStore,
    productsById: catalog.productsById,
    flashFeedback: catalog.flashFeedback,
    searchInputRef: catalog.searchInputRef,
    setSuggestOpen: catalog.setSuggestOpen,
    onRequestRestock: handleRequestRestock,
  });

  addProductToCartRef.current = cart.addProductToCart;

  const restock = usePosQuickRestock({
    syncState,
    flashFeedback: catalog.flashFeedback,
    searchInputRef: catalog.searchInputRef,
    setSuggestOpen: catalog.setSuggestOpen,
    onRestockApplied: cart.applyRestockedLine,
  });

  openRestockModalRef.current = restock.openRestockModal;

  const { resetCartAfterSale } = cart;
  const { setSearchQuery } = catalog;

  const handleSaleCompleted = useCallback(
    (savedStoreId: string) => {
      resetCartAfterSale(savedStoreId);
      setSearchQuery("");
    },
    [resetCartAfterSale, setSearchQuery]
  );

  const checkout = usePosCheckout({
    cart: cart.cart,
    productsById: catalog.productsById,
    totalGross: cart.totalGross,
    hasInvalidCartLine: cart.hasInvalidCartLine,
    resolvedStore,
    syncState,
    flashFeedback: catalog.flashFeedback,
    searchInputRef: catalog.searchInputRef,
    onSaleCompleted: handleSaleCompleted,
  });

  const point = useMercadoPagoPoint({
    enabled: storeConfig.features.mercadoPagoPoint,
    resolvedStore,
    syncState,
    paymentMethod: checkout.paymentMethod,
    totalGross: cart.totalGross,
    mixedCardRemaining: checkout.mixedCardRemaining,
    canConfirmSale: checkout.canConfirmSale,
    flashFeedback: catalog.flashFeedback,
    searchInputRef: catalog.searchInputRef,
  });

  // Si el módulo Fiados se desactiva mientras estaba seleccionado, volver a Efectivo
  const { paymentMethod: currentPaymentMethod, selectPaymentMethod } = checkout;
  useEffect(() => {
    if (!storeConfig.features.fiados && currentPaymentMethod === "credit") {
      selectPaymentMethod("cash");
    }
  }, [storeConfig.features.fiados, currentPaymentMethod, selectPaymentMethod]);

  // Si el módulo Producto Común se desactiva mientras el modal está abierto, cerrarlo
  const { commonModalOpen, closeCommonProductModal } = cart;
  useEffect(() => {
    if (!storeConfig.features.commonProducts && commonModalOpen) {
      closeCommonProductModal();
    }
  }, [
    storeConfig.features.commonProducts,
    commonModalOpen,
    closeCommonProductModal,
  ]);

  const openCashMovementModal = useCallback(() => {
    catalog.setSuggestOpen(false);
    setCashMovementModalOpen(true);
  }, [catalog]);

  const closeCashMovementModal = useCallback(() => {
    setCashMovementModalOpen(false);
    catalog.searchInputRef.current?.focus();
  }, [catalog.searchInputRef]);

  useEffect(() => {
    if (!storeConfig.features.cashMovements && cashMovementModalOpen) {
      setCashMovementModalOpen(false);
    }
  }, [storeConfig.features.cashMovements, cashMovementModalOpen]);

  usePosKeyboardShortcuts({
    scannerFirst,
    completedSale: checkout.completedSale,
    mpPointModalOpen: point.mpPointModalOpen,
    commonProductsEnabled: storeConfig.features.commonProducts,
    commonModalOpen: cart.commonModalOpen,
    cashMovementsEnabled: storeConfig.features.cashMovements,
    cashMovementModalOpen,
    restockModal: restock.restockModal,
    bulkModalProduct: cart.bulkModalProduct,
    cart: cart.cart,
    paymentMethod: checkout.paymentMethod,
    parsedCashReceived: checkout.parsedCashReceived,
    parsedMixedCash: checkout.parsedMixedCash,
    totalGross: cart.totalGross,
    searchQuery: catalog.searchQuery,
    lastTouchedLineKey: cart.lastTouchedLineKey,
    canUseMercadoPagoPoint: point.canUseMercadoPagoPoint,
    canConfirmSale: checkout.canConfirmSale,
    isSubmitting: checkout.isSubmitting,
    submittingRef: checkout.submittingRef,
    searchInputRef: catalog.searchInputRef,
    cashInputRef: checkout.cashInputRef,
    mixedCashInputRef: checkout.mixedCashInputRef,
    openCommonProductModal: cart.openCommonProductModal,
    closeCommonProductModal: cart.closeCommonProductModal,
    openCashMovementModal,
    closeCashMovementModal,
    setRestockModal: restock.setRestockModal,
    setBulkModalProduct: cart.setBulkModalProduct,
    setSearchQuery: catalog.setSearchQuery,
    startMercadoPagoPointCharge: point.startMercadoPagoPointCharge,
    handleConfirmSale: checkout.handleConfirmSale,
    handleCloseCompletedSaleModal: checkout.handleCloseCompletedSaleModal,
    updateCartQuantity: cart.updateCartQuantity,
  });

  const handleReturnDeposit = useCallback(
    async (input: {
      description: string;
      unitAmount: number;
      quantity: number;
    }) => {
      if (!storeConfig.features.commonProducts) return;
      try {
        const saved = await recordDepositReturnOffline(input);
        cart.closeCommonProductModal();
        catalog.flashFeedback(
          "success",
          `Devolución registrada: -${formatCLP(saved.amount)} (${saved.description})`
        );
        if (syncState.isOnline) {
          void runSyncCycle();
        }
      } catch (err) {
        catalog.flashFeedback(
          "error",
          err instanceof Error
            ? err.message
            : "No fue posible registrar la devolución de garantía."
        );
      }
    },
    [cart, catalog, storeConfig.features.commonProducts, syncState.isOnline]
  );

  const handleRecordCashMovement = useCallback(
    async (input: {
      movementType: "cash_in" | "cash_out";
      description: string;
      amount: number;
    }) => {
      if (!storeConfig.features.cashMovements) return;
      try {
        const saved = await recordCashMovementOffline(input);
        closeCashMovementModal();
        const sign = saved.movementType === "cash_in" ? "+" : "-";
        const label =
          saved.movementType === "cash_in"
            ? "Entrada de caja"
            : "Salida de caja";
        catalog.flashFeedback(
          "success",
          `${label}: ${sign}${formatCLP(saved.amount)} (${saved.description})`
        );
        if (syncState.isOnline) {
          void runSyncCycle();
        }
      } catch (err) {
        catalog.flashFeedback(
          "error",
          err instanceof Error
            ? err.message
            : "No fue posible registrar el movimiento de efectivo."
        );
      }
    },
    [
      catalog,
      closeCashMovementModal,
      storeConfig.features.cashMovements,
      syncState.isOnline,
    ]
  );

  return {
    syncState,
    resolvedStore,
    storeConfig,
    brandColor,
    brandContrast,
    catalog,
    cart,
    restock,
    checkout,
    point,
    cashMovementModalOpen,
    openCashMovementModal,
    closeCashMovementModal,
    handleReturnDeposit,
    handleRecordCashMovement,
  };
}

export type PosEngine = ReturnType<typeof usePosEngine>;
