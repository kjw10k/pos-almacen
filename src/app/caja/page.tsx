"use client";

import { useLiveQuery } from "dexie-react-hooks";
import {
  ArrowLeftRight,
  Banknote,
  Barcode,
  BookUser,
  CheckCircle2,
  CreditCard,
  Loader2,
  Minus,
  PackagePlus,
  Plus,
  Printer,
  Radio,
  Scale,
  Search,
  ShoppingCart,
  Smartphone,
  Trash2,
  UserPlus,
  Volume2,
  VolumeX,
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
import { registerStockEntryAction } from "@/actions/inventory";
import { BarcodeCameraScanner } from "@/components/barcode-camera-scanner";
import { MercadoPagoPointModal } from "@/components/mercadopago-point-modal";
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
  getContrastTextForHex,
  normalizeHexColor,
} from "@/lib/logo-resize";
import {
  checkoutSaleOffline,
  clearDraftCartStorage,
  getActiveLocalStoreId,
  getDraftCartStorageKey,
  getLocalStoreConfig,
  posDb,
  registerStockEntryOffline,
  saveLocalStoreConfig,
  upsertLocalCreditCustomer,
  type LocalCreditCustomer,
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
  pullCatalogDelta,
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
  isBulk: boolean;
  unlimitedStock: boolean;
  lineTotalGrossOverride?: number;
}

function getCartLineTotal(line: CartLine): number {
  if (
    line.isBulk &&
    typeof line.lineTotalGrossOverride === "number" &&
    line.lineTotalGrossOverride > 0
  ) {
    return line.lineTotalGrossOverride;
  }
  return Math.round(line.unitPriceGross * line.quantity);
}

function readDraftCartFromStorage(storeId: string): CartLine[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(getDraftCartStorageKey(storeId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    const validLines: CartLine[] = [];
    const seenProductIds = new Set<number>();

    for (const entry of parsed) {
      if (typeof entry !== "object" || entry === null) continue;
      const item = entry as Record<string, unknown>;

      const productId = item.productId;
      const name = item.name;
      const unitPriceGross = item.unitPriceGross;
      const quantity = item.quantity;
      const isBulk = typeof item.isBulk === "boolean" ? item.isBulk : false;
      const unlimitedStock =
        typeof item.unlimitedStock === "boolean" ? item.unlimitedStock : false;

      if (
        typeof productId !== "number" ||
        !Number.isInteger(productId) ||
        productId === 0 ||
        seenProductIds.has(productId)
      ) {
        continue;
      }
      if (typeof name !== "string" || name.trim().length === 0) continue;
      if (
        typeof unitPriceGross !== "number" ||
        !Number.isInteger(unitPriceGross) ||
        unitPriceGross <= 0
      ) {
        continue;
      }
      if (
        typeof quantity !== "number" ||
        !Number.isFinite(quantity) ||
        quantity <= 0
      ) {
        continue;
      }
      if (!isBulk && !Number.isInteger(quantity)) continue;

      const normalizedQty = isBulk
        ? Math.round(quantity * 1000) / 1000
        : quantity;
      if (normalizedQty <= 0) continue;

      const rawOverride = item.lineTotalGrossOverride;
      const lineTotalGrossOverride =
        isBulk &&
        typeof rawOverride === "number" &&
        Number.isInteger(rawOverride) &&
        rawOverride > 0
          ? rawOverride
          : undefined;

      seenProductIds.add(productId);
      validLines.push({
        productId,
        name,
        barcode: typeof item.barcode === "string" ? item.barcode : null,
        unitPriceGross,
        quantity: normalizedQty,
        isBulk,
        unlimitedStock,
        ...(lineTotalGrossOverride !== undefined
          ? { lineTotalGrossOverride }
          : {}),
      });
    }

    return validLines;
  } catch {
    return [];
  }
}

function writeDraftCartToStorage(storeId: string, lines: CartLine[]): void {
  if (typeof window === "undefined") return;
  try {
    const key = getDraftCartStorageKey(storeId);
    if (lines.length === 0) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, JSON.stringify(lines));
    }
  } catch {
    // Ignorar errores de cuota o almacenamiento no disponible
  }
}

function formatWeightKg(kg: number): string {
  return kg.toLocaleString("es-CL", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 3,
  });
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
  icon: typeof Banknote;
}> = [
  { id: "cash", label: "Efectivo", icon: Banknote },
  { id: "card", label: "Tarjeta", icon: CreditCard },
  { id: "mixed", label: "Mixto", icon: ArrowLeftRight },
  { id: "credit", label: "Fiado", icon: BookUser },
];

const SOUND_STORAGE_KEY = "pos_scan_sound";
const MAX_SUGGESTIONS = 8;

let scanAudioCtx: AudioContext | null = null;

