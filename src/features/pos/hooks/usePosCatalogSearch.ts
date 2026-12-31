"use client";

import { useLiveQuery } from "dexie-react-hooks";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { posDb, type LocalProduct } from "@/lib/offline/db";
import type { PosFeedback } from "../types";
import {
  MAX_SUGGESTIONS,
  normalizeSearch,
  playScanTone,
  SOUND_STORAGE_KEY,
} from "../utils/cart-utils";

interface UsePosCatalogSearchParams {
  onSelectProduct: (product: LocalProduct) => void;
}

export function usePosCatalogSearch({
  onSelectProduct,
}: UsePosCatalogSearchParams) {
  const [searchQuery, setSearchQuery] = useState("");
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [cameraScannerOpen, setCameraScannerOpen] = useState(false);
  const [soundOn, setSoundOn] = useState(true);
  const [scanFlash, setScanFlash] = useState<"ok" | "error" | null>(null);
  const [feedback, setFeedback] = useState<PosFeedback | null>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const soundOnRef = useRef(true);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onSelectProductRef = useRef(onSelectProduct);
  onSelectProductRef.current = onSelectProduct;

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
        onSelectProductRef.current(exactBarcode);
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
        onSelectProductRef.current(picked);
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
      flashFeedback,
    ]
  );

  const selectSuggestion = useCallback((product: LocalProduct) => {
    onSelectProductRef.current(product);
    setSearchQuery("");
    setSuggestOpen(false);
  }, []);

  const handleCameraBarcodeDetected = useCallback(
    (scannedBarcode: string) => {
      setCameraScannerOpen(false);
      const all = localProducts ?? [];
      const exact = all.find(
        (p) => p.barcode !== null && p.barcode === scannedBarcode
      );
      if (exact) {
        onSelectProductRef.current(exact);
        setSearchQuery("");
      } else {
        setSearchQuery(scannedBarcode);
        flashFeedback(
          "error",
          `Producto no encontrado para código "${scannedBarcode}"`
        );
      }
    },
    [localProducts, flashFeedback]
  );

  const isCatalogLoading = localProducts === undefined;
  const isCatalogEmpty =
    !isCatalogLoading && (localProducts?.length ?? 0) === 0;

  return {
    searchQuery,
    setSearchQuery,
    suggestOpen,
    setSuggestOpen,
    activeIndex,
    setActiveIndex,
    cameraScannerOpen,
    setCameraScannerOpen,
    soundOn,
    soundOnRef,
    toggleSound,
    scanFlash,
    feedback,
    flashFeedback,
    searchInputRef,
    localProducts,
    productsById,
    filteredProducts,
    looksLikeBarcode,
    suggestions,
    showSuggestions,
    showNoResults,
    isCatalogLoading,
    isCatalogEmpty,
    handleSearchSubmit,
    selectSuggestion,
    handleCameraBarcodeDetected,
  };
}
