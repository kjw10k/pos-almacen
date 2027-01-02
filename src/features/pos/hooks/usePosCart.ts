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
import {
  MAX_COMMON_ITEM_PRICE_CLP,
  MAX_COMMON_ITEM_QTY,
} from "@/lib/sale-item-types";
import { generateUUID } from "@/lib/uuid";
import type { CommonProductConfirmInput } from "../components/CommonProductModal";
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
  const [lastTouchedLineKey, setLastTouchedLineKey] = useState<string | null>(
    null
  );
  const [commonModalOpen, setCommonModalOpen] = useState(false);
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
      if (line.productId !== null) {
        map.set(line.productId, line.quantity);
      }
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
      if (!Number.isInteger(line.unitPriceGross) || line.unitPriceGross <= 0) {
        return true;
      }
      if (getCartLineTotal(line) <= 0) return true;
      if (line.productId === null) {
        return line.name.trim().length === 0;
      }
      const prod = productsById.get(line.productId);
      if (!prod || !prod.isActive) return true;
      if (!prod.unlimitedStock) {
        const required = line.isBulk ? Math.ceil(line.quantity) : line.quantity;
        if (required > prod.stock) return true;
      }
      return false;
    });
  }, [cart, productsById]);

  const openCommonProductModal = useCallback(() => {
    setSuggestOpen(false);
    setCommonModalOpen(true);
  }, [setSuggestOpen]);

  const closeCommonProductModal = useCallback(() => {
    setCommonModalOpen(false);
    searchInputRef.current?.focus();
  }, [searchInputRef]);

  const addCommonProductToCart = useCallback(
    (input: CommonProductConfirmInput) => {
      const cleanName = input.name.trim().slice(0, 120);
      const cleanPrice = Math.round(input.unitPriceGross);
      const cleanQty = Math.round(input.quantity);

      if (!cleanName) {
        flashFeedback("error", "Ingresa un nombre o descripción.");
        return;
      }
      if (
        !Number.isInteger(cleanPrice) ||
        cleanPrice < 1 ||
        cleanPrice > MAX_COMMON_ITEM_PRICE_CLP
      ) {
        flashFeedback(
          "error",
          `El precio debe estar entre $1 y ${formatCLP(MAX_COMMON_ITEM_PRICE_CLP)}.`
        );
        return;
      }
      if (
        !Number.isInteger(cleanQty) ||
        cleanQty < 1 ||
        cleanQty > MAX_COMMON_ITEM_QTY
      ) {
        flashFeedback(
          "error",
          `La cantidad debe ser un entero entre 1 y ${MAX_COMMON_ITEM_QTY.toLocaleString("es-CL")}.`
        );
        return;
      }
      if (cleanPrice * cleanQty > MAX_COMMON_ITEM_PRICE_CLP) {
        flashFeedback(
          "error",
          `El subtotal máximo por línea es ${formatCLP(MAX_COMMON_ITEM_PRICE_CLP)}.`
        );
        return;
      }

      const lineKey = `common:${generateUUID()}`;
      setCart((prev) => [
        ...prev,
        {
          lineKey,
          productId: null,
          itemType: input.itemType,
          name: cleanName,
          barcode: null,
          unitPriceGross: cleanPrice,
          unitCostNet:
            input.itemType === "AD_HOC" ? input.unitCostNet : null,
          quantity: cleanQty,
          isBulk: false,
          unlimitedStock: true,
          isCommon: true,
        },
      ]);
      setLastTouchedLineKey(lineKey);
      setCommonModalOpen(false);
      flashFeedback(
        "success",
        `+${cleanQty} ${cleanName} (${formatCLP(cleanPrice * cleanQty)})`
      );
      searchInputRef.current?.focus();
    },
    [flashFeedback, searchInputRef]
  );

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

      const lineKey = `prod:${product.id}`;
      setCart((prev) => {
        const exists = prev.find((l) => l.lineKey === lineKey);
        const nextLine: CartLine = {
          lineKey,
          productId: product.id,
          name: product.name,
          barcode: product.barcode,
          unitPriceGross: product.salePriceGross,
          quantity: cleanKg,
          isBulk: true,
          unlimitedStock: Boolean(product.unlimitedStock),
          isCommon: false,
          lineTotalGrossOverride: exactAmountOverride,
        };
        if (exists) {
          return prev.map((l) => (l.lineKey === lineKey ? nextLine : l));
        }
        return [...prev, nextLine];
      });

      setLastTouchedLineKey(lineKey);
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

      const lineKey = `prod:${product.id}`;
      setCart((prev) => {
        const exists = prev.find((l) => l.lineKey === lineKey);
        if (exists) {
          return prev.map((l) =>
            l.lineKey === lineKey
              ? {
                  ...l,
                  name: product.name,
                  unitPriceGross: product.salePriceGross,
                  unlimitedStock: isUnlimited,
                  isBulk: false,
                  isCommon: false,
                  quantity: l.quantity + 1,
                }
              : l
          );
        }
        return [
          ...prev,
          {
            lineKey,
            productId: product.id,
            name: product.name,
            barcode: product.barcode,
            unitPriceGross: product.salePriceGross,
            quantity: 1,
            isBulk: false,
            unlimitedStock: isUnlimited,
            isCommon: false,
          },
        ];
      });

      setLastTouchedLineKey(lineKey);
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
    (lineKey: string, nextQuantity: number) => {
      if (!Number.isFinite(nextQuantity)) return;

      const currentLine = cart.find((l) => l.lineKey === lineKey);
      if (!currentLine) return;

      if (currentLine.productId === null) {
        if (!Number.isInteger(nextQuantity)) {
          flashFeedback("error", "Solo cantidades enteras para este ítem.");
          return;
        }
        if (nextQuantity <= 0) {
          setCart((prev) => prev.filter((l) => l.lineKey !== lineKey));
          return;
        }
        if (
          nextQuantity > MAX_COMMON_ITEM_QTY ||
          currentLine.unitPriceGross * nextQuantity > MAX_COMMON_ITEM_PRICE_CLP
        ) {
          flashFeedback(
            "error",
            `Límite máximo excedido (máx. ${MAX_COMMON_ITEM_QTY.toLocaleString("es-CL")} un. y ${formatCLP(MAX_COMMON_ITEM_PRICE_CLP)} por línea).`
          );
          return;
        }
        setCart((prev) =>
          prev.map((l) =>
            l.lineKey === lineKey ? { ...l, quantity: nextQuantity } : l
          )
        );
        setLastTouchedLineKey(lineKey);
        return;
      }

      const product = productsById.get(currentLine.productId);
      const isBulk = Boolean(product?.isBulk);
      const isUnlimited = Boolean(product?.unlimitedStock);
      const maxStock = product?.stock ?? 0;

      if (!isBulk && !Number.isInteger(nextQuantity)) {
        flashFeedback("error", "Solo cantidades enteras para este producto.");
        return;
      }

      if (nextQuantity <= 0) {
        setCart((prev) => prev.filter((l) => l.lineKey !== lineKey));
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
          l.lineKey === lineKey
            ? {
                ...l,
                quantity: normalizedQty,
                lineTotalGrossOverride: undefined,
              }
            : l
        )
      );
      setLastTouchedLineKey(lineKey);
    },
    [cart, productsById, flashFeedback]
  );

  const removeCartLine = useCallback(
    (lineKey: string) => {
      setCart((prev) => prev.filter((l) => l.lineKey !== lineKey));
      searchInputRef.current?.focus();
    },
    [searchInputRef]
  );

  const applyRestockedLine = useCallback(
    (product: LocalProduct, desiredNextCartQty: number) => {
      const lineKey = `prod:${product.id}`;
      setCart((prev) => {
        const exists = prev.find((l) => l.lineKey === lineKey);
        if (exists) {
          return prev.map((l) =>
            l.lineKey === lineKey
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
            lineKey,
            productId: product.id,
            name: product.name,
            barcode: product.barcode,
            unitPriceGross: product.salePriceGross,
            quantity: desiredNextCartQty,
            isBulk: false,
            unlimitedStock: false,
            isCommon: false,
          },
        ];
      });
      setLastTouchedLineKey(lineKey);
    },
    []
  );

  const clearCart = useCallback(() => {
    clearDraftCartStorage(draftStoreId);
    setCart([]);
    setLastTouchedLineKey(null);
  }, [draftStoreId]);

  const resetCartAfterSale = useCallback(
    (fallbackStoreId?: string) => {
      clearDraftCartStorage(draftStoreId ?? fallbackStoreId);
      setCart([]);
      setLastTouchedLineKey(null);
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
    lastTouchedLineKey,
    commonModalOpen,
    openCommonProductModal,
    closeCommonProductModal,
    addCommonProductToCart,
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
