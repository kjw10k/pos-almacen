"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { breakdownGrossCLP, formatCLP } from "@/lib/currency";
import {
  clearDraftCartStorage,
  getActiveLocalStoreId,
  posDb,
  type LocalProduct,
  type LocalStoreInfo,
} from "@/lib/offline/db";
import type { CartLine } from "../types";
import {
  formatWeightKg,
  getCartLineTotal,
  readDraftCartFromStorage,
  writeDraftCartToStorage,
} from "../utils/cart-utils";

interface UsePosCartParams {
  activeStore: LocalStoreInfo | undefined;
  productsById: Map<number, LocalProduct>;
  flashFeedback: (type: "success" | "error", text: string) => void;
  searchInputRef: RefObject<HTMLInputElement | null>;
  setSuggestOpen: (open: boolean) => void;
  onRequestRestock: (product: LocalProduct, desiredNextCartQty: number) => void;
}

export function usePosCart({
  activeStore,
  productsById,
  flashFeedback,
  searchInputRef,
  setSuggestOpen,
  onRequestRestock,
}: UsePosCartParams) {
  const [cart, setCart] = useState<CartLine[]>([]);
  const [lastTouchedProductId, setLastTouchedProductId] = useState<
    number | null
  >(null);
  const [draftStoreId, setDraftStoreId] = useState<string | null>(null);
  const [bulkModalProduct, setBulkModalProduct] = useState<LocalProduct | null>(
    null
  );
  const [bulkInputMode, setBulkInputMode] = useState<"weight" | "amount">(
    "amount"
  );
  const [bulkWeightInput, setBulkWeightInput] = useState("");
  const [bulkAmountInput, setBulkAmountInput] = useState("");

  const bulkInputRef = useRef<HTMLInputElement>(null);
  const hasHydratedCart = useRef(false);
  const hydratedStoreIdRef = useRef<string | null>(null);
  const onRequestRestockRef = useRef(onRequestRestock);
  onRequestRestockRef.current = onRequestRestock;

  // Hidratar carrito borrador aislado por tienda sin sobrescribir en el primer render vacío
  useEffect(() => {
    const resolvedStoreId =
      getActiveLocalStoreId() ??
      posDb.boundStoreId ??
      (activeStore && activeStore.id && activeStore.id !== "default"
        ? activeStore.id
        : null);
    if (!resolvedStoreId) return;

    if (draftStoreId !== resolvedStoreId) {
      setDraftStoreId(resolvedStoreId);
    }

    if (
      hasHydratedCart.current &&
      hydratedStoreIdRef.current === resolvedStoreId
    ) {
      return;
    }

    const isStoreSwitch =
      hydratedStoreIdRef.current !== null &&
      hydratedStoreIdRef.current !== resolvedStoreId;
    const restoredCart = readDraftCartFromStorage(resolvedStoreId);
    hydratedStoreIdRef.current = resolvedStoreId;
    hasHydratedCart.current = true;
    if (isStoreSwitch) {
      setCart(restoredCart);
    } else if (restoredCart.length > 0) {
      setCart((prev) => (prev.length > 0 ? prev : restoredCart));
    }
  }, [activeStore, draftStoreId]);

  // Persistir carrito borrador en localStorage tras completar hidratación
  useEffect(() => {
    if (!hasHydratedCart.current || !draftStoreId) return;
    if (hydratedStoreIdRef.current !== draftStoreId) return;
    writeDraftCartToStorage(draftStoreId, cart);
  }, [draftStoreId, cart]);

  const cartQtyByProduct = useMemo(() => {
    const map = new Map<number, number>();
    for (const line of cart) {
      map.set(line.productId, line.quantity);
    }
    return map;
  }, [cart]);

  // Totales CLP + desglose exacto IVA 19%
  const totalGross = useMemo(
    () => cart.reduce((sum, line) => sum + getCartLineTotal(line), 0),
    [cart]
  );

  const taxBreakdown = useMemo(
    () => breakdownGrossCLP(totalGross),
    [totalGross]
  );

  const hasInvalidCartLine = useMemo(() => {
    return cart.some((line) => {
      if (!Number.isFinite(line.quantity) || line.quantity <= 0) return true;
      if (!line.isBulk && !Number.isInteger(line.quantity)) return true;
      const prod = productsById.get(line.productId);
      if (!prod || !prod.isActive) return true;
      if (!prod.unlimitedStock) {
        const required = line.isBulk ? Math.ceil(line.quantity) : line.quantity;
        if (required > prod.stock) return true;
      }
      if (!Number.isInteger(line.unitPriceGross) || line.unitPriceGross <= 0) {
        return true;
      }
      if (getCartLineTotal(line) <= 0) return true;
      return false;
    });
  }, [cart, productsById]);

  const openBulkWeightModal = useCallback(
    (product: LocalProduct, existingLine?: CartLine) => {
      setBulkModalProduct(product);
      if (existingLine) {
        setBulkInputMode(
          existingLine.lineTotalGrossOverride ? "amount" : "weight"
        );
        setBulkWeightInput(String(existingLine.quantity));
        setBulkAmountInput(String(getCartLineTotal(existingLine)));
      } else {
        setBulkInputMode("amount");
        setBulkWeightInput("");
        setBulkAmountInput("");
      }
      setSuggestOpen(false);
      setTimeout(() => {
        bulkInputRef.current?.focus();
        bulkInputRef.current?.select();
      }, 25);
    },
    [setSuggestOpen]
  );

  const closeBulkWeightModal = useCallback(() => {
    setBulkModalProduct(null);
    searchInputRef.current?.focus();
  }, [searchInputRef]);

  const confirmBulkProductToCart = useCallback(
    (product: LocalProduct, weightKg: number, exactAmountOverride?: number) => {
      const cleanKg = Math.round(weightKg * 1000) / 1000;
      if (!Number.isFinite(cleanKg) || cleanKg <= 0) {
        flashFeedback(
          "error",
          "Ingresa un peso en kg o monto en pesos mayor a 0."
        );
        return;
      }

      if (!product.unlimitedStock && Math.ceil(cleanKg) > product.stock) {
        flashFeedback(
          "error",
          `Stock insuficiente para "${product.name}" (${product.stock} kg disponibles).`
        );
        return;
      }

      const lineTotal =
        exactAmountOverride && exactAmountOverride > 0
          ? exactAmountOverride
          : Math.round(product.salePriceGross * cleanKg);

      if (lineTotal <= 0) {
        flashFeedback("error", "El monto a cobrar debe ser al menos $1 CLP.");
        return;
      }

      setCart((prev) => {
        const exists = prev.find((l) => l.productId === product.id);
        const nextLine: CartLine = {
          productId: product.id,
          name: product.name,
          barcode: product.barcode,
          unitPriceGross: product.salePriceGross,
          quantity: cleanKg,
          isBulk: true,
          unlimitedStock: Boolean(product.unlimitedStock),
          lineTotalGrossOverride: exactAmountOverride,
        };
        if (exists) {
          return prev.map((l) => (l.productId === product.id ? nextLine : l));
        }
        return [...prev, nextLine];
      });

      setLastTouchedProductId(product.id);
      setBulkModalProduct(null);
      flashFeedback(
        "success",
        `${formatWeightKg(cleanKg)} kg ${product.name} (${formatCLP(lineTotal)})`
      );
      searchInputRef.current?.focus();
    },
    [flashFeedback, searchInputRef]
  );

  const addProductToCart = useCallback(
    (product: LocalProduct) => {
      const isUnlimited = Boolean(product.unlimitedStock);
      const isBulk = Boolean(product.isBulk);

      if (isBulk) {
        const existing = cart.find((l) => l.productId === product.id);
        openBulkWeightModal(product, existing);
        return;
      }

      const currentQty = cartQtyByProduct.get(product.id) ?? 0;
      if (
        !isUnlimited &&
        (product.stock <= 0 || currentQty + 1 > product.stock)
      ) {
        onRequestRestockRef.current(product, currentQty + 1);
        return;
      }

      setCart((prev) => {
        const exists = prev.find((l) => l.productId === product.id);
        if (exists) {
          return prev.map((l) =>
            l.productId === product.id
              ? {
                  ...l,
                  name: product.name,
                  unitPriceGross: product.salePriceGross,
                  unlimitedStock: isUnlimited,
                  isBulk: false,
                  quantity: l.quantity + 1,
                }
              : l
          );
        }
        return [
          ...prev,
          {
            productId: product.id,
            name: product.name,
            barcode: product.barcode,
            unitPriceGross: product.salePriceGross,
            quantity: 1,
            isBulk: false,
            unlimitedStock: isUnlimited,
          },
        ];
      });

      setLastTouchedProductId(product.id);
      setSuggestOpen(false);
      flashFeedback(
        "success",
        `+1 ${product.name} (${formatCLP(product.salePriceGross)})`
      );
      searchInputRef.current?.focus();
    },
    [
      cart,
      cartQtyByProduct,
      flashFeedback,
      openBulkWeightModal,
      setSuggestOpen,
      searchInputRef,
    ]
  );

  const updateCartQuantity = useCallback(
    (productId: number, nextQuantity: number) => {
      const product = productsById.get(productId);
      const isBulk = Boolean(product?.isBulk);
      const isUnlimited = Boolean(product?.unlimitedStock);
      const maxStock = product?.stock ?? 0;

      if (!Number.isFinite(nextQuantity)) return;

      if (!isBulk && !Number.isInteger(nextQuantity)) {
        flashFeedback("error", "Solo cantidades enteras para este producto.");
        return;
      }

      if (nextQuantity <= 0) {
        setCart((prev) => prev.filter((l) => l.productId !== productId));
        return;
      }

      const normalizedQty = isBulk
        ? Math.round(nextQuantity * 1000) / 1000
        : nextQuantity;

      if (!isUnlimited) {
        const required = isBulk ? Math.ceil(normalizedQty) : normalizedQty;
        if (required > maxStock) {
          if (product && !isBulk) {
            onRequestRestockRef.current(product, normalizedQty);
          } else {
            flashFeedback(
              "error",
              `Stock máximo: ${maxStock} ${isBulk ? "kg" : "un."}.`
            );
          }
          return;
        }
      }

      setCart((prev) =>
        prev.map((l) =>
          l.productId === productId
            ? {
                ...l,
                quantity: normalizedQty,
                lineTotalGrossOverride: undefined,
              }
            : l
        )
      );
      setLastTouchedProductId(productId);
    },
    [productsById, flashFeedback]
  );

  const removeCartLine = useCallback(
    (productId: number) => {
      setCart((prev) => prev.filter((l) => l.productId !== productId));
      searchInputRef.current?.focus();
    },
    [searchInputRef]
  );

  const applyRestockedLine = useCallback(
    (product: LocalProduct, desiredNextCartQty: number) => {
      setCart((prev) => {
        const exists = prev.find((l) => l.productId === product.id);
        if (exists) {
          return prev.map((l) =>
            l.productId === product.id
              ? {
                  ...l,
                  name: product.name,
                  unitPriceGross: product.salePriceGross,
                  quantity: desiredNextCartQty,
                  lineTotalGrossOverride: undefined,
                }
              : l
          );
        }
        return [
          ...prev,
          {
            productId: product.id,
            name: product.name,
            barcode: product.barcode,
            unitPriceGross: product.salePriceGross,
            quantity: desiredNextCartQty,
            isBulk: false,
            unlimitedStock: false,
          },
        ];
      });
      setLastTouchedProductId(product.id);
    },
    []
  );

  const clearCart = useCallback(() => {
    clearDraftCartStorage(draftStoreId);
    setCart([]);
    setLastTouchedProductId(null);
  }, [draftStoreId]);

  const resetCartAfterSale = useCallback(
    (fallbackStoreId?: string) => {
      clearDraftCartStorage(draftStoreId ?? fallbackStoreId);
      setCart([]);
      setLastTouchedProductId(null);
    },
    [draftStoreId]
  );

  const cartItemsCount = cart.length;
  const cartUnits = cart.reduce(
    (sum, l) => sum + (l.isBulk ? 1 : l.quantity),
    0
  );

  return {
    cart,
    lastTouchedProductId,
    draftStoreId,
    cartQtyByProduct,
    totalGross,
    taxBreakdown,
    hasInvalidCartLine,
    cartItemsCount,
    cartUnits,
    bulkModalProduct,
    setBulkModalProduct,
    bulkInputMode,
    setBulkInputMode,
    bulkWeightInput,
    setBulkWeightInput,
    bulkAmountInput,
    setBulkAmountInput,
    bulkInputRef,
    openBulkWeightModal,
    closeBulkWeightModal,
    confirmBulkProductToCart,
    addProductToCart,
    updateCartQuantity,
    removeCartLine,
    applyRestockedLine,
    clearCart,
    resetCartAfterSale,
  };
}
