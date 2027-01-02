"use client";

import {
  ArrowLeftRight,
  ArrowUpDown,
  Banknote,
  Barcode,
  BookUser,
  CheckCircle2,
  CreditCard,
  Loader2,
  Minus,
  Plus,
  Radio,
  Scale,
  Search,
  Smartphone,
  Tag,
  Trash2,
  UserPlus,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import dynamic from "next/dynamic";
import { BarcodeCameraScanner } from "@/components/barcode-camera-scanner";
import { LazyModalErrorBoundary } from "@/components/lazy-modal-error-boundary";
import {
  CARD_TYPE_LABELS,
  CHILEAN_BILLS,
  formatCLP,
  type PaymentMethod,
} from "@/lib/currency";
import { runSyncCycle } from "@/lib/offline/sync-engine";
import {
  normalizeSaleItemType,
  SALE_ITEM_TYPE_LABELS,
} from "@/lib/sale-item-types";
import { BulkWeightModal } from "../components/BulkWeightModal";
import { CashMovementModal } from "../components/CashMovementModal";
import { CommonProductModal } from "../components/CommonProductModal";
import { CompletedSaleModal } from "../components/CompletedSaleModal";
import { QuickRestockModal } from "../components/QuickRestockModal";
import type { PosEngine } from "../hooks/usePosEngine";
import {
  formatWeightKg,
  getCartLineTotal,
  playScanTone,
} from "../utils/cart-utils";

const DynamicMercadoPagoPointModal = dynamic(
  () =>
    import("@/components/mercadopago-point-modal").then(
      (mod) => mod.MercadoPagoPointModal
    ),
  {
    ssr: false,
    loading: () => (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4">
        <div className="flex items-center gap-3 rounded-2xl bg-white px-6 py-4 text-sm font-bold text-slate-900 shadow-2xl">
          <Loader2
            className="h-5 w-5 animate-spin text-sky-600"
            aria-hidden="true"
          />
          <span>Conectando módulo Mercado Pago Point…</span>
        </div>
      </div>
    ),
  }
);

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

export interface PosViewProps {
  engine: PosEngine;
}

export function AlmacenPosView({ engine }: PosViewProps) {
  const {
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
  } = engine;
  const { features, labels, moduleConfigs } = storeConfig;
  const visiblePaymentOptions = PAYMENT_OPTIONS.filter(
    (opt) => opt.id !== "credit" || features.fiados
  );

  const scanBoxClass =
    catalog.scanFlash === "ok"
      ? "border-emerald-600 bg-emerald-50 ring-4 ring-emerald-600/25"
      : catalog.scanFlash === "error"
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
            onSubmit={catalog.handleSearchSubmit}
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
                ref={catalog.searchInputRef}
                type="text"
                role="combobox"
                aria-expanded={catalog.showSuggestions}
                aria-controls="scan-suggestions"
                aria-autocomplete="list"
                aria-activedescendant={
                  catalog.showSuggestions &&
                  catalog.suggestions[catalog.activeIndex]
                    ? `scan-opt-${catalog.suggestions[catalog.activeIndex].id}`
                    : undefined
                }
                name="scan"
                value={catalog.searchQuery}
                spellCheck={false}
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                enterKeyHint="search"
                onChange={(e) => {
                  catalog.setSearchQuery(e.target.value);
                  catalog.setSuggestOpen(true);
                }}
                onFocus={() => catalog.setSuggestOpen(true)}
                onBlur={() => catalog.setSuggestOpen(false)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown" && catalog.suggestions.length > 0) {
                    e.preventDefault();
                    catalog.setSuggestOpen(true);
                    catalog.setActiveIndex((i) =>
                      Math.min(i + 1, catalog.suggestions.length - 1)
                    );
                  } else if (
                    e.key === "ArrowUp" &&
                    catalog.suggestions.length > 0
                  ) {
                    e.preventDefault();
                    catalog.setActiveIndex((i) => Math.max(i - 1, 0));
                  }
                }}
                placeholder={labels.searchPlaceholder}
                className={`h-16 w-full rounded-2xl border-[3px] pr-32 pl-16 text-xl font-bold text-ink transition-colors duration-150 placeholder:font-medium placeholder:text-slate-500 focus:outline-none sm:h-20 sm:text-2xl ${scanBoxClass}`}
              />

              <div className="absolute inset-y-0 right-3 flex items-center gap-1">
                {catalog.searchQuery && (
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      catalog.setSearchQuery("");
                      catalog.setSuggestOpen(false);
                      catalog.searchInputRef.current?.focus();
                    }}
                    className="flex h-11 w-11 cursor-pointer items-center justify-center rounded-xl text-slate-600 hover:bg-slate-200 hover:text-ink"
                    aria-label="Limpiar búsqueda"
                  >
                    <X className="h-6 w-6" aria-hidden="true" />
                  </button>
                )}
                <span className="hidden rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-extrabold text-slate-700 sm:inline">
                  F1
                </span>
              </div>

              {/* Autocompletado flotante (solo mientras se escribe) */}
              {catalog.showSuggestions && (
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
                    {catalog.suggestions.map((p, i) => {
                      const inCart = cart.cartQtyByProduct.get(p.id) ?? 0;
                      const isUnlimited = Boolean(p.unlimitedStock);
                      const isBulk = Boolean(p.isBulk);
                      const available = Math.max(0, p.stock - inCart);
                      const isActive = i === catalog.activeIndex;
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
                            onClick={() => catalog.selectSuggestion(p)}
                            onMouseEnter={() => catalog.setActiveIndex(i)}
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

              {catalog.showNoResults && (
                <div
                  onMouseDown={(e) => e.preventDefault()}
                  className="absolute top-full right-0 left-0 z-30 mt-2 rounded-2xl border border-slate-300 bg-white px-5 py-4 shadow-2xl"
                >
                  <p className="text-base font-bold text-ink">
                    Sin coincidencias para “{catalog.searchQuery.trim()}”
                  </p>
                  <p className="mt-0.5 text-sm text-slate-600">
                    Prueba con otra palabra o escanea el código de barras.
                  </p>
                </div>
              )}
            </div>

            {features.commonProducts && (
              <button
                type="button"
                onClick={cart.openCommonProductModal}
                title="Agregar un producto común sin inventario (F2)"
                className="flex h-16 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-2xl border-[3px] border-amber-300 bg-amber-50 px-3.5 text-sm font-extrabold text-amber-950 hover:border-amber-500 hover:bg-amber-100 active:bg-amber-200 sm:h-20 sm:px-4 sm:text-base"
              >
                <Tag
                  className="h-5 w-5 shrink-0 text-amber-700"
                  aria-hidden="true"
                />
                <span className="hidden xl:inline">Común</span>
                <span className="hidden rounded-md border border-amber-400/70 bg-white px-1.5 py-0.5 font-mono text-xs font-extrabold text-amber-900 sm:inline">
                  F2
                </span>
                <span className="sr-only xl:hidden">
                  Agregar producto común (F2)
                </span>
              </button>
            )}

            {features.cashMovements && (
              <button
                type="button"
                onClick={engine.openCashMovementModal}
                title="Registrar entrada o salida de efectivo (F3)"
                className="flex h-16 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-2xl border-[3px] border-violet-300 bg-violet-50 px-3.5 text-sm font-extrabold text-violet-950 hover:border-violet-500 hover:bg-violet-100 active:bg-violet-200 sm:h-20 sm:px-4 sm:text-base"
              >
                <ArrowUpDown
                  className="h-5 w-5 shrink-0 text-violet-700"
                  aria-hidden="true"
                />
                <span className="hidden xl:inline">Efectivo</span>
                <span className="hidden rounded-md border border-violet-400/70 bg-white px-1.5 py-0.5 font-mono text-xs font-extrabold text-violet-900 sm:inline">
                  F3
                </span>
                <span className="sr-only xl:hidden">
                  Entrada o salida de efectivo (F3)
                </span>
              </button>
            )}

            {features.barcodeCamera && (
              <button
                type="button"
                onClick={() => catalog.setCameraScannerOpen(true)}
                title="Escanear código de barras con la cámara del celular o tablet"
                className="flex h-16 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-2xl border-[3px] border-slate-300 bg-white px-4 text-base font-extrabold text-ink hover:border-royal hover:bg-blue-50 active:bg-blue-100 sm:h-20 sm:px-5"
              >
                <span aria-hidden="true" className="text-2xl">
                  📷
                </span>
                <span className="hidden xl:inline">Cámara</span>
                <span className="sr-only xl:hidden">
                  Escanear con la cámara
                </span>
              </button>
            )}
          </form>

          {/* Atajos + aviso de último escaneo */}
          <div className="mt-3 flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-medium text-slate-600">
              <span>
                <kbd className={kbdClass}>F1</kbd> Buscar
              </span>
              {features.commonProducts && (
                <span>
                  <kbd className={kbdClass}>F2</kbd> Producto común
                </span>
              )}
              {features.cashMovements && (
                <span>
                  <kbd className={kbdClass}>F3</kbd> Efectivo
                </span>
              )}
              <span>
                <kbd className={kbdClass}>+</kbd>{" "}
                <kbd className={kbdClass}>-</kbd> Cantidad
              </span>
              <span>
                <kbd className={kbdClass}>F4</kbd> Cobrar
              </span>
              <button
                type="button"
                onClick={catalog.toggleSound}
                aria-pressed={catalog.soundOn}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-0.5 font-semibold text-slate-700 hover:bg-slate-100"
              >
                {catalog.soundOn ? (
                  <Volume2 className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <VolumeX className="h-4 w-4" aria-hidden="true" />
                )}
                Pitido {catalog.soundOn ? "activado" : "silenciado"}
              </button>

              {point.hasLinkedMpTerminal && (
                <button
                  type="button"
                  disabled={!syncState.isOnline || point.switchingMpMode}
                  onClick={() =>
                    void point.setPointModeInCaja(
                      point.isMpInPdvMode ? "STANDALONE" : "PDV",
                      "manual_toggle"
                    )
                  }
                  title={
                    point.isMpInPdvMode
                      ? "Terminal Point en Modo PDV. Clic para cambiar a Modo Manual (Standalone)."
                      : "Terminal Point en Modo Manual (Standalone). Clic para volver a Modo PDV."
                  }
                  className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-extrabold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                    point.isMpInPdvMode
                      ? "border-sky-300 bg-sky-50 text-sky-900 hover:bg-sky-100"
                      : "border-amber-400 bg-amber-50 text-amber-950 hover:bg-amber-100"
                  }`}
                >
                  {point.switchingMpMode ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : point.isMpInPdvMode ? (
                    <Radio className="h-3.5 w-3.5 text-sky-600" />
                  ) : (
                    <Smartphone className="h-3.5 w-3.5 text-amber-600" />
                  )}
                  <span>
                    {point.switchingMpMode
                      ? "Cambiando..."
                      : point.isMpInPdvMode
                        ? "Point: PDV"
                        : "Point: Manual"}
                  </span>
                </button>
              )}
            </div>

            <div aria-live="polite" className="min-h-8">
              {catalog.feedback && (
                <div
                  role="status"
                  className={`rounded-full px-3.5 py-1 text-sm font-bold ${
                    catalog.feedback.type === "success"
                      ? "bg-emerald-100 text-emerald-900"
                      : "bg-red-100 text-red-800"
                  }`}
                >
                  {catalog.feedback.text}
                </div>
              )}
              {!catalog.feedback && catalog.isCatalogLoading && (
                <span className="text-slate-600">Cargando catálogo local…</span>
              )}
              {!catalog.feedback && catalog.isCatalogEmpty && (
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
                {cart.cart.some((l) => l.isBulk)
                  ? `${cart.cartItemsCount} ${cart.cartItemsCount === 1 ? "ítem" : "ítems"}`
                  : `${cart.cartUnits} ${cart.cartUnits === 1 ? "unidad" : "unidades"}`}
              </span>
            </div>
            {cart.cart.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  cart.clearCart();
                  checkout.setCashReceivedInput("");
                  catalog.searchInputRef.current?.focus();
                }}
                className="cursor-pointer rounded-xl px-4 py-2.5 text-sm font-bold text-red-700 hover:bg-red-50"
              >
                Vaciar carrito
              </button>
            )}
          </div>

          {cart.cart.length === 0 ? (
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
              {cart.cart.map((line) => {
                const isCommonLine = line.isCommon || line.productId === null;
                const product =
                  line.productId !== null
                    ? catalog.productsById.get(line.productId)
                    : undefined;
                const isUnlimited = isCommonLine
                  ? true
                  : Boolean(product?.unlimitedStock ?? line.unlimitedStock);
                const maxStock = product?.stock ?? line.quantity;
                const touched = cart.lastTouchedLineKey === line.lineKey;
                const lineTotal = getCartLineTotal(line);

                return (
                  <li
                    key={line.lineKey}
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
                        {isCommonLine && (() => {
                          const itemType = normalizeSaleItemType(
                            line.itemType,
                            line.productId
                          );
                          const badgeClass =
                            itemType === "DEPOSIT"
                              ? "bg-sky-100 text-sky-900"
                              : "bg-amber-100 text-amber-900";
                          return (
                            <span
                              className={`rounded-md px-2 py-0.5 text-xs font-extrabold ${badgeClass}`}
                            >
                              {SALE_ITEM_TYPE_LABELS[itemType]}
                            </span>
                          );
                        })()}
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
                            name={`qty-${line.lineKey}`}
                            aria-label={`Peso en kg de ${line.name}`}
                            autoComplete="off"
                            value={line.quantity}
                            onChange={(e) => {
                              const val = Number.parseFloat(
                                e.target.value.replace(",", ".")
                              );
                              if (!Number.isNaN(val) && val > 0) {
                                cart.updateCartQuantity(line.lineKey, val);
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
                            onClick={() =>
                              cart.openBulkWeightModal(product, line)
                            }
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
                            cart.updateCartQuantity(
                              line.lineKey,
                              line.quantity - 1
                            )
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
                          name={`qty-${line.lineKey}`}
                          aria-label={`Cantidad de ${line.name}`}
                          autoComplete="off"
                          value={line.quantity}
                          onChange={(e) => {
                            const val = Number.parseInt(e.target.value, 10);
                            if (!Number.isNaN(val)) {
                              cart.updateCartQuantity(line.lineKey, val);
                            }
                          }}
                          className="h-12 w-16 rounded-xl border-2 border-slate-300 bg-white text-center text-xl font-black text-ink tabular-nums focus:border-royal focus:outline-none focus:ring-4 focus:ring-royal/15"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            cart.updateCartQuantity(
                              line.lineKey,
                              line.quantity + 1
                            )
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
                      onClick={() => cart.removeCartLine(line.lineKey)}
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
                  {formatCLP(cart.taxBreakdown.netAmount)}
                </strong>
              </span>
              <span>
                IVA 19%{" "}
                <strong className="font-bold text-white tabular-nums">
                  {formatCLP(cart.taxBreakdown.taxAmount)}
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
              {formatCLP(cart.taxBreakdown.totalAmount)}
            </div>
          </div>

          {/* Medio de pago */}
          <div
            role="group"
            aria-label="Medio de pago"
            className={`grid grid-cols-2 gap-2 ${
              visiblePaymentOptions.length === 4
                ? "sm:grid-cols-4"
                : "sm:grid-cols-3"
            }`}
          >
            {visiblePaymentOptions.map(({ id, label, icon: Icon }) => {
              const selected = checkout.paymentMethod === id;
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => checkout.selectPaymentMethod(id)}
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
          {features.fiados && checkout.paymentMethod === "credit" && (
            <div className="space-y-3 rounded-2xl border-2 border-amber-300 bg-amber-50/70 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-black text-amber-950">
                  📒 Cuenta de Fiado
                </span>
                <button
                  type="button"
                  onClick={() => checkout.setQuickCustomerOpen((v) => !v)}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-amber-600 px-2.5 py-1 text-xs font-black text-white hover:bg-amber-700"
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  {checkout.quickCustomerOpen ? "Cancelar" : "+ Cliente rápido"}
                </button>
              </div>

              {checkout.quickCustomerOpen ? (
                <div className="space-y-2 rounded-xl border border-amber-300 bg-white p-3">
                  <input
                    type="text"
                    value={checkout.quickCustomerName}
                    onChange={(e) =>
                      checkout.setQuickCustomerName(e.target.value)
                    }
                    placeholder="Nombre completo del cliente *"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-900 focus:border-amber-600 focus:outline-none"
                  />
                  <input
                    type="text"
                    value={checkout.quickCustomerPhone}
                    onChange={(e) =>
                      checkout.setQuickCustomerPhone(e.target.value)
                    }
                    placeholder="Teléfono / WhatsApp (opcional)"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-amber-600 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={
                      checkout.creatingQuickCustomer ||
                      !checkout.quickCustomerName.trim()
                    }
                    onClick={() =>
                      void checkout.handleCreateQuickCreditCustomer()
                    }
                    className="w-full cursor-pointer rounded-lg bg-slate-900 py-2 text-xs font-black text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    {checkout.creatingQuickCustomer
                      ? "Creando cliente..."
                      : "Guardar y Seleccionar"}
                  </button>
                </div>
              ) : checkout.selectedCreditCustomer ? (
                <div className="space-y-2 rounded-xl border-2 border-amber-500 bg-white p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-base font-black text-slate-950">
                        {checkout.selectedCreditCustomer.name}
                      </div>
                      {checkout.selectedCreditCustomer.phone && (
                        <div className="text-xs font-medium text-slate-500">
                          Tel: {checkout.selectedCreditCustomer.phone}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => checkout.setSelectedCreditCustomerId(null)}
                      className="cursor-pointer rounded-lg border border-slate-200 px-2 py-1 text-xs font-bold text-slate-600 hover:bg-slate-100"
                    >
                      Cambiar
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-2 rounded-lg bg-amber-50 p-2.5 text-xs tabular-nums">
                    <div>
                      <div className="font-semibold text-amber-900/70">
                        Deuda actual
                      </div>
                      <div className="text-base font-black text-slate-900">
                        {formatCLP(
                          checkout.selectedCreditCustomer.currentBalance
                        )}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="font-semibold text-amber-900/70">
                        Nuevo saldo
                      </div>
                      <div className="text-base font-black text-amber-800">
                        {formatCLP(
                          checkout.selectedCreditCustomer.currentBalance +
                            cart.totalGross
                        )}
                      </div>
                    </div>
                  </div>

                  {checkout.selectedCreditCustomer.creditLimit > 0 &&
                    checkout.selectedCreditCustomer.currentBalance +
                      cart.totalGross >
                      checkout.selectedCreditCustomer.creditLimit && (
                      <div className="rounded-lg bg-red-50 px-2.5 py-1.5 text-xs font-bold text-red-800">
                        ⚠️ Supera su tope sugerido (
                        {formatCLP(checkout.selectedCreditCustomer.creditLimit)}
                        ). Puedes confirmar igualmente si lo autorizas.
                      </div>
                    )}
                </div>
              ) : (
                <div className="space-y-2">
                  <input
                    type="text"
                    value={checkout.creditCustomerSearch}
                    onChange={(e) =>
                      checkout.setCreditCustomerSearch(e.target.value)
                    }
                    placeholder="Buscar cliente por nombre o teléfono..."
                    className="w-full rounded-xl border-2 border-amber-300 bg-white px-3 py-2 text-sm font-bold text-slate-900 focus:border-amber-600 focus:outline-none"
                  />
                  {checkout.filteredCreditCustomers.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-amber-300 bg-white p-3 text-center text-xs font-semibold text-slate-500">
                      No se encontraron clientes. Crea uno rápido con el botón{" "}
                      <strong>+ Cliente rápido</strong>.
                    </div>
                  ) : (
                    <ul className="max-h-40 space-y-1 overflow-y-auto">
                      {checkout.filteredCreditCustomers.map((c) => (
                        <li key={c.id}>
                          <button
                            type="button"
                            onClick={() =>
                              checkout.setSelectedCreditCustomerId(c.id)
                            }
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
          {checkout.paymentMethod === "card" && (
            <div className="rounded-2xl border-2 border-slate-200 bg-canvas p-3">
              <div className="grid grid-cols-2 gap-2.5">
                {(["debit", "credit"] as const).map((ct) => {
                  const active = checkout.cardType === ct;
                  return (
                    <button
                      key={ct}
                      type="button"
                      aria-pressed={active}
                      onClick={() => checkout.setCardType(ct)}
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
          {checkout.paymentMethod === "mixed" && (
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
                    ref={checkout.mixedCashInputRef}
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    value={checkout.mixedCashInput}
                    onChange={(e) =>
                      checkout.setMixedCashInput(
                        e.target.value.replace(/[^\d]/g, "")
                      )
                    }
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && checkout.canConfirmSale) {
                        e.preventDefault();
                        if (point.canUseMercadoPagoPoint) {
                          point.startMercadoPagoPointCharge();
                        } else {
                          void checkout.handleConfirmSale();
                        }
                      }
                    }}
                    placeholder={
                      cart.totalGross > 1000
                        ? String(Math.floor(cart.totalGross / 2 / 100) * 100)
                        : "0"
                    }
                    className="h-14 w-full rounded-xl border-2 border-slate-300 bg-white pr-4 pl-9 text-right text-2xl font-black text-ink tabular-nums focus:border-royal focus:outline-none focus:ring-4 focus:ring-royal/15"
                  />
                </div>
              </div>

              <div className="grid grid-cols-5 gap-1.5">
                {CHILEAN_BILLS.map((bill) => {
                  const disabledBill = cart.totalGross <= bill;
                  return (
                    <button
                      key={bill}
                      type="button"
                      disabled={disabledBill}
                      onClick={() => checkout.setMixedCashInput(String(bill))}
                      className="h-11 cursor-pointer rounded-lg border-2 border-slate-300 bg-white text-xs font-extrabold text-ink tabular-nums hover:border-royal hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {formatCLP(bill)}
                    </button>
                  );
                })}
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                {(["debit", "credit"] as const).map((ct) => {
                  const active = checkout.cardType === ct;
                  return (
                    <button
                      key={ct}
                      type="button"
                      aria-pressed={active}
                      onClick={() => checkout.setCardType(ct)}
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

              {cart.totalGross > 0 &&
              checkout.parsedMixedCash >= cart.totalGross ? (
                <div
                  role="alert"
                  className="rounded-xl border-2 border-red-300 bg-red-50 px-3.5 py-2 text-sm font-bold text-red-800"
                >
                  Debe ser menor a {formatCLP(cart.totalGross)}
                </div>
              ) : cart.totalGross > 0 && checkout.parsedMixedCash > 0 ? (
                <div className="flex items-center justify-between gap-2 rounded-xl border-2 border-sky-600 bg-sky-50 px-4 py-2.5 text-sky-950">
                  <span className="text-sm font-bold">
                    Saldo {CARD_TYPE_LABELS[checkout.cardType]}
                  </span>
                  <span className="text-3xl leading-tight font-black text-sky-900 tabular-nums">
                    {formatCLP(checkout.mixedCardRemaining)}
                  </span>
                </div>
              ) : null}
            </div>
          )}

          {/* Efectivo: recibido, billetes y vuelto */}
          {checkout.paymentMethod === "cash" && (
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
                    ref={checkout.cashInputRef}
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    value={checkout.cashReceivedInput}
                    onChange={(e) =>
                      checkout.setCashReceivedInput(
                        e.target.value.replace(/[^\d]/g, "")
                      )
                    }
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && checkout.canConfirmSale) {
                        e.preventDefault();
                        if (point.canUseMercadoPagoPoint) {
                          point.startMercadoPagoPointCharge();
                        } else {
                          void checkout.handleConfirmSale();
                        }
                      }
                    }}
                    placeholder={
                      cart.totalGross > 0 ? String(cart.totalGross) : "0"
                    }
                    className="h-14 w-full rounded-xl border-2 border-slate-300 bg-white pr-4 pl-9 text-right text-2xl font-black text-ink tabular-nums focus:border-royal focus:outline-none focus:ring-4 focus:ring-royal/15"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  disabled={cart.totalGross === 0}
                  onClick={() =>
                    checkout.setCashReceivedInput(String(cart.totalGross))
                  }
                  className="h-14 cursor-pointer rounded-xl border-2 border-emerald-700 bg-emerald-50 text-lg font-black text-emerald-900 hover:bg-emerald-100 active:bg-emerald-200 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Exacto
                </button>
                {CHILEAN_BILLS.map((bill) => (
                  <button
                    key={bill}
                    type="button"
                    disabled={cart.totalGross === 0}
                    onClick={() => checkout.setCashReceivedInput(String(bill))}
                    className="h-14 cursor-pointer rounded-xl border-2 border-slate-300 bg-white text-lg font-extrabold text-ink tabular-nums hover:border-royal hover:bg-blue-50 active:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {formatCLP(bill)}
                  </button>
                ))}
              </div>

              <div aria-live="polite">
                {cart.totalGross > 0 && checkout.cashShortfall > 0 && (
                  <div className="flex items-center justify-between rounded-xl border-2 border-red-300 bg-red-50 px-4 py-2.5 text-red-800">
                    <span className="text-sm font-bold">Falta efectivo</span>
                    <span className="text-2xl font-black tabular-nums">
                      {formatCLP(checkout.cashShortfall)}
                    </span>
                  </div>
                )}

                {cart.totalGross > 0 &&
                  checkout.parsedCashReceived >= cart.totalGross && (
                    <div className="flex items-center justify-between rounded-xl border-2 border-emerald-700 bg-emerald-50 px-4 py-2.5 text-emerald-950">
                      <span className="text-sm font-bold">
                        Vuelto a entregar
                      </span>
                      <span className="text-4xl leading-tight font-black text-emerald-900 tabular-nums">
                        {formatCLP(checkout.changeAmount)}
                      </span>
                    </div>
                  )}
              </div>
            </div>
          )}
        </div>

        {/* Botón principal de cobro, siempre visible */}
        <div className="space-y-2 border-t-2 border-slate-200 bg-white p-4 sm:p-5">
          {point.canUseMercadoPagoPoint ? (
            <>
              <button
                type="button"
                disabled={!checkout.canConfirmSale}
                onClick={point.startMercadoPagoPointCharge}
                className={`flex h-[4.5rem] w-full cursor-pointer items-center justify-center gap-2.5 rounded-2xl px-4 text-lg font-black text-white shadow-md disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-700 disabled:shadow-none sm:text-xl ${
                  checkout.paymentMethod === "cash"
                    ? "bg-cta hover:bg-emerald-800 active:bg-emerald-900"
                    : "bg-sky-600 hover:bg-sky-700 active:bg-sky-800"
                }`}
              >
                <Smartphone className="h-6 w-6 shrink-0" aria-hidden="true" />
                <span className="truncate">
                  {checkout.paymentMethod === "mixed"
                    ? "📲 Cobrar en Point (Tarjeta + Efectivo)"
                    : `📲 Enviar cobro a Point · ${formatCLP(point.mpChargeAmount)}`}
                </span>
              </button>

              <button
                type="button"
                disabled={!checkout.canConfirmSale}
                onClick={() => void checkout.handleConfirmSale(null, false)}
                className="flex h-10 w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-xs font-extrabold text-slate-600 hover:border-slate-500 hover:bg-slate-50 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {checkout.isSubmitting
                    ? "Registrando cobro…"
                    : "Registrar solo en POS"}
                </span>
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={!checkout.canConfirmSale}
              onClick={() => void checkout.handleConfirmSale(null, false)}
              className="flex h-[4.5rem] w-full cursor-pointer items-center justify-center gap-3 rounded-2xl bg-cta px-5 text-2xl font-black text-white shadow-md hover:bg-emerald-800 active:bg-emerald-900 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-700 disabled:shadow-none"
            >
              <CheckCircle2 className="h-8 w-8" aria-hidden="true" />
              <span>
                {checkout.isSubmitting
                  ? "Registrando cobro…"
                  : `Cobrar ${formatCLP(cart.totalGross)}`}
              </span>
              {!checkout.isSubmitting && (
                <kbd className="hidden rounded bg-black/25 px-2 py-0.5 font-mono text-xs font-bold xl:inline">
                  F4
                </kbd>
              )}
            </button>
          )}
        </div>
      </aside>

      {/* Modal Post-Cobro: Vuelto en grande y confirmación instantánea */}
      {checkout.completedSale && (
        <CompletedSaleModal
          completedSale={checkout.completedSale}
          isOnline={syncState.isOnline}
          effectiveTicketWidth={checkout.effectiveTicketWidth}
          onSelectTicketWidth={checkout.setTicketWidthOverride}
          onPrint={checkout.handlePrintCompletedSale}
          onClose={checkout.handleCloseCompletedSaleModal}
        />
      )}

      {/* Modal rápido de Peso (kg) o Monto en Pesos ($) para productos a granel */}
      {cart.bulkModalProduct && (
        <BulkWeightModal
          product={cart.bulkModalProduct}
          inputMode={cart.bulkInputMode}
          onChangeInputMode={cart.setBulkInputMode}
          weightInput={cart.bulkWeightInput}
          onChangeWeightInput={cart.setBulkWeightInput}
          amountInput={cart.bulkAmountInput}
          onChangeAmountInput={cart.setBulkAmountInput}
          amountPresets={moduleConfigs.bulkAmountPresets}
          inputRef={cart.bulkInputRef}
          onConfirm={cart.confirmBulkProductToCart}
          onClose={cart.closeBulkWeightModal}
        />
      )}

      {/* Modal Sin Stock — Reposición Rápida directa en Caja (online + offline) */}
      {restock.restockModal && (
        <QuickRestockModal
          restockModal={restock.restockModal}
          qtyInput={restock.restockQtyInput}
          onChangeQtyInput={restock.setRestockQtyInput}
          saving={restock.restockSaving}
          error={restock.restockError}
          onClearError={() => restock.setRestockError(null)}
          quickPresets={moduleConfigs.quickRestockPresets}
          inputRef={restock.restockInputRef}
          onSubmit={restock.handleQuickRestockSubmit}
          onClose={restock.closeRestockModal}
        />
      )}

      {/* Modal de cobro presencial Mercado Pago Point Smart (cargado bajo demanda vía next/dynamic) */}
      {point.isMpPointModalActive && (
        <LazyModalErrorBoundary
          modalName="Mercado Pago Point"
          onDismiss={point.closeMpPointModal}
          resetKey={point.isMpPointModalActive}
        >
          <DynamicMercadoPagoPointModal
            open={true}
            amountCLP={point.mpChargeAmount}
            paymentMethod={
              checkout.paymentMethod === "cash" ||
              checkout.paymentMethod === "mixed"
                ? checkout.paymentMethod
                : "card"
            }
            cardType={checkout.cardType}
            terminalId={resolvedStore.mpTerminalId ?? ""}
            mixedCashAmount={
              checkout.paymentMethod === "mixed" ? checkout.parsedMixedCash : 0
            }
            cashReceived={
              checkout.paymentMethod === "cash"
                ? checkout.parsedCashReceived
                : null
            }
            changeAmount={
              checkout.paymentMethod === "cash" ? checkout.changeAmount : 0
            }
            storeName={resolvedStore.name}
            onPaymentProcessed={(resolvedCardType) => {
              point.setMpPointModalOpen(false);
              if (catalog.soundOnRef.current) playScanTone("ok");
              void checkout.handleConfirmSale(resolvedCardType, true);
            }}
            onFallbackManual={() => {
              point.setMpPointModalOpen(false);
              void checkout.handleConfirmSale(null, false);
            }}
            onClose={point.closeMpPointModal}
          />
        </LazyModalErrorBoundary>
      )}

      {/* Modal rápido de Producto Común / Devolución de Garantía (F2) */}
      {features.commonProducts && (
        <CommonProductModal
          open={cart.commonModalOpen}
          quickItems={storeConfig.moduleConfigs.quickCommonItems}
          onClose={cart.closeCommonProductModal}
          onConfirm={cart.addCommonProductToCart}
          onReturnDeposit={engine.handleReturnDeposit}
        />
      )}

      {/* Modal de Entrada / Salida de Efectivo (F3) */}
      {features.cashMovements && (
        <CashMovementModal
          open={engine.cashMovementModalOpen}
          onClose={engine.closeCashMovementModal}
          onConfirm={engine.handleRecordCashMovement}
        />
      )}

      {/* Escáner de código de barras con cámara trasera (funciona 100% offline sobre Dexie.js) */}
      {features.barcodeCamera && (
        <BarcodeCameraScanner
          open={catalog.cameraScannerOpen}
          title="Escanear Producto en Caja"
          subtitle="Apunta al código EAN-13 para sumarlo directo al carrito"
          onClose={() => catalog.setCameraScannerOpen(false)}
          onDetected={catalog.handleCameraBarcodeDetected}
        />
      )}
    </div>
  );
}
