"use client";

import { useLiveQuery } from "dexie-react-hooks";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  formatCLP,
  normalizePaymentFields,
  type CardType,
  type PaymentMethod,
} from "@/lib/currency";
import {
  checkoutSaleOffline,
  posDb,
  upsertLocalCreditCustomer,
  type LocalCreditCustomer,
  type LocalProduct,
  type LocalSaleOutbox,
  type LocalStoreInfo,
} from "@/lib/offline/db";
import { runSyncCycle, type SyncEngineState } from "@/lib/offline/sync-engine";
import {
  normalizeSaleItemType,
  SALE_ITEM_DEFAULT_DEPARTMENTS,
} from "@/lib/sale-item-types";
import { printThermalTicket } from "@/lib/thermal-ticket";
import { generateUUID } from "@/lib/uuid";
import type { CartLine } from "../types";
import { normalizeSearch } from "../utils/cart-utils";

interface UsePosCheckoutParams {
  cart: CartLine[];
  productsById: Map<number, LocalProduct>;
  totalGross: number;
  hasInvalidCartLine: boolean;
  resolvedStore: LocalStoreInfo;
  syncState: SyncEngineState;
  flashFeedback: (type: "success" | "error", text: string) => void;
  searchInputRef: RefObject<HTMLInputElement | null>;
  onSaleCompleted: (savedStoreId: string) => void;
}