/** Pitido corto de confirmación (Web Audio API, sin archivos ni red: funciona offline). */
function playScanTone(kind: "ok" | "error") {
  try {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!Ctor) return;
    scanAudioCtx ??= new Ctor();
    if (scanAudioCtx.state === "suspended") void scanAudioCtx.resume();

    const ctx = scanAudioCtx;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const now = ctx.currentTime;
    const duration = kind === "ok" ? 0.09 : 0.22;

    osc.type = kind === "ok" ? "sine" : "square";
    osc.frequency.value = kind === "ok" ? 1480 : 220;
    gain.gain.setValueAtTime(kind === "ok" ? 0.12 : 0.06, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration);
  } catch {
    // Sin audio disponible: la caja sigue funcionando normalmente
  }
}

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
  const [creditCustomerSearch, setCreditCustomerSearch] = useState("");
  const [selectedCreditCustomerId, setSelectedCreditCustomerId] = useState<
    string | null
  >(null);
  const [quickCustomerOpen, setQuickCustomerOpen] = useState(false);
  const [quickCustomerName, setQuickCustomerName] = useState("");
  const [quickCustomerPhone, setQuickCustomerPhone] = useState("");
  const [creatingQuickCustomer, setCreatingQuickCustomer] = useState(false);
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
  const [mpPointModalOpen, setMpPointModalOpen] = useState(false);
  const [switchingMpMode, setSwitchingMpMode] = useState(false);
  const [restockModal, setRestockModal] = useState<{
    product: LocalProduct;
    desiredNextCartQty: number;
  } | null>(null);
  const [restockQtyInput, setRestockQtyInput] = useState("");
  const [restockSaving, setRestockSaving] = useState(false);
  const [restockError, setRestockError] = useState<string | null>(null);
  const [bulkModalProduct, setBulkModalProduct] = useState<LocalProduct | null>(
    null
  );
  const [bulkInputMode, setBulkInputMode] = useState<"weight" | "amount">(
    "amount"
  );
  const [bulkWeightInput, setBulkWeightInput] = useState("");
  const [bulkAmountInput, setBulkAmountInput] = useState("");
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [soundOn, setSoundOn] = useState(true);
  const [scanFlash, setScanFlash] = useState<"ok" | "error" | null>(null);
  const [syncState, setSyncState] = useState<SyncEngineState>(getSyncEngineState);
  const [draftStoreId, setDraftStoreId] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const cashInputRef = useRef<HTMLInputElement>(null);
  const mixedCashInputRef = useRef<HTMLInputElement>(null);
  const bulkInputRef = useRef<HTMLInputElement>(null);
  const restockInputRef = useRef<HTMLInputElement>(null);
  const submittingRef = useRef(false);
  const soundOnRef = useRef(true);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasHydratedCart = useRef(false);
  const hydratedStoreIdRef = useRef<string | null>(null);

  // Preferencia de pitido guardada en este equipo
  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(SOUND_STORAGE_KEY);
      if (stored === "off") {
        soundOnRef.current = false;
        setSoundOn(false);
      }
    } catch {
      // localStorage no disponible
    }
  }, []);

  const toggleSound = useCallback(() => {
    setSoundOn((prev) => {
      const next = !prev;
      soundOnRef.current = next;
      try {
        window.localStorage.setItem(SOUND_STORAGE_KEY, next ? "on" : "off");
      } catch {
        // ignorar
      }
      if (next) playScanTone("ok");
      return next;
    });
    searchInputRef.current?.focus();
  }, []);

  useEffect(() => {
    return subscribeSyncEngine(setSyncState);
  }, []);

  const activeStore = useLiveQuery(async () => {
    const cfg = await getLocalStoreConfig();
    return cfg ?? DEFAULT_STORE_INFO;
  }, []);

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

  const resolvedStore = activeStore ?? DEFAULT_STORE_INFO;
  const brandColor = normalizeHexColor(resolvedStore.primaryColor);
  const brandContrast = getContrastTextForHex(brandColor);
  const effectiveTicketWidth: 58 | 80 =
    ticketWidthOverride ?? (resolvedStore.ticketWidthMm === 58 ? 58 : 80);

  const hasLinkedMpTerminal = Boolean(
    resolvedStore.mpTerminalId && resolvedStore.mpHasAccessToken !== false
  );
  const isMpInPdvMode =
    hasLinkedMpTerminal && resolvedStore.mpOperatingMode !== "STANDALONE";
  // Si hay terminal Point vinculada, Efectivo, Tarjeta y Pago Mixto SIEMPRE pasan por Point
  // (nunca cerrar la venta automáticamente sin confirmación real 'processed' aunque esté en STANDALONE u offline)
  const canUseMercadoPagoPoint =
    hasLinkedMpTerminal &&
    (paymentMethod === "cash" ||
      paymentMethod === "card" ||
      paymentMethod === "mixed");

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
  }

  // Lectura reactiva 100% local desde IndexedDB (Dexie.js)
  const localProducts = useLiveQuery(async () => {
    const all = await posDb.products.toArray();
    return all
      .filter((p) => p.isActive)
      .sort((a, b) => a.name.localeCompare(b.name, "es-CL"));
  }, []);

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

  // Autocompletado bajo demanda: solo aparece mientras se escribe en la barra
  const looksLikeBarcode = /^\d{6,}$/.test(searchQuery.trim());
  const suggestions = useMemo(() => {
    const normalized = normalizeSearch(searchQuery);
    if (!normalized) return [];
    const startsWith: LocalProduct[] = [];
    const contains: LocalProduct[] = [];
    for (const p of filteredProducts) {
      if (normalizeSearch(p.name).startsWith(normalized)) startsWith.push(p);
      else contains.push(p);
    }
    return [...startsWith, ...contains].slice(0, MAX_SUGGESTIONS);
  }, [filteredProducts, searchQuery]);

  const showSuggestions =
    suggestOpen && searchQuery.trim().length > 0 && suggestions.length > 0;
  const showNoResults =
    suggestOpen &&
    searchQuery.trim().length > 0 &&
    suggestions.length === 0 &&
    !looksLikeBarcode;

  // Totales CLP + desglose exacto IVA 19%
  const totalGross = useMemo(
    () => cart.reduce((sum, line) => sum + getCartLineTotal(line), 0),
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

  const mpChargeAmount =
    paymentMethod === "mixed" ? mixedCardRemaining : totalGross;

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

  const canConfirmSale =
    cart.length > 0 &&
    totalGross > 0 &&
    !hasInvalidCartLine &&
    !isSubmitting &&
    (paymentMethod === "card" ||
      (paymentMethod === "cash" && parsedCashReceived >= totalGross) ||
      (paymentMethod === "mixed" && isMixedCashValid) ||
      (paymentMethod === "credit" && selectedCreditCustomer !== null));

  const flashFeedback = useCallback(
    (type: "success" | "error", text: string) => {
      setFeedback({ type, text });

      // Pitido + destello sutil en la barra de escaneo
      const kind = type === "success" ? "ok" : "error";
      if (soundOnRef.current) playScanTone(kind);
      setScanFlash(kind);
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
      flashTimerRef.current = setTimeout(() => setScanFlash(null), 420);
    },
    []
  );

  const startMercadoPagoPointCharge = useCallback(() => {
    if (!canConfirmSale || !hasLinkedMpTerminal) return;
    const browserOffline =
      typeof navigator !== "undefined" && !navigator.onLine;
    if (!syncState.isOnline || browserOffline) {
      flashFeedback(
        "error",
        "❌ No se pudo conectar con la máquina Point (revisa Wi-Fi/4G o Modo PDV de la terminal)"
      );
      return;
    }
    setMpPointModalOpen(true);
  }, [canConfirmSale, hasLinkedMpTerminal, syncState.isOnline, flashFeedback]);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    };
  }, []);

  // Al cambiar el texto, la primera coincidencia queda seleccionada
  useEffect(() => {
    setActiveIndex(0);
  }, [searchQuery]);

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

  // Alternar o fijar el modo de la terminal Mercado Pago Point (PDV <-> Manual / STANDALONE)
  const setPointModeInCaja = useCallback(
    async (
      targetMode: "PDV" | "STANDALONE",
      reason: "manual_toggle" | "online_reconnect" = "manual_toggle"
    ) => {
      if (!resolvedStore.mpTerminalId || !syncState.isOnline) return;
      if (switchingMpMode) return;

      setSwitchingMpMode(true);
      try {
        const res = await fetch("/api/mercadopago/terminal-mode", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          cache: "no-store",
          body: JSON.stringify({
            terminalId: resolvedStore.mpTerminalId,
            operatingMode: targetMode,
          }),
        });
        const data = (await res.json().catch(() => null)) as
          | { ok?: boolean; error?: string; mpOperatingMode?: "PDV" | "STANDALONE" }
          | null;

        if (!res.ok || !data?.ok) {
          if (reason === "manual_toggle") {
            flashFeedback(
              "error",
              data?.error ??
                "No fue posible cambiar el modo de la máquina Point."
            );
          }
          return;
        }

        const appliedMode = data.mpOperatingMode ?? targetMode;
        const nextStore: LocalStoreInfo = {
          ...resolvedStore,
          mpOperatingMode: appliedMode,
        };
        await saveLocalStoreConfig(nextStore);

        flashFeedback(
          "success",
          reason === "online_reconnect"
            ? "📡 Internet recuperado: Point conectada en Modo PDV"
            : appliedMode === "PDV"
              ? "✓ Point cambiada a Modo PDV"
              : "✓ Point cambiada a Modo Manual"
        );
      } catch {
        if (reason === "manual_toggle") {
          flashFeedback("error", "Sin conexión para conectar la máquina Point.");
        }
      } finally {
        setSwitchingMpMode(false);
      }
    },
    [resolvedStore, syncState.isOnline, switchingMpMode, flashFeedback]
  );

  // Auto-reconexión a PDV al recuperar conexión a internet (offline -> online)
  const prevOnlineRef = useRef<boolean>(syncState.isOnline);
  const setPointModeRef = useRef(setPointModeInCaja);
  setPointModeRef.current = setPointModeInCaja;

  useEffect(() => {
    const wasOnline = prevOnlineRef.current;
    prevOnlineRef.current = syncState.isOnline;

    if (!wasOnline && syncState.isOnline && hasLinkedMpTerminal) {
      void setPointModeRef.current("PDV", "online_reconnect");
    }
  }, [syncState.isOnline, hasLinkedMpTerminal]);

  const handleCloseCompletedSaleModal = useCallback(() => {
    setCompletedSale(null);
  }, []);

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
    []
  );

  const confirmBulkProductToCart = useCallback(
    (product: LocalProduct, weightKg: number, exactAmountOverride?: number) => {
      const cleanKg = Math.round(weightKg * 1000) / 1000;
      if (!Number.isFinite(cleanKg) || cleanKg <= 0) {
        flashFeedback("error", "Ingresa un peso en kg o monto en pesos mayor a 0.");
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
    [flashFeedback]
  );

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
    []
  );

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
    [restockModal, restockQtyInput, restockSaving, syncState.isOnline, flashFeedback]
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
      if (!isUnlimited && (product.stock <= 0 || currentQty + 1 > product.stock)) {
        openRestockModal(product, currentQty + 1);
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
    [cart, cartQtyByProduct, flashFeedback, openBulkWeightModal, openRestockModal]
  );

  const updateCartQuantity = useCallback(
    (productId: number, nextQuantity: number) => {
      const product = productsById.get(productId);
      const isBulk = Boolean(product?.isBulk);
      const isUnlimited = Boolean(product?.unlimitedStock);
      const maxStock = product?.stock ?? 0;

      if (!Number.isFinite(nextQuantity)) return;

      if (!isBulk && !Number.isInteger(nextQuantity)) {
        flashFeedback(
          "error",
          "Solo cantidades enteras para este producto."
        );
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
            openRestockModal(product, normalizedQty);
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
    [productsById, flashFeedback, openRestockModal]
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
        setSuggestOpen(false);
        return;
      }

      // 2° Enter agrega la coincidencia resaltada del autocompletado
      //    (un código numérico largo desconocido nunca se asocia a otro producto)
      const picked = looksLikeBarcode
        ? undefined
        : suggestions[Math.min(activeIndex, suggestions.length - 1)];
      if (picked) {
        addProductToCart(picked);
        setSearchQuery("");
        setSuggestOpen(false);
        return;
      }

      flashFeedback("error", `Producto no encontrado: "${raw}"`);
      searchInputRef.current?.select();
    },
    [
      searchQuery,
      localProducts,
      looksLikeBarcode,
      suggestions,
      activeIndex,
      addProductToCart,
      flashFeedback,
    ]
  );

  const selectSuggestion = useCallback(
    (product: LocalProduct) => {
      addProductToCart(product);
      setSearchQuery("");
      setSuggestOpen(false);
    },
    [addProductToCart]
  );

  const handleConfirmSale = useCallback(
    async (overrideCardType?: CardType | null, mpReceiptIssued = false) => {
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
      if (!Number.isFinite(line.quantity) || line.quantity <= 0) {
        flashFeedback(
          "error",
          `Cantidad inválida para "${line.name}".`
        );
        return;
      }
      if (!line.isBulk && !Number.isInteger(line.quantity)) {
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
      if (!prod.unlimitedStock) {
        const required = line.isBulk ? Math.ceil(line.quantity) : line.quantity;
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
        lines: cart.map((line) => ({
          productId: line.productId,
          quantity: line.quantity,
          lineTotalGrossOverride: line.lineTotalGrossOverride,
        })),
        paymentMethod,
        cardType: effectiveCardType,
        cashReceived: paymentMethod === "cash" ? parsedCashReceived : null,
        mixedCashAmount: paymentMethod === "mixed" ? parsedMixedCash : null,
        creditCustomerId:
          paymentMethod === "credit" ? selectedCreditCustomer?.id ?? null : null,
        mpReceiptIssued,
      });

      setCompletedSale(savedSale);
      clearDraftCartStorage(draftStoreId ?? savedSale.storeId);
      setCart([]);
      setCashReceivedInput("");
      setMixedCashInput("");
      setSelectedCreditCustomerId(null);
      setCreditCustomerSearch("");
      setQuickCustomerOpen(false);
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
    selectedCreditCustomer,
    totalGross,
    productsById,
    flashFeedback,
    draftStoreId,
  ]);

  async function handleCreateQuickCreditCustomer() {
    const cleanName = quickCustomerName.trim();
    if (!cleanName) {
      flashFeedback("error", "Ingresa el nombre del cliente de fiado.");
      return;
    }

    setCreatingQuickCustomer(true);
    try {
      const clientId = crypto.randomUUID();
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
      flashFeedback("success", `Cliente "${createdCustomer.name}" listo para fiar.`);
    } finally {
      setCreatingQuickCustomer(false);
    }
  }

  // Atajos de teclado de caja rápida: F2, F12, +, -, Escape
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
    startMercadoPagoPointCharge,
    handleConfirmSale,
    handleCloseCompletedSaleModal,
    updateCartQuantity,
  ]);

  const isCatalogLoading = localProducts === undefined;
  const isCatalogEmpty = !isCatalogLoading && (localProducts?.length ?? 0) === 0;
  const cartItemsCount = cart.length;
  const cartUnits = cart.reduce(
    (sum, l) => sum + (l.isBulk ? 1 : l.quantity),
    0
  );

  const scanBoxClass =
    scanFlash === "ok"
      ? "border-emerald-600 bg-emerald-50 ring-4 ring-emerald-600/25"
      : scanFlash === "error"
        ? "border-red-600 bg-red-50 ring-4 ring-red-600/20"
        : "border-slate-300 bg-slate-50 focus:border-royal focus:bg-white focus:ring-4 focus:ring-royal/15";

  const kbdClass =
    "rounded-md border border-slate-300 bg-white px-1.5 py-0.5 font-mono text-xs font-bold text-slate-800";

  return (
    <div className="mx-auto grid max-w-[1700px] grid-cols-1 lg:h-[calc(100dvh-4rem)] lg:grid-cols-[minmax(0,1fr)_minmax(420px,480px)]">
      {/* ZONA IZQUIERDA: barra de escaneo gigante + carrito */}
      <section className="flex min-h-0 flex-col bg-canvas lg:overflow-hidden">
        {/* Barra de escaneo / búsqueda siempre enfocada (pistola láser) */}
        <div className="relative z-20 border-b border-slate-200 bg-white px-4 pt-4 pb-3 shadow-xs sm:px-5 sm:pt-5">
          <form
            onSubmit={handleSearchSubmit}
            role="search"
            className="flex items-stretch gap-3"
          >
            <div className="relative min-w-0 flex-1">
              <label htmlFor="scan-input" className="sr-only">
                Escanear código de barras o buscar producto por nombre
              </label>
              <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-5 text-slate-500">
                <Search className="h-7 w-7" aria-hidden="true" />
              </div>
              <input
                id="scan-input"
                ref={searchInputRef}
                type="text"
                role="combobox"
                aria-expanded={showSuggestions}
                aria-controls="scan-suggestions"
                aria-autocomplete="list"
                aria-activedescendant={
                  showSuggestions && suggestions[activeIndex]
                    ? `scan-opt-${suggestions[activeIndex].id}`
                    : undefined
                }
                name="scan"
                value={searchQuery}
                spellCheck={false}
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                enterKeyHint="search"
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setSuggestOpen(true);
                }}
                onFocus={() => setSuggestOpen(true)}
                onBlur={() => setSuggestOpen(false)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown" && suggestions.length > 0) {
                    e.preventDefault();
                    setSuggestOpen(true);
                    setActiveIndex((i) => Math.min(i + 1, suggestions.length - 1));
                  } else if (e.key === "ArrowUp" && suggestions.length > 0) {
                    e.preventDefault();
                    setActiveIndex((i) => Math.max(i - 1, 0));
                  }
                }}
                placeholder="Escanea un producto o escribe su nombre…"
                className={`h-16 w-full rounded-2xl border-[3px] pr-32 pl-16 text-xl font-bold text-ink transition-colors duration-150 placeholder:font-medium placeholder:text-slate-500 focus:outline-none sm:h-20 sm:text-2xl ${scanBoxClass}`}
              />

              <div className="absolute inset-y-0 right-3 flex items-center gap-1">
                {searchQuery && (
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setSearchQuery("");
                      setSuggestOpen(false);
                      searchInputRef.current?.focus();
                    }}
                    className="flex h-11 w-11 cursor-pointer items-center justify-center rounded-xl text-slate-600 hover:bg-slate-200 hover:text-ink"
                    aria-label="Limpiar búsqueda"
                  >
                    <X className="h-6 w-6" aria-hidden="true" />
                  </button>
                )}
                <span className="hidden rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-extrabold text-slate-700 sm:inline">
                  F2
                </span>
              </div>

              {/* Autocompletado flotante (solo mientras se escribe) */}
              {showSuggestions && (
                <div
                  onMouseDown={(e) => e.preventDefault()}
                  className="absolute top-full right-0 left-0 z-30 mt-2 overflow-hidden rounded-2xl border border-slate-300 bg-white shadow-2xl"
                >
                  <ul
                    id="scan-suggestions"
                    role="listbox"
                    aria-label="Productos encontrados"
                    className="max-h-[min(26rem,55vh)] overflow-y-auto overscroll-contain"
                  >
                    {suggestions.map((p, i) => {
                      const inCart = cartQtyByProduct.get(p.id) ?? 0;
                      const isUnlimited = Boolean(p.unlimitedStock);
                      const isBulk = Boolean(p.isBulk);
                      const available = Math.max(0, p.stock - inCart);
                      const isActive = i === activeIndex;
                      return (
                        <li
                          key={p.id}
                          id={`scan-opt-${p.id}`}
                          role="option"
                          aria-selected={isActive}
                          className="border-b border-slate-100 last:border-b-0"
                        >
                          <button
                            type="button"
                            tabIndex={-1}
                            onClick={() => selectSuggestion(p)}
                            onMouseEnter={() => setActiveIndex(i)}
                            className={`flex w-full cursor-pointer items-center justify-between gap-4 px-5 py-3.5 text-left ${
                              isActive ? "bg-blue-50" : "bg-white"
                            }`}
                          >
                            <span className="min-w-0">
                              <span
                                className={`block truncate text-lg font-bold ${
                                  !isUnlimited && available === 0
                                    ? "text-slate-500"
                                    : "text-ink"
                                }`}
                              >
                                {p.name}
                              </span>
                              <span className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm text-slate-600">
                                <span className="font-mono">
                                  {p.barcode ?? "Granel / sin código"}
                                </span>
                                {isUnlimited ? (
                                  <span className="rounded-md bg-blue-100 px-2 py-0.5 font-bold text-blue-800">
                                    ∞ Ilimitado
                                  </span>
                                ) : (
                                  <span
                                    className={`rounded-md px-2 py-0.5 font-bold tabular-nums ${
                                      available === 0
                                        ? "bg-red-100 text-red-800"
                                        : available <= p.minStock
                                          ? "bg-amber-100 text-amber-900"
                                          : "bg-slate-100 text-slate-700"
                                    }`}
                                  >
                                    {available === 0
                                      ? "Sin stock"
                                      : `Stock ${available}`}
                                  </span>
                                )}
                                {isBulk && (
                                  <span className="rounded-md bg-emerald-100 px-2 py-0.5 font-bold text-emerald-900">
                                    ⚖️ Por kilo
                                  </span>
                                )}
                              </span>
                            </span>
                            <span className="shrink-0 text-right">
                              <span className="block text-3xl leading-none font-black tracking-tight text-ink tabular-nums">
                                {formatCLP(p.salePriceGross)}
                              </span>
                              {isBulk && (
                                <span className="mt-0.5 block text-xs font-bold text-emerald-800">
                                  por kg
                                </span>
                              )}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-slate-200 bg-slate-50 px-5 py-2 text-xs font-medium text-slate-600">
                    <span>
                      <kbd className={kbdClass}>↑</kbd>{" "}
                      <kbd className={kbdClass}>↓</kbd> moverse
                    </span>
                    <span>
                      <kbd className={kbdClass}>Enter</kbd> agregar
                    </span>
                    <span>
                      <kbd className={kbdClass}>Esc</kbd> cerrar
                    </span>
                  </div>
                </div>
              )}

              {showNoResults && (
                <div
                  onMouseDown={(e) => e.preventDefault()}
                  className="absolute top-full right-0 left-0 z-30 mt-2 rounded-2xl border border-slate-300 bg-white px-5 py-4 shadow-2xl"
                >
                  <p className="text-base font-bold text-ink">
                    Sin coincidencias para “{searchQuery.trim()}”
                  </p>
                  <p className="mt-0.5 text-sm text-slate-600">
                    Prueba con otra palabra o escanea el código de barras.
                  </p>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => setCameraScannerOpen(true)}
              title="Escanear código de barras con la cámara del celular o tablet"
              className="flex h-16 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-2xl border-[3px] border-slate-300 bg-white px-4 text-base font-extrabold text-ink hover:border-royal hover:bg-blue-50 active:bg-blue-100 sm:h-20 sm:px-5"
            >
              <span aria-hidden="true" className="text-2xl">
                📷
              </span>
              <span className="hidden xl:inline">Cámara</span>
              <span className="sr-only xl:hidden">Escanear con la cámara</span>
            </button>
          </form>

          {/* Atajos + aviso de último escaneo */}
          <div className="mt-3 flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-medium text-slate-600">
              <span>
                <kbd className={kbdClass}>F2</kbd> Buscar
              </span>
              <span>
                <kbd className={kbdClass}>+</kbd>{" "}
                <kbd className={kbdClass}>-</kbd> Cantidad
              </span>
              <span>
                <kbd className={kbdClass}>F12</kbd> Cobrar
              </span>
              <button
                type="button"
                onClick={toggleSound}
                aria-pressed={soundOn}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-0.5 font-semibold text-slate-700 hover:bg-slate-100"
              >
                {soundOn ? (
                  <Volume2 className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <VolumeX className="h-4 w-4" aria-hidden="true" />
                )}
                Pitido {soundOn ? "activado" : "silenciado"}
              </button>

              {hasLinkedMpTerminal && (
                <button
                  type="button"
                  disabled={!syncState.isOnline || switchingMpMode}
                  onClick={() =>
                    void setPointModeInCaja(
                      isMpInPdvMode ? "STANDALONE" : "PDV",
                      "manual_toggle"
                    )
                  }
                  title={
                    isMpInPdvMode
                      ? "Terminal Point en Modo PDV. Clic para cambiar a Modo Manual (Standalone)."
                      : "Terminal Point en Modo Manual (Standalone). Clic para volver a Modo PDV."
                  }
                  className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-extrabold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                    isMpInPdvMode
                      ? "border-sky-300 bg-sky-50 text-sky-900 hover:bg-sky-100"
                      : "border-amber-400 bg-amber-50 text-amber-950 hover:bg-amber-100"
                  }`}
                >
                  {switchingMpMode ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : isMpInPdvMode ? (
                    <Radio className="h-3.5 w-3.5 text-sky-600" />
                  ) : (
                    <Smartphone className="h-3.5 w-3.5 text-amber-600" />
                  )}
                  <span>
                    {switchingMpMode
                      ? "Cambiando..."
                      : isMpInPdvMode
                        ? "Point: PDV"
                        : "Point: Manual"}
                  </span>
                </button>
              )}
            </div>

            <div aria-live="polite" className="min-h-8">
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
              {!feedback && isCatalogLoading && (
                <span className="text-slate-600">Cargando catálogo local…</span>
              )}
              {!feedback && isCatalogEmpty && (
                <button
                  type="button"
                  onClick={() => void runSyncCycle()}
                  className="cursor-pointer rounded-lg bg-royal px-3 py-1 text-sm font-bold text-white hover:bg-deep"
                >
                  Catálogo vacío: sincronizar ahora
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Carrito de venta */}
        <div className="min-h-64 flex-1 overflow-y-auto px-4 py-5 sm:px-5">
          <div className="mb-4 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <h1 className="text-2xl font-black tracking-tight text-ink">
                Carrito
              </h1>
              <span
                className="rounded-full px-3 py-0.5 text-sm font-extrabold tabular-nums"
                style={{ backgroundColor: brandColor, color: brandContrast }}
              >
                {cart.some((l) => l.isBulk)
                  ? `${cartItemsCount} ${cartItemsCount === 1 ? "ítem" : "ítems"}`
                  : `${cartUnits} ${cartUnits === 1 ? "unidad" : "unidades"}`}
              </span>
            </div>
            {cart.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  clearDraftCartStorage(draftStoreId);
                  setCart([]);
                  setCashReceivedInput("");
                  searchInputRef.current?.focus();
                }}
                className="cursor-pointer rounded-xl px-4 py-2.5 text-sm font-bold text-red-700 hover:bg-red-50"
              >
                Vaciar carrito
              </button>
            )}
          </div>

          {cart.length === 0 ? (
            <div className="flex min-h-64 flex-col items-center justify-center rounded-3xl border-2 border-dashed border-slate-300 bg-white px-6 py-12 text-center">
              <Barcode
                className="h-14 w-14 stroke-[1.5] text-slate-300"
                aria-hidden="true"
              />
              <p className="mt-3 text-xl font-black text-ink">
                Escanea o busca un producto
              </p>
            </div>
          ) : (
            <ul className="space-y-3">
              {cart.map((line) => {
                const product = productsById.get(line.productId);
                const isUnlimited = Boolean(
                  product?.unlimitedStock ?? line.unlimitedStock
                );
                const maxStock = product?.stock ?? line.quantity;
                const touched = lastTouchedProductId === line.productId;
                const lineTotal = getCartLineTotal(line);

                return (
                  <li
                    key={line.productId}
                    className={`flex flex-wrap items-center gap-x-5 gap-y-3 rounded-2xl border-2 bg-white p-4 transition-colors duration-300 ${
                      touched
                        ? "border-emerald-600 bg-emerald-50/60"
                        : "border-slate-200"
                    }`}
                  >
                    <div className="min-w-0 flex-1 basis-60">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="line-clamp-2 text-lg leading-snug font-bold text-ink">
                          {line.name}
                        </p>
                        {line.isBulk && (
                          <span className="rounded-md bg-emerald-100 px-2 py-0.5 text-xs font-extrabold text-emerald-900">
                            ⚖️ Granel
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-sm text-slate-600 tabular-nums">
                        {line.isBulk
                          ? `${formatCLP(line.unitPriceGross)} /kg · ${formatWeightKg(line.quantity)} kg`
                          : `${formatCLP(line.unitPriceGross)} c/u`}
                      </p>
                    </div>

                    {line.isBulk ? (
                      <div className="flex items-center gap-2">
                        <div className="relative">
                          <input
                            type="number"
                            step="0.05"
                            min="0.001"
                            inputMode="decimal"
                            name={`qty-${line.productId}`}
                            aria-label={`Peso en kg de ${line.name}`}
                            autoComplete="off"
                            value={line.quantity}
                            onChange={(e) => {
                              const val = Number.parseFloat(
                                e.target.value.replace(",", ".")
                              );
                              if (!Number.isNaN(val) && val > 0) {
                                updateCartQuantity(line.productId, val);
                              }
                            }}
                            className="h-12 w-24 rounded-xl border-2 border-emerald-400 bg-white pr-7 pl-2 text-right text-lg font-black text-ink tabular-nums focus:border-royal focus:outline-none focus:ring-4 focus:ring-royal/15"
                          />
                          <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-xs font-extrabold text-slate-500">
                            kg
                          </span>
                        </div>
                        {product && (
                          <button
                            type="button"
                            onClick={() => openBulkWeightModal(product, line)}
                            className="inline-flex h-12 cursor-pointer items-center gap-1.5 rounded-xl border-2 border-emerald-600 bg-emerald-50 px-3 text-sm font-extrabold text-emerald-900 hover:bg-emerald-100"
                            title="Ingresar peso en kg o monto exacto en pesos ($)"
                          >
                            <Scale className="h-4 w-4" aria-hidden="true" />
                            <span>kg / $</span>
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            updateCartQuantity(line.productId, line.quantity - 1)
                          }
                          className="flex h-12 w-12 cursor-pointer items-center justify-center rounded-xl border-2 border-slate-300 bg-white text-ink hover:bg-slate-100 active:bg-slate-200"
                          aria-label={`Restar una unidad de ${line.name}`}
                        >
                          <Minus className="h-5 w-5" aria-hidden="true" />
                        </button>
                        <input
                          type="number"
                          min={1}
                          max={isUnlimited ? undefined : maxStock}
                          inputMode="numeric"
                          name={`qty-${line.productId}`}
                          aria-label={`Cantidad de ${line.name}`}
                          autoComplete="off"
                          value={line.quantity}
                          onChange={(e) => {
                            const val = Number.parseInt(e.target.value, 10);
                            if (!Number.isNaN(val)) {
                              updateCartQuantity(line.productId, val);
                            }
                          }}
                          className="h-12 w-16 rounded-xl border-2 border-slate-300 bg-white text-center text-xl font-black text-ink tabular-nums focus:border-royal focus:outline-none focus:ring-4 focus:ring-royal/15"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            updateCartQuantity(line.productId, line.quantity + 1)
                          }
                          className="flex h-12 w-12 cursor-pointer items-center justify-center rounded-xl border-2 border-slate-300 bg-white text-ink hover:bg-slate-100 active:bg-slate-200"
                          aria-label={`Sumar una unidad de ${line.name}`}
                        >
                          <Plus className="h-5 w-5" aria-hidden="true" />
                        </button>
                      </div>
                    )}

                    <div className="w-32 text-right text-2xl font-black text-ink tabular-nums">
                      {formatCLP(lineTotal)}
                    </div>

                    <button
                      type="button"
                      onClick={() => removeCartLine(line.productId)}
                      className="flex h-12 w-12 cursor-pointer items-center justify-center rounded-xl text-slate-600 hover:bg-red-50 hover:text-red-700"
                      aria-label={`Quitar ${line.name} del carrito`}
                    >
                      <Trash2 className="h-5 w-5" aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>

      {/* ZONA DERECHA: panel de cobro */}
      <aside
        aria-label="Panel de cobro"
        className="flex min-h-0 flex-col border-t-2 border-slate-200 bg-white lg:overflow-hidden lg:border-t-0 lg:border-l"
      >
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 sm:p-5">
          {/* Total a cobrar (Neto + IVA 19% = Total) */}
          <div className="rounded-2xl bg-ink px-5 py-4 text-white">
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
            <div className="mt-2 text-base font-bold text-slate-300">
              Total a cobrar
            </div>
            <div
              aria-live="polite"
              className="text-6xl leading-none font-black tracking-tight tabular-nums"
            >
              {formatCLP(taxBreakdown.totalAmount)}
            </div>
          </div>

          {/* Medio de pago */}
          <div role="group" aria-label="Medio de pago" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {PAYMENT_OPTIONS.map(({ id, label, icon: Icon }) => {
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
                    if (id !== "credit") {
                      setQuickCustomerOpen(false);
                    }
                    if (id === "card" || id === "mixed") {
                      setCardType((prev) => prev || "debit");
                    }
                    if (id === "mixed") {
                      setTimeout(() => mixedCashInputRef.current?.focus(), 20);
                    }
                  }}
                  className={`flex h-[4.5rem] cursor-pointer flex-col items-center justify-center gap-1 rounded-2xl border-2 px-1.5 text-sm font-extrabold transition-colors ${
                    selected
                      ? id === "credit"
                        ? "border-amber-600 bg-amber-600 text-white shadow-sm"
                        : "border-royal bg-royal text-white shadow-sm"
                      : "border-slate-300 bg-white text-ink hover:border-royal hover:bg-blue-50 active:bg-blue-100"
                  }`}
                >
                  <Icon className="h-5 w-5" aria-hidden="true" />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>

          {/* Fiado: selector o alta rápida de cliente */}
          {paymentMethod === "credit" && (
            <div className="space-y-3 rounded-2xl border-2 border-amber-300 bg-amber-50/70 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-black text-amber-950">
                  📒 Cuenta de Fiado
                </span>
                <button
                  type="button"
                  onClick={() => setQuickCustomerOpen((v) => !v)}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-amber-600 px-2.5 py-1 text-xs font-black text-white hover:bg-amber-700"
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  {quickCustomerOpen ? "Cancelar" : "+ Cliente rápido"}
                </button>
              </div>

              {quickCustomerOpen ? (
                <div className="space-y-2 rounded-xl border border-amber-300 bg-white p-3">
                  <input
                    type="text"
                    value={quickCustomerName}
                    onChange={(e) => setQuickCustomerName(e.target.value)}
                    placeholder="Nombre completo del cliente *"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-900 focus:border-amber-600 focus:outline-none"
                  />
                  <input
                    type="text"
                    value={quickCustomerPhone}
                    onChange={(e) => setQuickCustomerPhone(e.target.value)}
                    placeholder="Teléfono / WhatsApp (opcional)"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-amber-600 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={creatingQuickCustomer || !quickCustomerName.trim()}
                    onClick={() => void handleCreateQuickCreditCustomer()}
                    className="w-full cursor-pointer rounded-lg bg-slate-900 py-2 text-xs font-black text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    {creatingQuickCustomer
                      ? "Creando cliente..."
                      : "Guardar y Seleccionar"}
                  </button>
                </div>
              ) : selectedCreditCustomer ? (
                <div className="space-y-2 rounded-xl border-2 border-amber-500 bg-white p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-base font-black text-slate-950">
                        {selectedCreditCustomer.name}
                      </div>
                      {selectedCreditCustomer.phone && (
                        <div className="text-xs font-medium text-slate-500">
                          Tel: {selectedCreditCustomer.phone}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedCreditCustomerId(null)}
                      className="cursor-pointer rounded-lg border border-slate-200 px-2 py-1 text-xs font-bold text-slate-600 hover:bg-slate-100"
                    >
                      Cambiar
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-2 rounded-lg bg-amber-50 p-2.5 text-xs tabular-nums">
                    <div>
                      <div className="text-amber-900/70 font-semibold">
                        Deuda actual
                      </div>
                      <div className="text-base font-black text-slate-900">
                        {formatCLP(selectedCreditCustomer.currentBalance)}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-amber-900/70 font-semibold">
                        Nuevo saldo
                      </div>
                      <div className="text-base font-black text-amber-800">
                        {formatCLP(
                          selectedCreditCustomer.currentBalance + totalGross
                        )}
                      </div>
                    </div>
                  </div>

                  {selectedCreditCustomer.creditLimit > 0 &&
                    selectedCreditCustomer.currentBalance + totalGross >
                      selectedCreditCustomer.creditLimit && (
                      <div className="rounded-lg bg-red-50 px-2.5 py-1.5 text-xs font-bold text-red-800">
                        ⚠️ Supera su tope sugerido (
                        {formatCLP(selectedCreditCustomer.creditLimit)}). Puedes
                        confirmar igualmente si lo autorizas.
                      </div>
                    )}
                </div>
              ) : (
                <div className="space-y-2">
                  <input
                    type="text"
                    value={creditCustomerSearch}
                    onChange={(e) => setCreditCustomerSearch(e.target.value)}
                    placeholder="Buscar cliente por nombre o teléfono..."
                    className="w-full rounded-xl border-2 border-amber-300 bg-white px-3 py-2 text-sm font-bold text-slate-900 focus:border-amber-600 focus:outline-none"
                  />
                  {filteredCreditCustomers.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-amber-300 bg-white p-3 text-center text-xs font-semibold text-slate-500">
                      No se encontraron clientes. Crea uno rápido con el botón{" "}
                      <strong>+ Cliente rápido</strong>.
                    </div>
                  ) : (
                    <ul className="max-h-40 space-y-1 overflow-y-auto">
                      {filteredCreditCustomers.map((c) => (
                        <li key={c.id}>
                          <button
                            type="button"
                            onClick={() => setSelectedCreditCustomerId(c.id)}
                            className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-left text-xs hover:border-amber-500 hover:bg-amber-50"
                          >
                            <span className="truncate font-extrabold text-slate-900">
                              {c.name}
                            </span>
                            <span
                              className={`shrink-0 rounded-full px-2 py-0.5 font-black tabular-nums ${
                                c.currentBalance > 0
                                  ? "bg-amber-100 text-amber-900"
                                  : "bg-emerald-100 text-emerald-800"
                              }`}
                            >
                              {c.currentBalance > 0
                                ? `Debe ${formatCLP(c.currentBalance)}`
                                : "Al día"}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Tarjeta: Débito / Crédito */}
          {paymentMethod === "card" && (
            <div className="rounded-2xl border-2 border-slate-200 bg-canvas p-3">
              <div className="grid grid-cols-2 gap-2.5">
                {(["debit", "credit"] as const).map((ct) => {
                  const active = cardType === ct;
                  return (
                    <button
                      key={ct}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setCardType(ct)}
                      className={`flex h-14 cursor-pointer items-center justify-center gap-2 rounded-xl border-2 text-lg font-extrabold transition-colors ${
                        active
                          ? "border-pizarra bg-pizarra text-white"
                          : "border-slate-300 bg-white text-ink hover:border-slate-500"
                      }`}
                    >
                      <CreditCard className="h-5 w-5" aria-hidden="true" />
                      {CARD_TYPE_LABELS[ct]}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Pago mixto: efectivo + tarjeta */}
          {paymentMethod === "mixed" && (
            <div className="space-y-3 rounded-2xl border-2 border-slate-200 bg-canvas p-3.5">
              <div className="flex items-center gap-3">
                <label
                  htmlFor="mixed-cash-amount"
                  className="shrink-0 text-sm font-bold text-ink"
                >
                  Paga en efectivo
                </label>
                <div className="relative flex-1">
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 left-4 flex items-center text-xl font-bold text-slate-500"
                  >
                    $
                  </span>
                  <input
                    id="mixed-cash-amount"
                    name="mixed-cash"
                    ref={mixedCashInputRef}
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    value={mixedCashInput}
                    onChange={(e) =>
                      setMixedCashInput(e.target.value.replace(/[^\d]/g, ""))
                    }
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && canConfirmSale) {
                        e.preventDefault();
                        if (canUseMercadoPagoPoint) {
                          startMercadoPagoPointCharge();
                        } else {
                          void handleConfirmSale();
                        }
                      }
                    }}
                    placeholder={
                      totalGross > 1000
                        ? String(Math.floor(totalGross / 2 / 100) * 100)
                        : "0"
                    }
                    className="h-14 w-full rounded-xl border-2 border-slate-300 bg-white pr-4 pl-9 text-right text-2xl font-black text-ink tabular-nums focus:border-royal focus:outline-none focus:ring-4 focus:ring-royal/15"
                  />
                </div>
              </div>

              <div className="grid grid-cols-5 gap-1.5">
                {CHILEAN_BILLS.map((bill) => {
                  const disabledBill = totalGross <= bill;
                  return (
                    <button
                      key={bill}
                      type="button"
                      disabled={disabledBill}
                      onClick={() => setMixedCashInput(String(bill))}
                      className="h-11 cursor-pointer rounded-lg border-2 border-slate-300 bg-white text-xs font-extrabold text-ink tabular-nums hover:border-royal hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {formatCLP(bill)}
                    </button>
                  );
                })}
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                {(["debit", "credit"] as const).map((ct) => {
                  const active = cardType === ct;
                  return (
                    <button
                      key={ct}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setCardType(ct)}
                      className={`flex h-12 cursor-pointer items-center justify-center gap-1.5 rounded-xl border-2 text-sm font-extrabold transition-colors ${
                        active
                          ? "border-pizarra bg-pizarra text-white"
                          : "border-slate-300 bg-white text-ink hover:border-slate-500"
                      }`}
                    >
                      <CreditCard className="h-4 w-4" aria-hidden="true" />
                      Saldo con {CARD_TYPE_LABELS[ct]}
                    </button>
                  );
                })}
              </div>

              {totalGross > 0 && parsedMixedCash >= totalGross ? (
                <div
                  role="alert"
                  className="rounded-xl border-2 border-red-300 bg-red-50 px-3.5 py-2 text-sm font-bold text-red-800"
                >
                  Debe ser menor a {formatCLP(totalGross)}
                </div>
              ) : totalGross > 0 && parsedMixedCash > 0 ? (
                <div className="flex items-center justify-between gap-2 rounded-xl border-2 border-sky-600 bg-sky-50 px-4 py-2.5 text-sky-950">
                  <span className="text-sm font-bold">
                    Saldo {CARD_TYPE_LABELS[cardType]}
                  </span>
                  <span className="text-3xl leading-tight font-black text-sky-900 tabular-nums">
                    {formatCLP(mixedCardRemaining)}
                  </span>
                </div>
              ) : null}
            </div>
          )}

          {/* Efectivo: recibido, billetes y vuelto */}
          {paymentMethod === "cash" && (
            <div className="space-y-3">
              <div className="flex items-center gap-3">
                <label
                  htmlFor="cash-received"
                  className="shrink-0 text-sm font-bold text-ink"
                >
                  Efectivo recibido
                </label>
                <div className="relative flex-1">
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 left-4 flex items-center text-xl font-bold text-slate-500"
                  >
                    $
                  </span>
                  <input
                    id="cash-received"
                    name="cash-received"
                    ref={cashInputRef}
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    value={cashReceivedInput}
                    onChange={(e) =>
                      setCashReceivedInput(e.target.value.replace(/[^\d]/g, ""))
                    }
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && canConfirmSale) {
                        e.preventDefault();
                        if (canUseMercadoPagoPoint) {
                          startMercadoPagoPointCharge();
                        } else {
                          void handleConfirmSale();
                        }
                      }
                    }}
                    placeholder={totalGross > 0 ? String(totalGross) : "0"}
                    className="h-14 w-full rounded-xl border-2 border-slate-300 bg-white pr-4 pl-9 text-right text-2xl font-black text-ink tabular-nums focus:border-royal focus:outline-none focus:ring-4 focus:ring-royal/15"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  disabled={totalGross === 0}
                  onClick={() => setCashReceivedInput(String(totalGross))}
                  className="h-14 cursor-pointer rounded-xl border-2 border-emerald-700 bg-emerald-50 text-lg font-black text-emerald-900 hover:bg-emerald-100 active:bg-emerald-200 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Exacto
                </button>
                {CHILEAN_BILLS.map((bill) => (
                  <button
                    key={bill}
                    type="button"
                    disabled={totalGross === 0}
                    onClick={() => setCashReceivedInput(String(bill))}
                    className="h-14 cursor-pointer rounded-xl border-2 border-slate-300 bg-white text-lg font-extrabold text-ink tabular-nums hover:border-royal hover:bg-blue-50 active:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {formatCLP(bill)}
                  </button>
                ))}
              </div>

              <div aria-live="polite">
                {totalGross > 0 && cashShortfall > 0 && (
                  <div className="flex items-center justify-between rounded-xl border-2 border-red-300 bg-red-50 px-4 py-2.5 text-red-800">
                    <span className="text-sm font-bold">Falta efectivo</span>
                    <span className="text-2xl font-black tabular-nums">
                      {formatCLP(cashShortfall)}
                    </span>
                  </div>
                )}

                {totalGross > 0 && parsedCashReceived >= totalGross && (
                  <div className="flex items-center justify-between rounded-xl border-2 border-emerald-700 bg-emerald-50 px-4 py-2.5 text-emerald-950">
                    <span className="text-sm font-bold">Vuelto a entregar</span>
                    <span className="text-4xl leading-tight font-black text-emerald-900 tabular-nums">
                      {formatCLP(changeAmount)}
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Botón principal de cobro, siempre visible */}
        <div className="space-y-2 border-t-2 border-slate-200 bg-white p-4 sm:p-5">
          {canUseMercadoPagoPoint ? (
            <>
              <button
                type="button"
                disabled={!canConfirmSale}
                onClick={startMercadoPagoPointCharge}
                className={`flex h-[4.5rem] w-full cursor-pointer items-center justify-center gap-2.5 rounded-2xl px-4 text-lg font-black text-white shadow-md disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-700 disabled:shadow-none sm:text-xl ${
                  paymentMethod === "cash"
                    ? "bg-cta hover:bg-emerald-800 active:bg-emerald-900"
                    : "bg-sky-600 hover:bg-sky-700 active:bg-sky-800"
                }`}
              >
                <Smartphone className="h-6 w-6 shrink-0" aria-hidden="true" />
                <span className="truncate">
                  {paymentMethod === "mixed"
                    ? `📲 Cobrar en Point (Tarjeta + Efectivo)`
                    : `📲 Enviar cobro a Point · ${formatCLP(mpChargeAmount)}`}
                </span>
              </button>

              <button
                type="button"
                disabled={!canConfirmSale}
                onClick={() => void handleConfirmSale(null, false)}
                className="flex h-10 w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-xs font-extrabold text-slate-600 hover:border-slate-500 hover:bg-slate-50 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {isSubmitting
                    ? "Registrando cobro…"
                    : "Registrar solo en POS"}
                </span>
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={!canConfirmSale}
              onClick={() => void handleConfirmSale(null, false)}
              className="flex h-[4.5rem] w-full cursor-pointer items-center justify-center gap-3 rounded-2xl bg-cta px-5 text-2xl font-black text-white shadow-md hover:bg-emerald-800 active:bg-emerald-900 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-700 disabled:shadow-none"
            >
              <CheckCircle2 className="h-8 w-8" aria-hidden="true" />
              <span>
                {isSubmitting
                  ? "Registrando cobro…"
                  : `Cobrar ${formatCLP(totalGross)}`}
              </span>
              {!isSubmitting && (
                <kbd className="hidden rounded bg-black/25 px-2 py-0.5 font-mono text-xs font-bold xl:inline">
                  F12
                </kbd>
              )}
            </button>
          )}
        </div>
      </aside>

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
                {formatTimeCL(completedSale.soldAt)} ·{" "}
                {formatPaymentMethodDetail(
                  completedSale.paymentMethod,
                  completedSale.cardType
                )}
                {!syncState.isOnline ? " · Offline" : ""}
              </p>
              {completedSale.mpReceiptIssued && (
                <div className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-emerald-300 bg-emerald-50 px-3 py-1 text-xs font-extrabold text-emerald-900">
                  🧾 Boleta SII emitida en terminal Mercado Pago
                </div>
              )}
            </div>

            {completedSale.paymentMethod === "credit" && (
              <div className="mt-4 rounded-2xl border-2 border-amber-400 bg-amber-50 p-4 text-center">
                <div className="text-xs font-extrabold uppercase tracking-wider text-amber-900">
                  📒 Cargado a Cuenta Fiada
                </div>
                <div className="mt-1 text-xl font-black text-slate-950">
                  {completedSale.creditCustomerNameSnapshot ?? "Cliente Fiado"}
                </div>
                <div className="mt-1 text-3xl font-black text-amber-800 tabular-nums">
                  +{formatCLP(completedSale.totalAmount)}
                </div>
              </div>
            )}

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
                onClick={handleCloseCompletedSaleModal}
                className="h-14 w-full cursor-pointer rounded-xl bg-emerald-600 text-base font-black text-white hover:bg-emerald-700"
              >
                Siguiente Cliente (Enter)
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Modal rápido de Peso (kg) o Monto en Pesos ($) para productos a granel (is_bulk = true) */}
      {bulkModalProduct && (() => {
        const pricePerKg = bulkModalProduct.salePriceGross;
        const parsedKg = Number.parseFloat(bulkWeightInput.replace(",", "."));
        const parsedPesos = Number.parseInt(
          bulkAmountInput.replace(/[^\d]/g, ""),
          10
        );

        const effectiveKg =
          bulkInputMode === "amount"
            ? Number.isFinite(parsedPesos) && parsedPesos > 0 && pricePerKg > 0
              ? Math.max(0.001, Math.round((parsedPesos / pricePerKg) * 1000) / 1000)
              : 0
            : Number.isFinite(parsedKg) && parsedKg > 0
              ? Math.round(parsedKg * 1000) / 1000
              : 0;

        const effectiveTotal =
          bulkInputMode === "amount"
            ? Number.isFinite(parsedPesos) && parsedPesos > 0
              ? parsedPesos
              : 0
            : effectiveKg > 0
              ? Math.round(effectiveKg * pricePerKg)
              : 0;

        const canSubmitBulk = effectiveKg > 0 && effectiveTotal > 0;

        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-[1px]">
            <div className="w-full max-w-md overflow-hidden rounded-3xl bg-white shadow-2xl">
              <div className="flex items-center justify-between border-b border-slate-200 bg-slate-900 px-5 py-4 text-white">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500 text-slate-950">
                    <Scale className="h-5 w-5" />
                  </div>
                  <div>
                    <h2 className="text-base font-black leading-tight">
                      {bulkModalProduct.name}
                    </h2>
                    <p className="text-xs font-semibold text-emerald-300 tabular-nums">
                      {formatCLP(pricePerKg)} por kilo · Venta a granel
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setBulkModalProduct(null);
                    searchInputRef.current?.focus();
                  }}
                  className="cursor-pointer rounded-lg p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white"
                  aria-label="Cerrar calculadora de peso"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!canSubmitBulk) return;
                  confirmBulkProductToCart(
                    bulkModalProduct,
                    effectiveKg,
                    bulkInputMode === "amount" ? effectiveTotal : undefined
                  );
                }}
                className="space-y-4 p-5"
              >
                {/* Conmutador: Por Monto ($ CLP) vs Por Peso (kg) */}
                <div className="grid grid-cols-2 gap-2 rounded-2xl bg-slate-100 p-1">
                  <button
                    type="button"
                    onClick={() => {
                      setBulkInputMode("amount");
                      setTimeout(() => bulkInputRef.current?.focus(), 20);
                    }}
                    className={`cursor-pointer rounded-xl py-2.5 text-sm font-black transition-colors ${
                      bulkInputMode === "amount"
                        ? "bg-emerald-600 text-white shadow-xs"
                        : "text-slate-700 hover:text-slate-950"
                    }`}
                  >
                    💵 Por Monto ($)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setBulkInputMode("weight");
                      setTimeout(() => bulkInputRef.current?.focus(), 20);
                    }}
                    className={`cursor-pointer rounded-xl py-2.5 text-sm font-black transition-colors ${
                      bulkInputMode === "weight"
                        ? "bg-slate-900 text-white shadow-xs"
                        : "text-slate-700 hover:text-slate-950"
                    }`}
                  >
                    ⚖️ Por Peso (kg)
                  </button>
                </div>

                {bulkInputMode === "amount" ? (
                  <div className="space-y-3">
                    <div>
                      <label
                        htmlFor="bulk-amount-input"
                        className="mb-1.5 block text-sm font-bold text-slate-700"
                      >
                        ¿Cuánto pidió el cliente en pesos?
                      </label>
                      <div className="relative">
                        <span className="pointer-events-none absolute inset-y-0 left-4 flex items-center text-2xl font-black text-slate-400">
                          $
                        </span>
                        <input
                          id="bulk-amount-input"
                          ref={bulkInputRef}
                          type="text"
                          inputMode="numeric"
                          autoComplete="off"
                          value={bulkAmountInput}
                          onChange={(e) => {
                            const digits = e.target.value.replace(/[^\d]/g, "");
                            setBulkAmountInput(digits);
                            const p = digits ? Number.parseInt(digits, 10) : 0;
                            if (p > 0 && pricePerKg > 0) {
                              setBulkWeightInput(
                                String(Math.round((p / pricePerKg) * 1000) / 1000)
                              );
                            } else {
                              setBulkWeightInput("");
                            }
                          }}
                          placeholder="Ej. 1000"
                          className="h-16 w-full rounded-2xl border-2 border-emerald-500 bg-white pr-4 pl-10 text-right text-3xl font-black text-slate-950 tabular-nums focus:outline-none focus:ring-4 focus:ring-emerald-500/20"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-4 gap-2">
                      {[500, 1000, 2000, 3000].map((amt) => (
                        <button
                          key={amt}
                          type="button"
                          onClick={() => {
                            setBulkAmountInput(String(amt));
                            if (pricePerKg > 0) {
                              setBulkWeightInput(
                                String(Math.round((amt / pricePerKg) * 1000) / 1000)
                              );
                            }
                          }}
                          className="h-11 cursor-pointer rounded-xl border-2 border-slate-200 bg-slate-50 text-sm font-extrabold text-slate-900 tabular-nums hover:border-emerald-500 hover:bg-emerald-50"
                        >
                          {formatCLP(amt)}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div>
                      <label
                        htmlFor="bulk-weight-input"
                        className="mb-1.5 block text-sm font-bold text-slate-700"
                      >
                        Peso en balanza (kilogramos)
                      </label>
                      <div className="relative">
                        <input
                          id="bulk-weight-input"
                          ref={bulkInputRef}
                          type="text"
                          inputMode="decimal"
                          autoComplete="off"
                          value={bulkWeightInput}
                          onChange={(e) => {
                            const cleaned = e.target.value
                              .replace(",", ".")
                              .replace(/[^0-9.]/g, "");
                            setBulkWeightInput(cleaned);
                            const kg = Number.parseFloat(cleaned);
                            if (Number.isFinite(kg) && kg > 0) {
                              setBulkAmountInput(
                                String(Math.round(kg * pricePerKg))
                              );
                            } else {
                              setBulkAmountInput("");
                            }
                          }}
                          placeholder="Ej. 0.45"
                          className="h-16 w-full rounded-2xl border-2 border-slate-900 bg-white pr-14 pl-4 text-right text-3xl font-black text-slate-950 tabular-nums focus:outline-none focus:ring-4 focus:ring-slate-900/15"
                        />
                        <span className="pointer-events-none absolute inset-y-0 right-4 flex items-center text-lg font-black text-slate-500">
                          kg
                        </span>
                      </div>
                    </div>

                    <div className="grid grid-cols-4 gap-2">
                      {[0.25, 0.5, 0.75, 1].map((kg) => (
                        <button
                          key={kg}
                          type="button"
                          onClick={() => {
                            setBulkWeightInput(String(kg));
                            setBulkAmountInput(
                              String(Math.round(kg * pricePerKg))
                            );
                          }}
                          className="h-11 cursor-pointer rounded-xl border-2 border-slate-200 bg-slate-50 text-sm font-extrabold text-slate-900 tabular-nums hover:border-slate-900 hover:bg-slate-100"
                        >
                          {kg} kg
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Resultado calculado en vivo */}
                <div className="grid grid-cols-2 gap-3 rounded-2xl border-2 border-emerald-200 bg-emerald-50 p-3.5 text-center">
                  <div>
                    <div className="text-[11px] font-extrabold uppercase text-emerald-900/70">
                      Peso calculado
                    </div>
                    <div className="mt-0.5 text-2xl font-black text-slate-950 tabular-nums">
                      {effectiveKg > 0 ? `${formatWeightKg(effectiveKg)} kg` : "—"}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] font-extrabold uppercase text-emerald-900/70">
                      Total a cobrar
                    </div>
                    <div className="mt-0.5 text-2xl font-black text-emerald-800 tabular-nums">
                      {effectiveTotal > 0 ? formatCLP(effectiveTotal) : "—"}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setBulkModalProduct(null);
                      searchInputRef.current?.focus();
                    }}
                    className="h-12 cursor-pointer rounded-xl border-2 border-slate-300 bg-white text-sm font-extrabold text-slate-700 hover:bg-slate-50"
                  >
                    Cancelar (Esc)
                  </button>
                  <button
                    type="submit"
                    disabled={!canSubmitBulk}
                    className="h-12 cursor-pointer rounded-xl bg-emerald-600 text-base font-black text-white shadow-sm hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-500"
                  >
                    Agregar (Enter)
                  </button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}

      {/* Modal Sin Stock — Reposición Rápida directa en Caja (online + offline) */}
      {restockModal && (() => {
        const { product, desiredNextCartQty } = restockModal;
        const neededMin = Math.max(1, desiredNextCartQty - product.stock);
        const parsedAdd = restockQtyInput
          ? Number.parseInt(restockQtyInput.replace(/[^\d]/g, ""), 10) || 0
          : 0;
        const canSubmitRestock =
          !restockSaving &&
          parsedAdd > 0 &&
          product.stock + parsedAdd >= desiredNextCartQty;

        return (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="restock-modal-title"
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-[1px]"
          >
            <div className="w-full max-w-md overflow-hidden rounded-3xl bg-white shadow-2xl">
              <div className="flex items-center justify-between border-b border-slate-200 bg-slate-900 px-5 py-4 text-white">
                <div className="flex min-w-0 items-center gap-2.5">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-400 text-slate-950">
                    <PackagePlus className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <h2
                      id="restock-modal-title"
                      className="truncate text-base font-black leading-tight"
                    >
                      Sin stock disponible — {product.name}
                    </h2>
                    <p className="text-xs font-semibold text-slate-300 tabular-nums">
                      Stock actual: {product.stock} un.
                      {neededMin > 1 ? ` · Faltan ${neededMin} un.` : ""}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setRestockModal(null);
                    searchInputRef.current?.focus();
                  }}
                  className="cursor-pointer rounded-lg p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white"
                  aria-label="Cerrar"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <form
                onSubmit={(e) => void handleQuickRestockSubmit(e)}
                className="space-y-4 p-5"
              >
                <label
                  htmlFor="quick-restock-qty"
                  className="block text-sm font-bold text-slate-800"
                >
                  ¿Cuántas unidades deseas agregar al inventario ahora?
                </label>

                <input
                  id="quick-restock-qty"
                  ref={restockInputRef}
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  value={restockQtyInput}
                  onChange={(e) => {
                    setRestockQtyInput(e.target.value.replace(/[^\d]/g, ""));
                    if (restockError) setRestockError(null);
                  }}
                  placeholder={`Ej. ${Math.max(10, neededMin)}`}
                  className="h-16 w-full rounded-2xl border-2 border-slate-900 bg-white px-4 text-center text-4xl font-black text-slate-950 tabular-nums focus:border-emerald-600 focus:outline-none focus:ring-4 focus:ring-emerald-500/20"
                />

                <div className="grid grid-cols-3 gap-2">
                  {[6, 12, 24].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => {
                        setRestockQtyInput(String(preset));
                        setRestockError(null);
                        restockInputRef.current?.focus();
                      }}
                      className={`h-12 cursor-pointer rounded-xl border-2 text-base font-black tabular-nums transition-colors ${
                        parsedAdd === preset
                          ? "border-emerald-600 bg-emerald-50 text-emerald-900"
                          : "border-slate-200 bg-slate-50 text-slate-900 hover:border-slate-400"
                      }`}
                    >
                      +{preset}
                    </button>
                  ))}
                </div>

                {restockError && (
                  <p className="rounded-xl bg-red-50 px-3 py-2 text-xs font-bold text-red-700">
                    {restockError}
                  </p>
                )}

                <div className="grid grid-cols-2 gap-2.5 pt-1">
                  <button
                    type="button"
                    disabled={restockSaving}
                    onClick={() => {
                      setRestockModal(null);
                      searchInputRef.current?.focus();
                    }}
                    className="h-12 cursor-pointer rounded-xl border-2 border-slate-300 bg-white text-sm font-extrabold text-slate-700 hover:bg-slate-50"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={!canSubmitRestock}
                    className="flex h-12 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-sm font-black text-white shadow-sm hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-500"
                  >
                    {restockSaving ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : null}
                    Agregar stock y sumar al carrito
                  </button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}

      {/* Modal de cobro presencial Mercado Pago Point Smart (Efectivo, Tarjeta y porción Tarjeta de Mixto — Boleta SII) */}
      <MercadoPagoPointModal
        open={
          mpPointModalOpen &&
          Boolean(resolvedStore.mpTerminalId) &&
          mpChargeAmount > 0 &&
          (paymentMethod === "cash" ||
            paymentMethod === "card" ||
            paymentMethod === "mixed")
        }
        amountCLP={mpChargeAmount}
        paymentMethod={
          paymentMethod === "cash" || paymentMethod === "mixed"
            ? paymentMethod
            : "card"
        }
        cardType={cardType}
        terminalId={resolvedStore.mpTerminalId ?? ""}
        mixedCashAmount={paymentMethod === "mixed" ? parsedMixedCash : 0}
        cashReceived={paymentMethod === "cash" ? parsedCashReceived : null}
        changeAmount={paymentMethod === "cash" ? changeAmount : 0}
        storeName={resolvedStore.name}
        onPaymentProcessed={(resolvedCardType) => {
          setMpPointModalOpen(false);
          if (soundOnRef.current) playScanTone("ok");
          void handleConfirmSale(resolvedCardType, true);
        }}
        onFallbackManual={() => {
          setMpPointModalOpen(false);
          void handleConfirmSale(null, false);
        }}
        onClose={() => {
          setMpPointModalOpen(false);
          searchInputRef.current?.focus();
        }}
      />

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
