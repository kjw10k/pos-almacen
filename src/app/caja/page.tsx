"use client";

import { useLiveQuery } from "dexie-react-hooks";
import {
  ArrowLeftRight,
  Banknote,
  Barcode,
  CheckCircle2,
  CreditCard,
  Minus,
  Plus,
  Printer,
  Search,
  ShoppingCart,
  Trash2,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { BarcodeCameraScanner } from "@/components/barcode-camera-scanner";
import {
  breakdownGrossCLP,
  CARD_TYPE_LABELS,
  CHILEAN_BILLS,
  formatCLP,
  formatPaymentMethodDetail,
  formatTimeCL,
  normalizePaymentFields,
  type CardType,
  type PaymentMethod,
} from "@/lib/currency";
import {
  checkoutSaleOffline,
  posDb,
  SYNC_META_KEYS,
  type LocalProduct,
  type LocalSaleOutbox,
  type LocalStoreInfo,
} from "@/lib/offline/db";
import {
  DEFAULT_STORE_INFO,
  printThermalTicket,
} from "@/lib/thermal-ticket";
import {
  getSyncEngineState,
  runSyncCycle,
  subscribeSyncEngine,
  type SyncEngineState,
} from "@/lib/offline/sync-engine";

interface CartLine {
  productId: number;
  name: string;
  barcode: string | null;
  unitPriceGross: number;
  quantity: number;
}

function normalizeSearch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

const PAYMENT_OPTIONS: Array<{
  id: PaymentMethod;
  label: string;
  emoji: string;
  icon: typeof Banknote;
}> = [
  { id: "cash", label: "Efectivo", emoji: "💵", icon: Banknote },
  { id: "card", label: "Tarjeta", emoji: "💳", icon: CreditCard },
  { id: "mixed", label: "Pago Mixto", emoji: "🔀", icon: ArrowLeftRight },
];

export default function CajaPage() {
  const [searchQuery, setSearchQuery] = useState("");
  const [cart, setCart] = useState<CartLine[]>([]);
  const [lastTouchedProductId, setLastTouchedProductId] = useState<
    number | null
  >(null);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("cash");
  const [cardType, setCardType] = useState<CardType>("debit");
  const [cashReceivedInput, setCashReceivedInput] = useState<string>("");
  const [mixedCashInput, setMixedCashInput] = useState<string>("");
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [completedSale, setCompletedSale] = useState<LocalSaleOutbox | null>(
    null
  );
  const [ticketWidthOverride, setTicketWidthOverride] = useState<
    58 | 80 | null
  >(null);
  const [cameraScannerOpen, setCameraScannerOpen] = useState(false);
  const [syncState, setSyncState] = useState<SyncEngineState>(getSyncEngineState);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const cashInputRef = useRef<HTMLInputElement>(null);
  const mixedCashInputRef = useRef<HTMLInputElement>(null);
  const submittingRef = useRef(false);

  useEffect(() => {
    return subscribeSyncEngine(setSyncState);
  }, []);

  const activeStore = useLiveQuery(async () => {
    const rec = await posDb.syncMeta.get(SYNC_META_KEYS.ACTIVE_STORE);
    if (!rec?.value) return DEFAULT_STORE_INFO;
    try {
      return JSON.parse(rec.value) as LocalStoreInfo;
    } catch {
      return DEFAULT_STORE_INFO;
    }
  }, []);

  const resolvedStore = activeStore ?? DEFAULT_STORE_INFO;
  const effectiveTicketWidth: 58 | 80 =
    ticketWidthOverride ?? (resolvedStore.ticketWidthMm === 58 ? 58 : 80);

  function handlePrintCompletedSale() {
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
        cashReceived: completedSale.cashReceived,
        changeGiven: completedSale.changeGiven,
        netAmount: completedSale.netAmount,
        taxAmount: completedSale.taxAmount,
        totalAmount: completedSale.totalAmount,
        items: completedSale.items,
      },
    });
  }

  // Lectura reactiva 100% local desde IndexedDB (Dexie.js)
  const localProducts = useLiveQuery(async () => {
    const all = await posDb.products.toArray();
    return all
      .filter((p) => p.isActive)
      .sort((a, b) => a.name.localeCompare(b.name, "es-CL"));
  }, []);

  const productsById = useMemo(() => {
    const map = new Map<number, LocalProduct>();
    for (const p of localProducts ?? []) {
      map.set(p.id, p);
    }
    return map;
  }, [localProducts]);

  const cartQtyByProduct = useMemo(() => {
    const map = new Map<number, number>();
    for (const line of cart) {
      map.set(line.productId, line.quantity);
    }
    return map;
  }, [cart]);

  const filteredProducts = useMemo(() => {
    const all = localProducts ?? [];
    const normalized = normalizeSearch(searchQuery);
    if (!normalized) return all;

    return all.filter((p) => {
      const nameMatch = normalizeSearch(p.name).includes(normalized);
      const barcodeMatch =
        p.barcode !== null && p.barcode.toLowerCase().includes(normalized);
      return nameMatch || barcodeMatch;
    });
  }, [localProducts, searchQuery]);

  // Totales CLP + desglose exacto IVA 19%
  const totalGross = useMemo(
    () =>
      cart.reduce((sum, line) => sum + line.unitPriceGross * line.quantity, 0),
    [cart]
  );

  const taxBreakdown = useMemo(
    () => breakdownGrossCLP(totalGross),
    [totalGross]
  );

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

  const hasInvalidCartLine = useMemo(() => {
    return cart.some((line) => {
      if (!Number.isInteger(line.quantity) || line.quantity <= 0) return true;
      const prod = productsById.get(line.productId);
      if (!prod || !prod.isActive || line.quantity > prod.stock) return true;
      if (!Number.isInteger(line.unitPriceGross) || line.unitPriceGross <= 0) {
        return true;
      }
      return false;
    });
  }, [cart, productsById]);

  const canConfirmSale =
    cart.length > 0 &&
    totalGross > 0 &&
    !hasInvalidCartLine &&
    !isSubmitting &&
    (paymentMethod === "card" ||
      (paymentMethod === "cash" && parsedCashReceived >= totalGross) ||
      (paymentMethod === "mixed" && isMixedCashValid));

  const flashFeedback = useCallback(
    (type: "success" | "error", text: string) => {
      setFeedback({ type, text });
    },
    []
  );

  useEffect(() => {
    if (!feedback) return;
    const t = setTimeout(() => setFeedback(null), 3200);
    return () => clearTimeout(t);
  }, [feedback]);

  // Enfocar buscador al abrir la pantalla o cerrar recibo
  useEffect(() => {
    if (!completedSale) {
      searchInputRef.current?.focus();
    }
  }, [completedSale]);

  const addProductToCart = useCallback(
    (product: LocalProduct) => {
      const currentQty = cartQtyByProduct.get(product.id) ?? 0;
      if (product.stock <= 0) {
        flashFeedback(
          "error",
          `Sin stock disponible para "${product.name}".`
        );
        return;
      }
      if (currentQty + 1 > product.stock) {
        flashFeedback(
          "error",
          `Stock máximo local alcanzado para "${product.name}" (${product.stock} un.).`
        );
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
          },
        ];
      });

      setLastTouchedProductId(product.id);
      flashFeedback(
        "success",
        `+1 ${product.name} (${formatCLP(product.salePriceGross)})`
      );
      searchInputRef.current?.focus();
    },
    [cartQtyByProduct, flashFeedback]
  );

  const updateCartQuantity = useCallback(
    (productId: number, nextQuantity: number) => {
      const product = productsById.get(productId);
      const maxStock = product?.stock ?? 0;

      if (!Number.isFinite(nextQuantity) || !Number.isInteger(nextQuantity)) {
        flashFeedback(
          "error",
          "Los productos unitarios solo aceptan cantidades enteras (sin decimales)."
        );
        return;
      }

      if (nextQuantity <= 0) {
        setCart((prev) => prev.filter((l) => l.productId !== productId));
        return;
      }

      if (nextQuantity > maxStock) {
        flashFeedback(
          "error",
          `Stock máximo disponible para "${product?.name ?? "producto"}": ${maxStock} un.`
        );
        return;
      }

      setCart((prev) =>
        prev.map((l) =>
          l.productId === productId ? { ...l, quantity: nextQuantity } : l
        )
      );
      setLastTouchedProductId(productId);
    },
    [productsById, flashFeedback]
  );

  const removeCartLine = useCallback((productId: number) => {
    setCart((prev) => prev.filter((l) => l.productId !== productId));
    searchInputRef.current?.focus();
  }, []);

  const handleSearchSubmit = useCallback(
    (e: FormEvent) => {
      e.preventDefault();
      const raw = searchQuery.trim();
      if (!raw) return;

      const all = localProducts ?? [];

      // 1° Prioridad: coincidencia exacta de código de barras (pistola láser USB)
      const exactBarcode = all.find(
        (p) => p.barcode !== null && p.barcode === raw
      );
      if (exactBarcode) {
        addProductToCart(exactBarcode);
        setSearchQuery("");
        return;
      }

      // 2° Si el filtro arroja exactamente 1 producto, agregarlo con Enter
      if (filteredProducts.length === 1) {
        addProductToCart(filteredProducts[0]);
        setSearchQuery("");
        return;
      }

      if (filteredProducts.length === 0) {
        flashFeedback("error", `Producto no encontrado: "${raw}"`);
        searchInputRef.current?.select();
      }
    },
    [searchQuery, localProducts, filteredProducts, addProductToCart, flashFeedback]
  );

  const handleConfirmSale = useCallback(async () => {
    // Bloqueo síncrono anti-doble cobro (doble clic rápido o doble F12)
    if (submittingRef.current || isSubmitting || cart.length === 0) return;

    if (totalGross <= 0) {
      flashFeedback(
        "error",
        "No puedes cobrar una venta con total $0. Revisa el precio de los productos."
      );
      return;
    }

    for (const line of cart) {
      if (!Number.isInteger(line.quantity) || line.quantity <= 0) {
        flashFeedback(
          "error",
          `Cantidad inválida para "${line.name}". Solo se permiten enteros positivos.`
        );
        return;
      }
      const prod = productsById.get(line.productId);
      if (!prod || !prod.isActive) {
        flashFeedback(
          "error",
          `"${line.name}" ya no está disponible en el catálogo local.`
        );
        return;
      }
      if (line.quantity > prod.stock) {
        flashFeedback(
          "error",
          `Stock insuficiente para "${line.name}". Disponible: ${prod.stock}, en carrito: ${line.quantity}.`
        );
        return;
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

    submittingRef.current = true;
    setIsSubmitting(true);
    try {
      // Cobro atómico 100% Offline-First sobre Dexie.js (< 20 ms)
      const savedSale = await checkoutSaleOffline({
        lines: cart.map((line) => ({
          productId: line.productId,
          quantity: line.quantity,
        })),
        paymentMethod,
        cardType: paymentMethod === "cash" ? null : cardType,
        cashReceived: paymentMethod === "cash" ? parsedCashReceived : null,
        mixedCashAmount: paymentMethod === "mixed" ? parsedMixedCash : null,
      });

      setCompletedSale(savedSale);
      setCart([]);
      setCashReceivedInput("");
      setMixedCashInput("");
      setPaymentMethod("cash");
      setCardType("debit");
      setSearchQuery("");
      setLastTouchedProductId(null);

      // Disparar sincronización en segundo plano sin bloquear al cajero
      void runSyncCycle();
    } catch (err) {
      flashFeedback(
        "error",
        err instanceof Error ? err.message : "Error al registrar la venta local."
      );
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  }, [
    cart,
    isSubmitting,
    paymentMethod,
    cardType,
    parsedCashReceived,
    parsedMixedCash,
    totalGross,
    productsById,
    flashFeedback,
  ]);

  // Atajos de teclado de caja rápida: F2, F12, +, -, Escape
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (completedSale) {
        if (e.key === "Enter" || e.key === "Escape") {
          e.preventDefault();
          setCompletedSale(null);
        }
        return;
      }

      if (e.key === "F2") {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }

      if (e.key === "F12") {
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
    completedSale,
    cart,
    paymentMethod,
    parsedCashReceived,
    totalGross,
    searchQuery,
    lastTouchedProductId,
    handleConfirmSale,
    updateCartQuantity,
  ]);

  const isCatalogLoading = localProducts === undefined;
  const cartUnits = cart.reduce((sum, l) => sum + l.quantity, 0);

  return (
    <div className="mx-auto grid max-w-[1700px] grid-cols-1 lg:h-[calc(100dvh-4rem)] lg:grid-cols-[minmax(0,3fr)_minmax(400px,2fr)]">
      {/* PANEL IZQUIERDO: Búsqueda Omnicanal + Catálogo Local Dexie.js */}
      <section className="flex flex-col bg-slate-100 lg:overflow-hidden lg:border-r lg:border-slate-300">
        {/* Barra de búsqueda inteligente */}
        <div className="border-b border-slate-200 bg-white p-4 shadow-xs">
          <form onSubmit={handleSearchSubmit} className="flex items-center gap-2.5">
            <div className="relative flex-1">
              <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-4 text-slate-500">
                <Search className="h-6 w-6" />
              </div>
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Escanea el código o busca por nombre..."
                autoComplete="off"
                className="h-14 w-full rounded-xl border-2 border-slate-300 bg-slate-50 pr-28 pl-13 text-lg font-semibold text-slate-900 placeholder:font-medium placeholder:text-slate-500 focus:border-emerald-600 focus:bg-white focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    searchInputRef.current?.focus();
                  }}
                  className="absolute inset-y-0 right-16 flex w-10 cursor-pointer items-center justify-center text-slate-500 hover:text-slate-900"
                  aria-label="Limpiar búsqueda"
                >
                  <X className="h-6 w-6" />
                </button>
              )}
              <div className="pointer-events-none absolute inset-y-0 right-3 hidden items-center sm:flex">
                <span className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-extrabold text-slate-600">
                  F2
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setCameraScannerOpen(true)}
              title="Escanear código de barras con la cámara trasera del celular o tablet"
              className="inline-flex h-14 shrink-0 cursor-pointer items-center gap-2 rounded-xl border-2 border-slate-300 bg-white px-4 text-base font-extrabold text-slate-800 hover:border-emerald-600 hover:bg-emerald-50 active:bg-emerald-100"
            >
              <span aria-hidden="true" className="text-xl">
                📷
              </span>
              <span className="hidden sm:inline">Escanear</span>
            </button>
          </form>

          {/* Barra de atajos + aviso rápido */}
          <div className="mt-3 flex min-h-8 flex-wrap items-center justify-between gap-2 text-sm">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-medium text-slate-600">
              <span>
                <kbd className="rounded bg-slate-200 px-1.5 py-0.5 font-mono text-xs font-bold text-slate-800">
                  F2
                </kbd>{" "}
                Buscar
              </span>
              <span>
                <kbd className="rounded bg-slate-200 px-1.5 py-0.5 font-mono text-xs font-bold text-slate-800">
                  +
                </kbd>{" "}
                <kbd className="rounded bg-slate-200 px-1.5 py-0.5 font-mono text-xs font-bold text-slate-800">
                  -
                </kbd>{" "}
                Cantidad
              </span>
              <span>
                <kbd className="rounded bg-slate-200 px-1.5 py-0.5 font-mono text-xs font-bold text-slate-800">
                  F12
                </kbd>{" "}
                Cobrar
              </span>
            </div>

            {feedback && (
              <div
                role="status"
                className={`rounded-full px-3.5 py-1 text-sm font-bold ${
                  feedback.type === "success"
                    ? "bg-emerald-100 text-emerald-900"
                    : "bg-red-100 text-red-800"
                }`}
              >
                {feedback.text}
              </div>
            )}
          </div>
        </div>

        {/* Grilla de productos locales (Dexie.js) */}
        <div className="p-4 lg:flex-1 lg:overflow-y-auto">
          {isCatalogLoading ? (
            <div className="flex h-48 items-center justify-center text-base font-semibold text-slate-600">
              Cargando catálogo local desde IndexedDB...
            </div>
          ) : (localProducts?.length ?? 0) === 0 ? (
            <div className="flex h-full min-h-64 flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-slate-300 bg-white p-8 text-center">
              <Barcode className="h-12 w-12 text-slate-400" />
              <div className="text-lg font-extrabold text-slate-900">
                Catálogo local vacío
              </div>
              <p className="max-w-sm text-base text-slate-600">
                {syncState.isOnline
                  ? "Descargando productos desde Neon Postgres o agrega productos en Inventario."
                  : "Conéctate a internet la primera vez para descargar el catálogo inicial en este PC."}
              </p>
              <button
                type="button"
                onClick={() => void runSyncCycle()}
                className="h-12 cursor-pointer rounded-xl bg-emerald-600 px-6 text-base font-extrabold text-white hover:bg-emerald-700"
              >
                Sincronizar catálogo ahora
              </button>
            </div>
          ) : filteredProducts.length === 0 ? (
            <div className="flex h-48 flex-col items-center justify-center rounded-2xl border border-slate-200 bg-white text-center">
              <p className="text-base font-bold text-slate-800">
                No hay coincidencias para &ldquo;{searchQuery}&rdquo;
              </p>
              <p className="mt-1 text-sm text-slate-600">
                Intenta con otro nombre o escanea el código de barras.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3 xl:grid-cols-3">
              {filteredProducts.map((product) => {
                const inCartQty = cartQtyByProduct.get(product.id) ?? 0;
                const availableAfterCart = Math.max(
                  0,
                  product.stock - inCartQty
                );
                const outOfStock = availableAfterCart === 0;
                const lowStock =
                  !outOfStock && availableAfterCart <= product.minStock;

                return (
                  <button
                    key={product.id}
                    type="button"
                    disabled={outOfStock}
                    onClick={() => addProductToCart(product)}
                    className={`group relative flex min-h-[8.5rem] cursor-pointer flex-col justify-between rounded-2xl border-2 p-4 text-left ${
                      outOfStock
                        ? "cursor-not-allowed border-slate-200 bg-slate-200/70 opacity-70"
                        : inCartQty > 0
                          ? "border-emerald-600 bg-emerald-50 shadow-xs active:bg-emerald-100"
                          : "border-slate-200 bg-white shadow-xs hover:border-emerald-500 active:bg-emerald-50"
                    }`}
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <span className="line-clamp-2 text-base leading-snug font-bold text-slate-900">
                          {product.name}
                        </span>
                        {inCartQty > 0 && (
                          <span className="shrink-0 rounded-full bg-emerald-600 px-2.5 py-0.5 text-sm font-black text-white tabular-nums">
                            {inCartQty}
                          </span>
                        )}
                      </div>
                      <div className="mt-1.5 flex items-center gap-1 font-mono text-xs text-slate-500">
                        <Barcode className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">
                          {product.barcode ?? "Granel / Sin código"}
                        </span>
                      </div>
                    </div>

                    <div className="mt-3 flex items-end justify-between gap-2">
                      <span
                        className={`rounded-lg px-2.5 py-1 text-sm font-bold tabular-nums ${
                          outOfStock
                            ? "bg-red-100 text-red-800"
                            : lowStock
                              ? "bg-amber-100 text-amber-900"
                              : "bg-slate-100 text-slate-700"
                        }`}
                      >
                        {outOfStock ? "Sin stock" : `Stock ${availableAfterCart}`}
                      </span>
                      <span className="text-2xl leading-none font-black tracking-tight text-slate-950 tabular-nums">
                        {formatCLP(product.salePriceGross)}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* PANEL DERECHO: Carrito, Desglose IVA 19% y Cobro */}
      <section className="flex flex-col bg-white lg:overflow-hidden">
        {/* Cabecera del Carrito */}
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <ShoppingCart className="h-6 w-6 text-emerald-600" />
            <h1 className="text-lg font-black text-slate-900">Ticket Actual</h1>
            <span className="rounded-full bg-slate-900 px-3 py-0.5 text-sm font-bold text-white tabular-nums">
              {cartUnits} un.
            </span>
          </div>
          {cart.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setCart([]);
                setCashReceivedInput("");
                searchInputRef.current?.focus();
              }}
              className="cursor-pointer rounded-lg px-3 py-2 text-sm font-bold text-red-700 hover:bg-red-50"
            >
              Vaciar
            </button>
          )}
        </div>

        {/* Lista de líneas del carrito */}
        <div className="min-h-48 flex-1 overflow-y-auto px-4 py-3">
          {cart.length === 0 ? (
            <div className="flex h-full min-h-40 flex-col items-center justify-center text-center">
              <ShoppingCart className="mb-2 h-12 w-12 stroke-[1.5] text-slate-300" />
              <p className="text-base font-bold text-slate-700">Carrito vacío</p>
              <p className="mt-1 max-w-xs text-sm text-slate-500">
                Escanea un código de barras o toca un producto para comenzar a
                cobrar.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {cart.map((line) => {
                const product = productsById.get(line.productId);
                const maxStock = product?.stock ?? line.quantity;

                return (
                  <div
                    key={line.productId}
                    className={`rounded-2xl border-2 p-3 ${
                      lastTouchedProductId === line.productId
                        ? "border-emerald-500 bg-emerald-50"
                        : "border-slate-200 bg-slate-50"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="line-clamp-2 text-base leading-snug font-bold text-slate-900">
                          {line.name}
                        </div>
                        <div className="text-sm text-slate-600 tabular-nums">
                          {formatCLP(line.unitPriceGross)} c/u (IVA inc.)
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeCartLine(line.productId)}
                        className="cursor-pointer rounded-lg p-2.5 text-slate-500 hover:bg-red-50 hover:text-red-700"
                        aria-label={`Quitar ${line.name}`}
                      >
                        <Trash2 className="h-5 w-5" />
                      </button>
                    </div>

                    <div className="mt-2 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            updateCartQuantity(line.productId, line.quantity - 1)
                          }
                          className="flex h-11 w-11 cursor-pointer items-center justify-center rounded-xl border-2 border-slate-300 bg-white text-slate-800 hover:bg-slate-100 active:bg-slate-200"
                          aria-label="Restar 1"
                        >
                          <Minus className="h-5 w-5" />
                        </button>
                        <input
                          type="number"
                          min={1}
                          max={maxStock}
                          value={line.quantity}
                          onChange={(e) => {
                            const val = Number.parseInt(e.target.value, 10);
                            if (!Number.isNaN(val)) {
                              updateCartQuantity(line.productId, val);
                            }
                          }}
                          className="h-11 w-16 rounded-xl border-2 border-slate-300 bg-white text-center text-lg font-black text-slate-900 tabular-nums focus:border-emerald-600 focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={line.quantity >= maxStock}
                          onClick={() =>
                            updateCartQuantity(line.productId, line.quantity + 1)
                          }
                          className="flex h-11 w-11 cursor-pointer items-center justify-center rounded-xl border-2 border-slate-300 bg-white text-slate-800 hover:bg-slate-100 active:bg-slate-200 disabled:cursor-not-allowed disabled:opacity-40"
                          aria-label="Sumar 1"
                        >
                          <Plus className="h-5 w-5" />
                        </button>
                        <span className="ml-1 hidden text-xs text-slate-500 tabular-nums sm:inline">
                          máx {maxStock}
                        </span>
                      </div>

                      <div className="text-xl font-black text-slate-950 tabular-nums">
                        {formatCLP(line.unitPriceGross * line.quantity)}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Zona inferior: Total + Pago + Confirmar */}
        <div className="space-y-3 border-t-2 border-slate-200 bg-slate-50 p-4 lg:max-h-[66%] lg:overflow-y-auto">
          {/* Total a cobrar (Neto + IVA 19% = Total) */}
          <div className="rounded-2xl bg-slate-900 px-4 py-3 text-white">
            <div className="flex items-center justify-between text-sm font-medium text-slate-300">
              <span>
                Neto{" "}
                <strong className="font-bold text-white tabular-nums">
                  {formatCLP(taxBreakdown.netAmount)}
                </strong>
              </span>
              <span>
                IVA 19%{" "}
                <strong className="font-bold text-white tabular-nums">
                  {formatCLP(taxBreakdown.taxAmount)}
                </strong>
              </span>
            </div>
            <div className="mt-1 flex items-baseline justify-between gap-3">
              <span className="text-sm font-extrabold tracking-wide text-slate-300 uppercase">
                Total a cobrar
              </span>
              <span className="text-5xl leading-tight font-black tracking-tight tabular-nums">
                {formatCLP(taxBreakdown.totalAmount)}
              </span>
            </div>
          </div>

          {/* Selector de Medio de Pago (3 botones principales) */}
          <div className="grid grid-cols-3 gap-2">
            {PAYMENT_OPTIONS.map(({ id, label, emoji }) => {
              const selected = paymentMethod === id;
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => {
                    setPaymentMethod(id);
                    if (id !== "cash") setCashReceivedInput("");
                    if (id !== "mixed") setMixedCashInput("");
                    if (id === "card" || id === "mixed") {
                      setCardType((prev) => prev || "debit");
                    }
                    if (id === "mixed") {
                      setTimeout(() => mixedCashInputRef.current?.focus(), 20);
                    }
                  }}
                  className={`flex h-16 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-xl border-2 px-2 text-sm font-black transition-colors ${
                    selected
                      ? "border-emerald-700 bg-emerald-600 text-white shadow-sm"
                      : "border-slate-300 bg-white text-slate-800 hover:border-slate-500 active:bg-slate-100"
                  }`}
                >
                  <span className="text-xl leading-none" aria-hidden="true">
                    {emoji}
                  </span>
                  <span>{label}</span>
                </button>
              );
            })}
          </div>

          {/* Subcategoría Débito / Crédito cuando se elige Tarjeta */}
          {paymentMethod === "card" && (
            <div className="space-y-2 rounded-xl border-2 border-slate-200 bg-white p-3">
              <div className="flex items-center justify-between text-xs font-extrabold uppercase tracking-wide text-slate-600">
                <span>Tipo de Tarjeta</span>
                <span className="text-emerald-700">Total exacto • Sin vuelto</span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {(["debit", "credit"] as const).map((ct) => {
                  const active = cardType === ct;
                  return (
                    <button
                      key={ct}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setCardType(ct)}
                      className={`flex h-12 cursor-pointer items-center justify-center gap-2 rounded-xl border-2 text-base font-black transition-colors ${
                        active
                          ? "border-slate-900 bg-slate-900 text-white shadow-xs"
                          : "border-slate-300 bg-slate-50 text-slate-700 hover:border-slate-500"
                      }`}
                    >
                      <CreditCard className="h-4 w-4" />
                      {CARD_TYPE_LABELS[ct]}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Calculadora automática de Pago Mixto (Efectivo + Tarjeta Débito/Crédito) */}
          {paymentMethod === "mixed" && (
            <div className="space-y-2.5 rounded-xl border-2 border-slate-200 bg-white p-3">
              <div className="flex items-center gap-3">
                <label
                  htmlFor="mixed-cash-amount"
                  className="shrink-0 text-sm font-extrabold text-slate-800"
                >
                  Monto en Efectivo
                </label>
                <div className="relative flex-1">
                  <span className="pointer-events-none absolute inset-y-0 left-3.5 flex items-center text-xl font-bold text-slate-500">
                    $
                  </span>
                  <input
                    id="mixed-cash-amount"
                    ref={mixedCashInputRef}
                    type="text"
                    inputMode="numeric"
                    value={mixedCashInput}
                    onChange={(e) =>
                      setMixedCashInput(e.target.value.replace(/[^\d]/g, ""))
                    }
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && canConfirmSale) {
                        e.preventDefault();
                        void handleConfirmSale();
                      }
                    }}
                    placeholder={
                      totalGross > 1000
                        ? String(Math.floor(totalGross / 2 / 100) * 100)
                        : "0"
                    }
                    className="h-14 w-full rounded-xl border-2 border-slate-300 bg-slate-50 pr-4 pl-9 text-right text-2xl font-black text-slate-950 tabular-nums focus:border-emerald-600 focus:bg-white focus:outline-none"
                  />
                </div>
              </div>

              {/* Botones rápidos de billetes menores al total */}
              <div className="grid grid-cols-5 gap-1.5">
                {CHILEAN_BILLS.map((bill) => {
                  const disabledBill = totalGross <= bill;
                  return (
                    <button
                      key={bill}
                      type="button"
                      disabled={disabledBill}
                      onClick={() => setMixedCashInput(String(bill))}
                      className="h-10 cursor-pointer rounded-lg border border-slate-300 bg-slate-50 text-xs font-extrabold text-slate-800 tabular-nums hover:border-emerald-600 hover:bg-emerald-50 disabled:cursor-not-allowed disabled:opacity-35"
                    >
                      {formatCLP(bill)}
                    </button>
                  );
                })}
              </div>

              {/* Selector Débito / Crédito para el saldo */}
              <div className="grid grid-cols-2 gap-2">
                {(["debit", "credit"] as const).map((ct) => {
                  const active = cardType === ct;
                  return (
                    <button
                      key={ct}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setCardType(ct)}
                      className={`flex h-11 cursor-pointer items-center justify-center gap-1.5 rounded-xl border-2 text-sm font-black transition-colors ${
                        active
                          ? "border-slate-900 bg-slate-900 text-white"
                          : "border-slate-300 bg-slate-50 text-slate-700 hover:border-slate-500"
                      }`}
                    >
                      <CreditCard className="h-4 w-4" />
                      Saldo con {CARD_TYPE_LABELS[ct]}
                    </button>
                  );
                })}
              </div>

              {/* Resultado dinámico: Restante a cobrar en Tarjeta o alerta de validación */}
              {totalGross > 0 && parsedMixedCash >= totalGross ? (
                <div className="rounded-xl border-2 border-red-300 bg-red-50 px-3.5 py-2.5 text-xs font-extrabold text-red-800">
                  El efectivo debe ser menor al total ({formatCLP(totalGross)}).
                  Si cubre todo, usa el botón Efectivo.
                </div>
              ) : totalGross > 0 && parsedMixedCash > 0 ? (
                <div className="flex items-center justify-between gap-2 rounded-xl border-2 border-sky-500 bg-sky-50 px-4 py-2.5 text-sky-950">
                  <span className="text-xs font-extrabold uppercase tracking-wide">
                    Restante a cobrar en Tarjeta ({CARD_TYPE_LABELS[cardType]})
                  </span>
                  <span className="text-3xl leading-tight font-black text-sky-900 tabular-nums">
                    {formatCLP(mixedCardRemaining)}
                  </span>
                </div>
              ) : (
                <div className="rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-bold text-amber-900">
                  Ingresa cuánto paga en efectivo (mayor a $0 y menor a{" "}
                  {formatCLP(totalGross)}).
                </div>
              )}
            </div>
          )}

          {/* Sección de Efectivo y Billetes Chilenos */}
          {paymentMethod === "cash" && (
            <div className="space-y-2.5">
              <div className="flex items-center gap-3">
                <label
                  htmlFor="cash-received"
                  className="shrink-0 text-sm font-extrabold text-slate-800"
                >
                  Efectivo recibido
                </label>
                <div className="relative flex-1">
                  <span className="pointer-events-none absolute inset-y-0 left-4 flex items-center text-xl font-bold text-slate-500">
                    $
                  </span>
                  <input
                    id="cash-received"
                    ref={cashInputRef}
                    type="text"
                    inputMode="numeric"
                    value={cashReceivedInput}
                    onChange={(e) =>
                      setCashReceivedInput(e.target.value.replace(/[^\d]/g, ""))
                    }
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && canConfirmSale) {
                        e.preventDefault();
                        void handleConfirmSale();
                      }
                    }}
                    placeholder={totalGross > 0 ? String(totalGross) : "0"}
                    className="h-14 w-full rounded-xl border-2 border-slate-300 bg-white pr-4 pl-9 text-right text-2xl font-black text-slate-950 tabular-nums focus:border-emerald-600 focus:outline-none"
                  />
                </div>
              </div>

              {/* Botones rápidos de billetes chilenos */}
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  disabled={totalGross === 0}
                  onClick={() => setCashReceivedInput(String(totalGross))}
                  className="h-13 cursor-pointer rounded-xl border-2 border-emerald-600 bg-emerald-50 text-lg font-black text-emerald-900 hover:bg-emerald-100 active:bg-emerald-200 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Exacto
                </button>
                {CHILEAN_BILLS.map((bill) => (
                  <button
                    key={bill}
                    type="button"
                    disabled={totalGross === 0}
                    onClick={() => setCashReceivedInput(String(bill))}
                    className="h-13 cursor-pointer rounded-xl border-2 border-slate-300 bg-white text-lg font-extrabold text-slate-900 tabular-nums hover:border-slate-500 hover:bg-slate-100 active:bg-slate-200 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {formatCLP(bill)}
                  </button>
                ))}
              </div>

              {/* Vuelto / Faltante */}
              {totalGross > 0 && cashShortfall > 0 && (
                <div className="flex items-center justify-between rounded-xl border-2 border-red-300 bg-red-50 px-4 py-2.5 text-red-800">
                  <span className="text-sm font-extrabold uppercase">
                    Falta efectivo
                  </span>
                  <span className="text-2xl font-black tabular-nums">
                    {formatCLP(cashShortfall)}
                  </span>
                </div>
              )}

              {totalGross > 0 && parsedCashReceived >= totalGross && (
                <div className="flex items-center justify-between rounded-xl border-2 border-emerald-500 bg-emerald-50 px-4 py-2.5 text-emerald-950">
                  <span className="text-sm font-extrabold tracking-wide uppercase">
                    Vuelto a entregar
                  </span>
                  <span className="text-4xl leading-tight font-black text-emerald-800 tabular-nums">
                    {formatCLP(changeAmount)}
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Botón Principal: Confirmar Cobro */}
          <button
            type="button"
            disabled={!canConfirmSale}
            onClick={() => void handleConfirmSale()}
            className="flex h-16 w-full cursor-pointer items-center justify-center gap-2.5 rounded-2xl bg-emerald-600 px-5 text-xl font-black text-white shadow-md hover:bg-emerald-700 active:bg-emerald-800 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600 disabled:shadow-none"
          >
            <CheckCircle2 className="h-7 w-7" />
            <span>
              {isSubmitting
                ? "Registrando cobro..."
                : `Confirmar Cobro ${formatCLP(totalGross)}`}
            </span>
            {!isSubmitting && (
              <kbd className="hidden rounded bg-black/20 px-2 py-0.5 font-mono text-xs font-bold xl:inline">
                F12
              </kbd>
            )}
          </button>
        </div>
      </section>

      {/* Modal Post-Cobro: Vuelto en grande y confirmación instantánea */}
      {completedSale && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4">
          <div className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl">
            <div className="flex flex-col items-center text-center">
              <div className="flex h-16 w-16 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
                <CheckCircle2 className="h-10 w-10" />
              </div>
              <h2 className="mt-3 text-2xl font-black text-slate-900">
                ¡Venta Registrada!
              </h2>
              <p className="mt-1 text-sm font-medium text-slate-600">
                {formatTimeCL(completedSale.soldAt)} •{" "}
                {formatPaymentMethodDetail(
                  completedSale.paymentMethod,
                  completedSale.cardType
                )}{" "}
                •{" "}
                {syncState.isOnline
                  ? "Sincronizando con Neon en segundo plano"
                  : "Guardada offline en este PC (se subirá al volver la red)"}
              </p>
            </div>

            {completedSale.paymentMethod === "mixed" && (
              <div className="mt-4 grid grid-cols-2 gap-2.5 rounded-2xl border-2 border-sky-300 bg-sky-50 p-3.5 text-center">
                <div>
                  <div className="text-[11px] font-extrabold uppercase text-slate-600">
                    Efectivo
                  </div>
                  <div className="text-2xl font-black text-slate-950 tabular-nums">
                    {formatCLP(completedSale.cashAmount ?? 0)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-extrabold uppercase text-sky-800">
                    Tarjeta ({CARD_TYPE_LABELS[completedSale.cardType ?? "debit"]})
                  </div>
                  <div className="text-2xl font-black text-sky-900 tabular-nums">
                    {formatCLP(completedSale.cardAmount ?? 0)}
                  </div>
                </div>
              </div>
            )}

            {completedSale.paymentMethod === "cash" &&
              completedSale.changeGiven !== null && (
                <div className="mt-5 rounded-2xl border-2 border-emerald-500 bg-emerald-50 p-4 text-center">
                  <div className="text-sm font-extrabold tracking-wider text-emerald-900 uppercase">
                    Vuelto a entregar
                  </div>
                  <div className="mt-1 text-6xl leading-none font-black text-emerald-800 tabular-nums">
                    {formatCLP(completedSale.changeGiven)}
                  </div>
                  <div className="mt-2 text-sm font-medium text-emerald-900 tabular-nums">
                    Recibido: {formatCLP(completedSale.cashReceived ?? 0)}
                  </div>
                </div>
              )}

            <div className="mt-4 space-y-1.5 rounded-xl bg-slate-50 p-4 text-base">
              <div className="flex justify-between text-slate-600">
                <span>Monto Neto</span>
                <span className="font-semibold tabular-nums">
                  {formatCLP(completedSale.netAmount)}
                </span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>IVA (19%)</span>
                <span className="font-semibold tabular-nums">
                  {formatCLP(completedSale.taxAmount)}
                </span>
              </div>
              <div className="flex justify-between border-t border-slate-200 pt-2 text-xl font-black text-slate-900">
                <span>Total Cobrado</span>
                <span className="tabular-nums">
                  {formatCLP(completedSale.totalAmount)}
                </span>
              </div>
            </div>

            <div className="mt-4 flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
              <span className="text-sm font-bold text-slate-700">
                Papel térmico:
              </span>
              <div className="flex items-center gap-1.5">
                {([58, 80] as const).map((w) => (
                  <button
                    key={w}
                    type="button"
                    onClick={() => setTicketWidthOverride(w)}
                    className={`h-9 cursor-pointer rounded-lg px-3.5 text-sm font-extrabold ${
                      effectiveTicketWidth === w
                        ? "bg-slate-900 text-white"
                        : "bg-white text-slate-700 hover:bg-slate-200"
                    }`}
                  >
                    {w}mm
                  </button>
                ))}
              </div>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <button
                type="button"
                onClick={handlePrintCompletedSale}
                className="flex h-14 w-full cursor-pointer items-center justify-center gap-2 rounded-xl border-2 border-slate-900 bg-white text-base font-extrabold text-slate-900 hover:bg-slate-100"
              >
                <Printer className="h-5 w-5" />
                Imprimir ({effectiveTicketWidth}mm)
              </button>

              <button
                type="button"
                autoFocus
                onClick={() => setCompletedSale(null)}
                className="h-14 w-full cursor-pointer rounded-xl bg-emerald-600 text-base font-black text-white hover:bg-emerald-700"
              >
                Siguiente Cliente (Enter)
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Escáner de código de barras con cámara trasera (funciona 100% offline sobre Dexie.js) */}
      <BarcodeCameraScanner
        open={cameraScannerOpen}
        title="Escanear Producto en Caja"
        subtitle="Apunta al código EAN-13 para sumarlo directo al carrito"
        onClose={() => setCameraScannerOpen(false)}
        onDetected={(scannedBarcode) => {
          setCameraScannerOpen(false);
          const all = localProducts ?? [];
          const exact = all.find(
            (p) => p.barcode !== null && p.barcode === scannedBarcode
          );
          if (exact) {
            addProductToCart(exact);
            setSearchQuery("");
          } else {
            setSearchQuery(scannedBarcode);
            flashFeedback(
              "error",
              `Producto no encontrado para código "${scannedBarcode}"`
            );
          }
        }}
      />
    </div>
  );
}