export function usePosCheckout({
  cart,
  productsById,
  totalGross,
  hasInvalidCartLine,
  resolvedStore,
  syncState,
  flashFeedback,
  searchInputRef,
  onSaleCompleted,
}: UsePosCheckoutParams) {
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("cash");
  const [cardType, setCardType] = useState<CardType>("debit");
  const [cashReceivedInput, setCashReceivedInput] = useState<string>("");
  const [mixedCashInput, setMixedCashInput] = useState<string>("");
  const [creditCustomerSearch, setCreditCustomerSearch] = useState("");
  const [selectedCreditCustomerId, setSelectedCreditCustomerId] = useState<
    string | null
  >(null);
  const [quickCustomerOpen, setQuickCustomerOpen] = useState(false);
  const [quickCustomerName, setQuickCustomerName] = useState("");
  const [quickCustomerPhone, setQuickCustomerPhone] = useState("");
  const [creatingQuickCustomer, setCreatingQuickCustomer] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [completedSale, setCompletedSale] = useState<LocalSaleOutbox | null>(
    null
  );
  const [ticketWidthOverride, setTicketWidthOverride] = useState<
    58 | 80 | null
  >(null);

  const cashInputRef = useRef<HTMLInputElement>(null);
  const mixedCashInputRef = useRef<HTMLInputElement>(null);
  const submittingRef = useRef(false);

  const localCreditCustomers = useLiveQuery(async () => {
    const all = await posDb.creditCustomers.toArray();
    return all
      .filter((c) => c.isActive)
      .sort((a, b) => a.name.localeCompare(b.name, "es-CL"));
  }, []);

  const selectedCreditCustomer: LocalCreditCustomer | null = useMemo(() => {
    if (!selectedCreditCustomerId) return null;
    return (
      (localCreditCustomers ?? []).find(
        (c) => c.id === selectedCreditCustomerId
      ) ?? null
    );
  }, [localCreditCustomers, selectedCreditCustomerId]);

  const filteredCreditCustomers = useMemo(() => {
    const list = localCreditCustomers ?? [];
    const q = normalizeSearch(creditCustomerSearch);
    if (!q) return list.slice(0, 6);
    return list
      .filter(
        (c) =>
          normalizeSearch(c.name).includes(q) ||
          (c.phone !== null && c.phone.toLowerCase().includes(q))
      )
      .slice(0, 8);
  }, [localCreditCustomers, creditCustomerSearch]);

  const parsedCashReceived = useMemo(() => {
    const cleaned = cashReceivedInput.replace(/[^\d]/g, "");
    if (!cleaned) return 0;
    return Number.parseInt(cleaned, 10);
  }, [cashReceivedInput]);

  const parsedMixedCash = useMemo(() => {
    const cleaned = mixedCashInput.replace(/[^\d]/g, "");
    if (!cleaned) return 0;
    return Number.parseInt(cleaned, 10);
  }, [mixedCashInput]);

  const mixedCardRemaining =
    paymentMethod === "mixed" && totalGross > 0
      ? Math.max(0, totalGross - parsedMixedCash)
      : 0;

  const isMixedCashValid =
    paymentMethod !== "mixed" ||
    (totalGross > 1 && parsedMixedCash > 0 && parsedMixedCash < totalGross);

  const changeAmount =
    paymentMethod === "cash" && parsedCashReceived >= totalGross && totalGross > 0
      ? parsedCashReceived - totalGross
      : 0;

  const cashShortfall =
    paymentMethod === "cash" &&
    totalGross > 0 &&
    cashReceivedInput.length > 0 &&
    parsedCashReceived < totalGross
      ? totalGross - parsedCashReceived
      : 0;

  const canConfirmSale =
    cart.length > 0 &&
    totalGross > 0 &&
    !hasInvalidCartLine &&
    !isSubmitting &&
    (paymentMethod === "card" ||
      (paymentMethod === "cash" && parsedCashReceived >= totalGross) ||
      (paymentMethod === "mixed" && isMixedCashValid) ||
      (paymentMethod === "credit" && selectedCreditCustomer !== null));

  const effectiveTicketWidth: 58 | 80 =
    ticketWidthOverride ?? (resolvedStore.ticketWidthMm === 58 ? 58 : 80);

  // Enfocar buscador al abrir la pantalla o cerrar recibo
  useEffect(() => {
    if (!completedSale) {
      searchInputRef.current?.focus();
    }
  }, [completedSale, searchInputRef]);

  const selectPaymentMethod = useCallback((id: PaymentMethod) => {
    setPaymentMethod(id);
    if (id !== "cash") setCashReceivedInput("");
    if (id !== "mixed") setMixedCashInput("");
    if (id !== "credit") {
      setQuickCustomerOpen(false);
    }
    if (id === "card" || id === "mixed") {
      setCardType((prev) => prev || "debit");
    }
    if (id === "mixed") {
      setTimeout(() => mixedCashInputRef.current?.focus(), 20);
    }
  }, []);

  const handlePrintCompletedSale = useCallback(() => {
    if (!completedSale) return;
    const ticketNumber = completedSale.serverSaleId
      ? `#${completedSale.serverSaleId}`
      : `#${completedSale.clientSaleId.slice(0, 8).toUpperCase()}`;

    const norm = normalizePaymentFields(completedSale);
    printThermalTicket({
      store: resolvedStore,
      widthMm: effectiveTicketWidth,
      sale: {
        ticketNumber,
        soldAt: completedSale.soldAt,
        paymentMethod: norm.paymentMethod,
        cardType: norm.cardType,
        cashAmount: norm.cashAmount,
        cardAmount: norm.cardAmount,
        creditAmount: norm.creditAmount,
        creditCustomerName: completedSale.creditCustomerNameSnapshot ?? null,
        cashReceived: completedSale.cashReceived,
        changeGiven: completedSale.changeGiven,
        netAmount: completedSale.netAmount,
        taxAmount: completedSale.taxAmount,
        totalAmount: completedSale.totalAmount,
        mpReceiptIssued: Boolean(completedSale.mpReceiptIssued),
        items: completedSale.items,
      },
    });
  }, [completedSale, resolvedStore, effectiveTicketWidth]);

  const handleCloseCompletedSaleModal = useCallback(() => {
    setCompletedSale(null);
  }, []);

  const handleConfirmSale = useCallback(
    async (overrideCardType?: CardType | null, mpReceiptIssued = false) => {
      // Bloqueo síncrono anti-doble cobro (doble clic rápido o doble F4)
      if (submittingRef.current || isSubmitting || cart.length === 0) return;

      if (totalGross <= 0) {
        flashFeedback(
          "error",
          "No puedes cobrar una venta con total $0. Revisa el precio de los productos."
        );
        return;
      }

      for (const line of cart) {
        if (!Number.isFinite(line.quantity) || line.quantity <= 0) {
          flashFeedback("error", `Cantidad inválida para "${line.name}".`);
          return;
        }
        if (!line.isBulk && !Number.isInteger(line.quantity)) {
          flashFeedback(
            "error",
            `Cantidad inválida para "${line.name}". Solo se permiten enteros positivos.`
          );
          return;
        }
        if (line.productId === null) {
          if (!line.name.trim() || line.unitPriceGross < 1) {
            flashFeedback(
              "error",
              `Datos inválidos para producto común "${line.name}".`
            );
            return;
          }
          continue;
        }
        const prod = productsById.get(line.productId);
        if (!prod || !prod.isActive) {
          flashFeedback(
            "error",
            `"${line.name}" ya no está disponible en el catálogo local.`
          );
          return;
        }
        if (!prod.unlimitedStock) {
          const required = line.isBulk
            ? Math.ceil(line.quantity)
            : line.quantity;
          if (required > prod.stock) {
            flashFeedback(
              "error",
              `Stock insuficiente para "${line.name}". Disponible: ${prod.stock}, en carrito: ${line.quantity}.`
            );
            return;
          }
        }
      }

      if (paymentMethod === "cash" && parsedCashReceived < totalGross) {
        flashFeedback(
          "error",
          `Faltan ${formatCLP(totalGross - parsedCashReceived)} en efectivo para cubrir el total.`
        );
        cashInputRef.current?.focus();
        return;
      }

      if (
        paymentMethod === "mixed" &&
        (parsedMixedCash <= 0 || parsedMixedCash >= totalGross)
      ) {
        flashFeedback(
          "error",
          "En Pago Mixto, el efectivo debe ser mayor a $0 y menor al total de la venta."
        );
        mixedCashInputRef.current?.focus();
        return;
      }

      if (paymentMethod === "credit" && !selectedCreditCustomer) {
        flashFeedback(
          "error",
          "Selecciona o crea un cliente para cobrar como Fiado."
        );
        return;
      }

      submittingRef.current = true;
      setIsSubmitting(true);
      try {
        // Cobro atómico 100% Offline-First sobre Dexie.js (< 20 ms)
        const effectiveCardType =
          paymentMethod === "cash" || paymentMethod === "credit"
            ? null
            : overrideCardType ?? cardType;
        const savedSale = await checkoutSaleOffline({
          lines: cart.map((line) => {
            if (line.productId === null) {
              const normalizedType = normalizeSaleItemType(line.itemType, null);
              const commonType =
                normalizedType === "CATALOG" ? "AD_HOC" : normalizedType;
              return {
                productId: null,
                quantity: line.quantity,
                itemType: commonType,
                name: line.name,
                unitPriceGross: line.unitPriceGross,
                unitCostNetSnapshot:
                  commonType === "AD_HOC" ? (line.unitCostNet ?? null) : null,
                commissionAmount:
                  commonType === "SERVICE"
                    ? Math.max(
                        0,
                        Math.round(
                          (line.unitCommissionAmount ?? 0) * line.quantity
                        )
                      )
                    : null,
                departmentSnapshot: SALE_ITEM_DEFAULT_DEPARTMENTS[commonType],
              };
            }
            return {
              productId: line.productId,
              quantity: line.quantity,
              lineTotalGrossOverride: line.lineTotalGrossOverride,
            };
          }),
          paymentMethod,
          cardType: effectiveCardType,
          cashReceived: paymentMethod === "cash" ? parsedCashReceived : null,
          mixedCashAmount: paymentMethod === "mixed" ? parsedMixedCash : null,
          creditCustomerId:
            paymentMethod === "credit"
              ? selectedCreditCustomer?.id ?? null
              : null,
          mpReceiptIssued,
        });

        setCompletedSale(savedSale);
        onSaleCompleted(savedSale.storeId);
        setCashReceivedInput("");
        setMixedCashInput("");
        setSelectedCreditCustomerId(null);
        setCreditCustomerSearch("");
        setQuickCustomerOpen(false);
        setPaymentMethod("cash");
        setCardType("debit");

        // Disparar sincronización en segundo plano sin bloquear al cajero
        void runSyncCycle();
      } catch (err) {
        flashFeedback(
          "error",
          err instanceof Error
            ? err.message
            : "Error al registrar la venta local."
        );
      } finally {
        submittingRef.current = false;
        setIsSubmitting(false);
      }
    },
    [
      cart,
      isSubmitting,
      paymentMethod,
      cardType,
      parsedCashReceived,
      parsedMixedCash,
      selectedCreditCustomer,
      totalGross,
      productsById,
      flashFeedback,
      onSaleCompleted,
    ]
  );

  const handleCreateQuickCreditCustomer = useCallback(async () => {
    const cleanName = quickCustomerName.trim();
    if (!cleanName) {
      flashFeedback("error", "Ingresa el nombre del cliente de fiado.");
      return;
    }

    setCreatingQuickCustomer(true);
    try {
      const clientId = generateUUID();
      let createdCustomer: LocalCreditCustomer | null = null;

      if (syncState.isOnline) {
        try {
          const res = await fetch("/api/credit-customers", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              id: clientId,
              name: cleanName,
              phone: quickCustomerPhone.trim() || null,
              notes: null,
              creditLimit: 0,
              initialBalance: 0,
            }),
          });
          if (res.ok) {
            const data = (await res.json()) as {
              customer: LocalCreditCustomer;
            };
            createdCustomer = data.customer;
            await posDb.creditCustomers.put({
              ...data.customer,
              isPendingSync: false,
            });
          }
        } catch {
          // Si cayó red, crear offline con UUID definitivo
        }
      }

      if (!createdCustomer) {
        createdCustomer = await upsertLocalCreditCustomer({
          id: clientId,
          name: cleanName,
          phone: quickCustomerPhone.trim() || null,
          isPendingSync: true,
        });
      }

      setSelectedCreditCustomerId(createdCustomer.id);
      setCreditCustomerSearch("");
      setQuickCustomerName("");
      setQuickCustomerPhone("");
      setQuickCustomerOpen(false);
      flashFeedback(
        "success",
        `Cliente "${createdCustomer.name}" listo para fiar.`
      );
    } finally {
      setCreatingQuickCustomer(false);
    }
  }, [
    quickCustomerName,
    quickCustomerPhone,
    syncState.isOnline,
    flashFeedback,
  ]);

  return {
    paymentMethod,
    selectPaymentMethod,
    cardType,
    setCardType,
    cashReceivedInput,
    setCashReceivedInput,
    mixedCashInput,
    setMixedCashInput,
    creditCustomerSearch,
    setCreditCustomerSearch,
    selectedCreditCustomerId,
    setSelectedCreditCustomerId,
    selectedCreditCustomer,
    filteredCreditCustomers,
    quickCustomerOpen,
    setQuickCustomerOpen,
    quickCustomerName,
    setQuickCustomerName,
    quickCustomerPhone,
    setQuickCustomerPhone,
    creatingQuickCustomer,
    parsedCashReceived,
    parsedMixedCash,
    mixedCardRemaining,
    isMixedCashValid,
    changeAmount,
    cashShortfall,
    canConfirmSale,
    isSubmitting,
    submittingRef,
    completedSale,
    effectiveTicketWidth,
    setTicketWidthOverride,
    cashInputRef,
    mixedCashInputRef,
    handleConfirmSale,
    handleCreateQuickCreditCustomer,
    handlePrintCompletedSale,
    handleCloseCompletedSaleModal,
  };
}
