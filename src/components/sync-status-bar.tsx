"use client";

import { useLiveQuery } from "dexie-react-hooks";
import {
  AlertTriangle,
  BarChart3,
  BookUser,
  CheckCircle2,
  Download,
  Loader2,
  LogOut,
  Package,
  Radio,
  ReceiptText,
  RefreshCw,
  Settings,
  ShoppingCart,
  Smartphone,
  Store,
  WifiOff,
  X,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useStoreConfig } from "@/components/store-config-provider";
import type { StoreFeatureKey } from "@/config/verticals";
import {
  formatCLP,
  formatDateTimeCL,
  formatPaymentMethodDetail,
} from "@/lib/currency";
import {
  getContrastTextForHex,
  normalizeHexColor,
} from "@/lib/logo-resize";
import {
  detachLocalStoreSessionPreservingQueues,
  getPendingOfflineOperationsSummary,
  posDb,
  saveLocalStoreConfig,
  saveLogoutBackupNotice,
  SYNC_META_KEYS,
  wipeLocalStoreDataOnLogout,
  type LocalInventoryOutbox,
  type LocalSaleOutbox,
  type LocalStoreInfo,
} from "@/lib/offline/db";
import {
  discardConflictInventoryMutation,
  discardConflictSale,
  INITIAL_SYNC_ENGINE_STATE,
  retryAllPendingAndConflictActions,
  retryConflictInventoryMutation,
  retryConflictSale,
  runSyncCycle,
  startSyncEngine,
  subscribeSyncEngine,
  type SyncEngineState,
} from "@/lib/offline/sync-engine";

interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

const NAV_ITEMS: ReadonlyArray<{
  href: string;
  labelKey:
    | "posTitle"
    | "inventoryTitle"
    | "salesTitle"
    | "analyticsTitle"
    | "creditTitle"
    | "settingsTitle";
  icon: typeof ShoppingCart;
  feature?: StoreFeatureKey;
}> = [
  { href: "/caja", labelKey: "posTitle", icon: ShoppingCart },
  { href: "/inventario", labelKey: "inventoryTitle", icon: Package },
  { href: "/ventas", labelKey: "salesTitle", icon: ReceiptText },
  {
    href: "/estadisticas",
    labelKey: "analyticsTitle",
    icon: BarChart3,
    feature: "analyticsAdvanced",
  },
  {
    href: "/fiados",
    labelKey: "creditTitle",
    icon: BookUser,
    feature: "fiados",
  },
  { href: "/configuracion", labelKey: "settingsTitle", icon: Settings },
];

export function SyncStatusBar() {
  const pathname = usePathname();
  // Rutas sin barra superior ni motor de sincronización: portada general, captura móvil QR, login y panel maestro
  const isStandaloneRoute =
    pathname === "/" ||
    pathname.startsWith("/subir-factura") ||
    pathname === "/login" ||
    pathname.startsWith("/admin");
  const [syncState, setSyncState] = useState<SyncEngineState>(
    INITIAL_SYNC_ENGINE_STATE
  );
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [installPrompt, setInstallPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [retryingAll, setRetryingAll] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [switchingMpMode, setSwitchingMpMode] = useState(false);
  const { features, labels } = useStoreConfig();
  const [mpFeedback, setMpFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);
  const mpFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fallbackStoreName =
    process.env.NEXT_PUBLIC_STORE_NAME?.trim() || "Mi Almacén";

  const activeStoreInfo = useLiveQuery(async () => {
    const rec = await posDb.syncMeta.get(SYNC_META_KEYS.ACTIVE_STORE);
    if (!rec?.value) return null;
    try {
      return JSON.parse(rec.value) as LocalStoreInfo;
    } catch {
      return null;
    }
  }, []);

  const storeName = activeStoreInfo?.name?.trim() || fallbackStoreName;
  const storeLogoUrl = activeStoreInfo?.logoUrl ?? null;
  const brandColor = normalizeHexColor(activeStoreInfo?.primaryColor);
  const brandContrast = getContrastTextForHex(brandColor);
  const hasLinkedMpTerminal = Boolean(
    features.mercadoPagoPoint &&
      activeStoreInfo?.mpTerminalId &&
      activeStoreInfo.mpHasAccessToken !== false
  );
  const isMpInPdvMode =
    hasLinkedMpTerminal && activeStoreInfo?.mpOperatingMode !== "STANDALONE";

  useEffect(() => {
    return () => {
      if (mpFeedbackTimerRef.current) {
        clearTimeout(mpFeedbackTimerRef.current);
      }
    };
  }, []);

  function showMpFeedback(type: "success" | "error", text: string) {
    setMpFeedback({ type, text });
    if (mpFeedbackTimerRef.current) {
      clearTimeout(mpFeedbackTimerRef.current);
    }
    mpFeedbackTimerRef.current = setTimeout(
      () => setMpFeedback(null),
      type === "error" ? 4500 : 3000
    );
  }

  async function handleToggleMpTerminalMode() {
    if (!activeStoreInfo?.mpTerminalId || switchingMpMode) return;
    if (!syncState.isOnline) {
      showMpFeedback("error", "Sin internet para cambiar la máquina Point.");
      return;
    }

    const nextMode: "PDV" | "STANDALONE" = isMpInPdvMode
      ? "STANDALONE"
      : "PDV";

    setSwitchingMpMode(true);
    try {
      const response = await fetch("/api/mercadopago/terminal-mode", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          terminalId: activeStoreInfo.mpTerminalId,
          operatingMode: nextMode,
        }),
      });
      const data = (await response.json().catch(() => null)) as
        | { ok?: boolean; error?: string; mpOperatingMode?: "PDV" | "STANDALONE" }
        | null;

      if (!response.ok || !data?.ok) {
        showMpFeedback(
          "error",
          data?.error ?? "No se pudo cambiar el modo de la terminal Point."
        );
        return;
      }

      const appliedMode = data.mpOperatingMode ?? nextMode;
      await saveLocalStoreConfig({
        ...activeStoreInfo,
        mpOperatingMode: appliedMode,
      });

      showMpFeedback(
        "success",
        appliedMode === "PDV"
          ? "Point en Modo PDV"
          : "Point en Modo Manual"
      );
    } catch {
      showMpFeedback("error", "Sin conexión con Mercado Pago Point.");
    } finally {
      setSwitchingMpMode(false);
    }
  }

  // Iniciar SyncEngine global una vez al montar el App Shell (omitir en rutas independientes)
  useEffect(() => {
    if (isStandaloneRoute) return;
    const stopEngine = startSyncEngine();
    const unsub = subscribeSyncEngine(setSyncState);
    return () => {
      unsub();
      stopEngine();
    };
  }, [isStandaloneRoute]);

  // Detectar disponibilidad de instalación PWA de escritorio
  useEffect(() => {
    const handleBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    const handleInstalled = () => {
      setInstallPrompt(null);
    };
    window.addEventListener("beforeinstallprompt", handleBeforeInstall);
    window.addEventListener("appinstalled", handleInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstall);
      window.removeEventListener("appinstalled", handleInstalled);
    };
  }, []);

  const outboxSummary = useLiveQuery(async () => {
    const [
      pendingSalesRows,
      syncingSalesRows,
      conflictSalesRows,
      pendingInvRows,
      syncingInvRows,
      conflictInvRows,
      pendingCashMovCount,
      conflictCashMovCount,
    ] = await Promise.all([
      posDb.salesOutbox.where("syncStatus").equals("pending").toArray(),
      posDb.salesOutbox.where("syncStatus").equals("syncing").toArray(),
      posDb.salesOutbox.where("syncStatus").equals("conflict").toArray(),
      posDb.inventoryOutbox.where("syncStatus").equals("pending").toArray(),
      posDb.inventoryOutbox.where("syncStatus").equals("syncing").toArray(),
      posDb.inventoryOutbox.where("syncStatus").equals("conflict").toArray(),
      posDb.cashMovementsOutbox
        .where("syncStatus")
        .anyOf(["pending", "syncing"])
        .count(),
      posDb.cashMovementsOutbox.where("syncStatus").equals("conflict").count(),
    ]);

    conflictSalesRows.sort((a, b) => b.soldAt.localeCompare(a.soldAt));
    pendingSalesRows.sort((a, b) => a.soldAt.localeCompare(b.soldAt));
    conflictInvRows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    pendingInvRows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));

    return {
      pendingSales: [...syncingSalesRows, ...pendingSalesRows],
      conflictSales: conflictSalesRows,
      pendingSalesCount: pendingSalesRows.length + syncingSalesRows.length,
      conflictSalesCount: conflictSalesRows.length,
      pendingInventory: [...syncingInvRows, ...pendingInvRows],
      conflictInventory: conflictInvRows,
      pendingInventoryCount: pendingInvRows.length + syncingInvRows.length,
      conflictInventoryCount: conflictInvRows.length,
      pendingCashMovCount,
      conflictCashMovCount,
    };
  }, []);

  const pendingSalesCount = outboxSummary?.pendingSalesCount ?? 0;
  const conflictSalesCount = outboxSummary?.conflictSalesCount ?? 0;
  const pendingInventoryCount = outboxSummary?.pendingInventoryCount ?? 0;
  const conflictInventoryCount = outboxSummary?.conflictInventoryCount ?? 0;
  const pendingCashMovCount = outboxSummary?.pendingCashMovCount ?? 0;
  const conflictCashMovCount = outboxSummary?.conflictCashMovCount ?? 0;
  const pendingCount =
    pendingSalesCount + pendingInventoryCount + pendingCashMovCount;
  const conflictCount =
    conflictSalesCount + conflictInventoryCount + conflictCashMovCount;
  const conflictSales = outboxSummary?.conflictSales ?? [];
  const pendingSales = outboxSummary?.pendingSales ?? [];
  const pendingInventory = outboxSummary?.pendingInventory ?? [];
  const conflictInventory = outboxSummary?.conflictInventory ?? [];

  async function handleInstallPwa() {
    if (!installPrompt) return;
    await installPrompt.prompt();
    const choice = await installPrompt.userChoice;
    if (choice.outcome === "accepted") {
      setInstallPrompt(null);
    }
  }

  async function handleRetrySingle(sale: LocalSaleOutbox) {
    setRetryingId(sale.clientSaleId);
    try {
      await retryConflictSale(sale.clientSaleId);
    } finally {
      setRetryingId(null);
    }
  }

  async function handleRetryAll() {
    setRetryingAll(true);
    try {
      await retryAllPendingAndConflictActions();
    } finally {
      setRetryingAll(false);
    }
  }

  async function handleRetrySingleInventory(mutation: LocalInventoryOutbox) {
    setRetryingId(mutation.clientMutationId);
    try {
      await retryConflictInventoryMutation(mutation.clientMutationId);
    } finally {
      setRetryingId(null);
    }
  }

  async function handleDiscardInventory(mutation: LocalInventoryOutbox) {
    await discardConflictInventoryMutation(mutation.clientMutationId);
  }

  async function completeCleanLogout() {
    try {
      await fetch("/api/auth/logout", {
        method: "POST",
        cache: "no-store",
      });
    } catch {
      // Continuar con limpieza local aunque falte red
    } finally {
      await wipeLocalStoreDataOnLogout();
      window.location.href = "/";
    }
  }

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      if (syncState.isOnline) {
        await runSyncCycle().catch(() => false);
      }
      const pendingSummary = await getPendingOfflineOperationsSummary();
      if (pendingSummary.total > 0) {
        saveLogoutBackupNotice({
          storeName,
          total: pendingSummary.total,
          pendingSales:
            pendingSummary.pendingSales + pendingSummary.conflictSales,
          pendingInventory:
            pendingSummary.pendingInventory + pendingSummary.conflictInventory,
          queuedInvoices: pendingSummary.queuedInvoices,
          savedAt: new Date().toISOString(),
        });
        try {
          await fetch("/api/auth/logout", {
            method: "POST",
            cache: "no-store",
          });
        } catch {
          // Continuar preservando IndexedDB de esta tienda aunque no haya red
        } finally {
          detachLocalStoreSessionPreservingQueues();
          window.location.href = "/login";
        }
        return;
      }
      await completeCleanLogout();
    } catch {
      setLoggingOut(false);
    }
  }

  // Semáforo principal
  let statusBadgeClass =
    "bg-emerald-500/15 text-emerald-300 border-emerald-500/40 hover:bg-emerald-500/25";
  let statusLabel = "Conectado • Sincronizado";
  let StatusIcon = CheckCircle2;
  let spinIcon = false;

  if (conflictCount > 0) {
    statusBadgeClass =
      "bg-red-600 text-white border-red-400 hover:bg-red-500 shadow-sm shadow-red-950/60";
    statusLabel = `${conflictCount} ${conflictCount === 1 ? "operación requiere" : "operaciones requieren"} revisión`;
    StatusIcon = AlertTriangle;
  } else if (!syncState.isOnline) {
    statusBadgeClass =
      "bg-orange-500/20 text-orange-200 border-orange-400/60 hover:bg-orange-500/30";
    statusLabel =
      pendingCount > 0
        ? `Sin internet — Modo Offline (${pendingCount} ${pendingCount === 1 ? "pendiente" : "pendientes"} en este PC)`
        : "Sin internet — Modo Offline activo";
    StatusIcon = WifiOff;
  } else if (syncState.isSyncing || pendingCount > 0) {
    statusBadgeClass =
      "bg-amber-500/20 text-amber-200 border-amber-400/50 hover:bg-amber-500/30";
    statusLabel =
      pendingCount > 0
        ? `Sincronizando ${pendingCount} ${pendingCount === 1 ? "pendiente" : "pendientes"} con la nube...`
        : "Sincronizando catálogo...";
    StatusIcon = RefreshCw;
    spinIcon = true;
  }

  if (isStandaloneRoute) {
    return null;
  }

  return (
    <>
      <header className="sticky top-0 z-40 border-b border-black/20 bg-pizarra text-white shadow-md">
        <div className="mx-auto flex min-h-14 max-w-[1600px] items-center justify-between gap-2 px-3 sm:min-h-16 sm:gap-3 sm:px-4">
          {/* Izquierda: Marca + Navegación escritorio */}
          <div className="flex min-w-0 items-center gap-2 lg:gap-3">
            <Link
              href="/caja"
              className="flex min-w-0 items-center gap-2 rounded-lg pr-1 transition-opacity hover:opacity-90"
            >
              {storeLogoUrl ? (
                <div className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-white p-0.5 shadow-sm sm:h-9 sm:w-9">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={storeLogoUrl}
                    alt={storeName}
                    className="max-h-full max-w-full object-contain"
                  />
                </div>
              ) : (
                <div
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg shadow-sm sm:h-9 sm:w-9"
                  style={{
                    backgroundColor: brandColor,
                    color: brandContrast,
                  }}
                >
                  <Store className="h-4 w-4 stroke-[2.4] sm:h-5 sm:w-5" />
                </div>
              )}
              <div className="min-w-0 leading-tight">
                <div className="max-w-[120px] truncate text-sm font-bold tracking-tight text-white sm:max-w-[170px]">
                  {storeName}
                </div>
                <div className="hidden text-[11px] font-medium text-slate-300 2xl:block">
                  POS {labels.storeSingular} • CLP IVA 19%
                </div>
              </div>
            </Link>

            <nav
              className="hidden items-center gap-1 lg:flex"
              aria-label="Navegación principal"
            >
              {NAV_ITEMS.filter(
                (item) => !item.feature || features[item.feature]
              ).map(({ href, labelKey, icon: Icon }) => {
                const label = labels[labelKey];
                const active =
                  pathname === href || pathname.startsWith(`${href}/`);
                return (
                  <Link
                    key={href}
                    href={href}
                    aria-current={active ? "page" : undefined}
                    title={label}
                    style={
                      active
                        ? {
                            backgroundColor: brandColor,
                            color: brandContrast,
                          }
                        : undefined
                    }
                    className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-2 text-xs font-bold transition-colors xl:gap-2 xl:px-3.5 xl:text-sm ${
                      active
                        ? "shadow-sm"
                        : "text-slate-200 hover:bg-white/10 hover:text-white"
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0 xl:h-5 xl:w-5" />
                    <span>{label}</span>
                  </Link>
                );
              })}
            </nav>
          </div>

          {/* Derecha: Botón Point PDV/Manual + Semáforo Offline/Sync + Instalar PWA + Cambiar local */}
          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {hasLinkedMpTerminal && (
              <div className="relative flex items-center">
                <button
                  type="button"
                  disabled={!syncState.isOnline || switchingMpMode}
                  onClick={() => void handleToggleMpTerminalMode()}
                  title={
                    isMpInPdvMode
                      ? "Terminal Point en Modo PDV. Clic para cambiar a Modo Manual (Standalone)."
                      : "Terminal Point en Modo Manual (Standalone). Clic para volver a Modo PDV."
                  }
                  aria-label={
                    isMpInPdvMode
                      ? "Cambiar terminal Mercado Pago Point a Modo Manual"
                      : "Cambiar terminal Mercado Pago Point a Modo PDV"
                  }
                  className={`flex cursor-pointer items-center gap-1 rounded-full border px-2 py-1.5 text-xs font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-50 sm:gap-1.5 sm:px-2.5 ${
                    isMpInPdvMode
                      ? "border-sky-400/60 bg-sky-500/20 text-sky-100 hover:bg-sky-500/30"
                      : "border-amber-400/70 bg-amber-500/25 text-amber-100 hover:bg-amber-500/35"
                  }`}
                >
                  {switchingMpMode ? (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                  ) : isMpInPdvMode ? (
                    <Radio className="h-3.5 w-3.5 shrink-0 text-sky-300" />
                  ) : (
                    <Smartphone className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                  )}
                  <span className="whitespace-nowrap">
                    {switchingMpMode ? (
                      "..."
                    ) : (
                      <>
                        <span className="hidden xl:inline">Point: </span>
                        {isMpInPdvMode ? "PDV" : "Manual"}
                      </>
                    )}
                  </span>
                </button>

                {mpFeedback && (
                  <div
                    role="status"
                    aria-live="polite"
                    className={`absolute right-0 top-full z-50 mt-2 whitespace-nowrap rounded-lg border px-3 py-1.5 text-xs font-bold shadow-lg ${
                      mpFeedback.type === "success"
                        ? "border-emerald-300 bg-emerald-600 text-white"
                        : "border-red-300 bg-red-600 text-white"
                    }`}
                  >
                    {mpFeedback.type === "success" ? "✓ " : "⚠️ "}
                    {mpFeedback.text}
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              className={`flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-xs font-semibold transition-colors sm:gap-2 sm:px-3 ${statusBadgeClass}`}
              title={statusLabel}
              aria-label={statusLabel}
            >
              <StatusIcon
                className={`h-4 w-4 shrink-0 ${spinIcon ? "animate-spin" : ""}`}
              />
              {(conflictCount > 0 || pendingCount > 0) && (
                <span className="font-black tabular-nums sm:hidden">
                  {conflictCount > 0 ? conflictCount : pendingCount}
                </span>
              )}
              <span className="hidden max-w-[150px] truncate sm:inline md:max-w-[200px] xl:max-w-[260px]">
                {statusLabel}
              </span>
            </button>

            {installPrompt && (
              <button
                type="button"
                onClick={handleInstallPwa}
                className="hidden cursor-pointer items-center gap-1.5 rounded-lg border border-sky-400/50 bg-sky-500/20 px-2.5 py-1.5 text-xs font-semibold text-sky-200 transition-colors hover:bg-sky-500/30 xl:flex"
              >
                <Download className="h-3.5 w-3.5" />
                Instalar POS
              </button>
            )}

            <button
              type="button"
              onClick={() => void handleLogout()}
              disabled={loggingOut}
              title="Cerrar sesión / Cambiar local"
              aria-label="Cerrar sesión / Cambiar local"
              className="flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-slate-600 px-2.5 text-xs font-semibold text-slate-200 transition-colors hover:bg-white/10 hover:text-white disabled:opacity-50"
            >
              <LogOut className="h-4 w-4 shrink-0" />
              <span className="hidden 2xl:inline">
                {loggingOut ? "Saliendo..." : "Cambiar local"}
              </span>
            </button>
          </div>
        </div>

        {/* Barra de navegación compacta para ventanas < lg (móvil, tablet o pantalla dividida) */}
        <nav
          className="border-t border-white/10 bg-black/15 px-2 py-1.5 lg:hidden"
          aria-label="Navegación principal móvil"
        >
          <div className="mx-auto flex max-w-[1600px] items-center gap-1 overflow-x-auto">
            {NAV_ITEMS.filter(
              (item) => !item.feature || features[item.feature]
            ).map(({ href, labelKey, icon: Icon }) => {
              const label = labels[labelKey];
              const active =
                pathname === href || pathname.startsWith(`${href}/`);
              return (
                <Link
                  key={href}
                  href={href}
                  aria-current={active ? "page" : undefined}
                  title={label}
                  style={
                    active
                      ? {
                          backgroundColor: brandColor,
                          color: brandContrast,
                        }
                      : undefined
                  }
                  className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-bold transition-colors sm:px-3 ${
                    active
                      ? "shadow-sm"
                      : "text-slate-200 hover:bg-white/10 hover:text-white"
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{label}</span>
                </Link>
              );
            })}
          </div>
        </nav>
      </header>

      {/* Drawer lateral: Bandeja de Sincronización y Conflictos */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/60 backdrop-blur-[1px]">
          <div
            className="flex h-full w-full max-w-lg flex-col bg-white text-slate-900 shadow-2xl"
            role="dialog"
            aria-label="Bandeja de sincronización y conflictos"
          >
            {/* Cabecera del Drawer */}
            <div className="flex items-center justify-between border-b border-slate-200 bg-slate-900 px-5 py-4 text-white">
              <div>
                <h2 className="text-base font-bold">
                  Bandeja de Sincronización (Dexie ↔ Neon)
                </h2>
                <p className="text-xs text-slate-300">
                  {syncState.isOnline
                    ? "Conexión activa con Neon Postgres"
                    : "Sin conexión — las ventas quedan respaldadas en este PC"}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="cursor-pointer rounded-lg p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white"
                aria-label="Cerrar panel"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Acciones rápidas */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-5 py-3">
              <div className="text-xs text-slate-600">
                Último catálogo:{" "}
                <span className="font-semibold text-slate-900">
                  {syncState.lastCatalogSyncAt
                    ? formatDateTimeCL(syncState.lastCatalogSyncAt)
                    : "Sin sincronizar aún"}
                </span>
              </div>
              <div className="flex items-center gap-2">
                {conflictCount > 0 && (
                  <button
                    type="button"
                    disabled={retryingAll || syncState.isSyncing || !syncState.isOnline}
                    onClick={() => void handleRetryAll()}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${retryingAll ? "animate-spin" : ""}`}
                    />
                    {retryingAll ? "Reintentando..." : "🔄 Reintentar todo ahora"}
                  </button>
                )}
                <button
                  type="button"
                  disabled={syncState.isSyncing}
                  onClick={() =>
                    void runSyncCycle({
                      forceUnlimitedFlags: true,
                      autoRetryConflicts: conflictCount > 0,
                    })
                  }
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${syncState.isSyncing ? "animate-spin" : ""}`}
                  />
                  Sincronizar ahora
                </button>
              </div>
            </div>

            {/* Cuerpo scrollable */}
            <div className="flex-1 space-y-5 overflow-y-auto p-5">
              {/* Sección 1: Alertas Rojas de Conflicto (CHECK stock >= 0) */}
              <section>
                <div className="mb-2.5 flex items-center justify-between">
                  <h3 className="flex items-center gap-2 text-sm font-bold text-red-700">
                    <AlertTriangle className="h-4 w-4" />
                    Conflictos de Ventas ({conflictSalesCount})
                  </h3>
                  {conflictCount >= 1 && (
                    <button
                      type="button"
                      disabled={retryingAll || !syncState.isOnline}
                      onClick={() => void handleRetryAll()}
                      className="cursor-pointer rounded-md bg-red-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                    >
                      {retryingAll ? "Reintentando..." : "🔄 Reintentar todo ahora"}
                    </button>
                  )}
                </div>

                {conflictSalesCount === 0 ? (
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs font-medium text-emerald-800">
                    No hay ventas con conflicto de stock. Todo cuadra con Neon.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {conflictSales.some(
                      (s) => s.conflictItems && s.conflictItems.length > 0
                    ) ? (
                      <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-900">
                        Neon protegió el stock con{" "}
                        <code className="font-mono font-semibold">
                          CHECK (stock &gt;= 0)
                        </code>
                        . Revisa el stock faltante en{" "}
                        <Link
                          href="/inventario"
                          onClick={() => setDrawerOpen(false)}
                          className="font-bold underline"
                        >
                          Inventario
                        </Link>
                        , ingresa la mercadería y presiona{" "}
                        <strong>Reintentar con 1 clic</strong>.
                      </div>
                    ) : (
                      <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-900">
                        Algunas ventas fueron rechazadas por validación o
                        configuración del local. Revisa el motivo en cada
                        tarjeta para reintentar o descartarla.
                      </div>
                    )}

                    {conflictSales.map((sale) => (
                      <div
                        key={sale.clientSaleId}
                        className="rounded-xl border-2 border-red-300 bg-white p-4 shadow-sm"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="text-sm font-bold text-slate-900 tabular-nums">
                              Venta {formatCLP(sale.totalAmount)} •{" "}
                              {formatPaymentMethodDetail(
                                sale.paymentMethod,
                                sale.cardType
                              )}
                            </div>
                            <div className="text-xs text-slate-500">
                              Cobrada el {formatDateTimeCL(sale.soldAt)} •{" "}
                              {sale.items.length}{" "}
                              {sale.items.length === 1 ? "ítem" : "ítems"}
                            </div>
                          </div>
                          <span className="rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-bold text-red-700">
                            CONFLICTO
                          </span>
                        </div>

                        {sale.lastError && (
                          <p className="mt-2 rounded-md bg-red-50 px-2.5 py-1.5 text-xs text-red-800">
                            {sale.lastError}
                          </p>
                        )}

                        {sale.conflictItems && sale.conflictItems.length > 0 && (
                          <div className="mt-2.5 space-y-1.5 rounded-lg border border-red-200 bg-red-50/50 p-2.5">
                            <div className="text-[11px] font-bold uppercase tracking-wide text-red-700">
                              Detalle de stock insuficiente en Neon:
                            </div>
                            {sale.conflictItems.map((ci) => (
                              <div
                                key={ci.productId}
                                className="flex items-center justify-between text-xs text-slate-800"
                              >
                                <span className="font-semibold">
                                  {ci.productName}
                                </span>
                                <span className="tabular-nums text-red-700 font-semibold">
                                  Vendido: {ci.requestedQty} • En Neon:{" "}
                                  {ci.availableStock}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}

                        <div className="mt-3 flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={
                              retryingId === sale.clientSaleId ||
                              !syncState.isOnline
                            }
                            onClick={() => void handleRetrySingle(sale)}
                            className="inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-red-600 px-3 py-2 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-50"
                          >
                            <RefreshCw
                              className={`h-3.5 w-3.5 ${
                                retryingId === sale.clientSaleId
                                  ? "animate-spin"
                                  : ""
                              }`}
                            />
                            {retryingId === sale.clientSaleId
                              ? "Reintentando..."
                              : "Reintentar sincronización (1 clic)"}
                          </button>

                          {sale.conflictItems &&
                          sale.conflictItems.length > 0 ? (
                            <Link
                              href="/inventario"
                              onClick={() => setDrawerOpen(false)}
                              className="inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                            >
                              Ajustar en Inventario
                            </Link>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                void discardConflictSale(sale.clientSaleId)
                              }
                              className="inline-flex cursor-pointer items-center justify-center rounded-lg border border-red-200 bg-white px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-50"
                            >
                              Descartar venta
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Sección 2: Inventario Offline Pendiente / Conflictos (FIFO antes que ventas) */}
              <section>
                <h3 className="mb-2.5 text-sm font-bold text-slate-800">
                  Cambios de Inventario Offline ({pendingInventoryCount + conflictInventoryCount})
                </h3>
                {pendingInventoryCount === 0 && conflictInventoryCount === 0 ? (
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs text-slate-600">
                    No hay productos ni entradas de stock pendientes de subir a Neon.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {conflictInventory.map((mut) => (
                      <div
                        key={mut.clientMutationId}
                        className="rounded-xl border-2 border-red-300 bg-white p-3.5 shadow-sm"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="text-xs font-extrabold text-slate-900">
                              {mut.mutationType === "create_product"
                                ? "Nuevo producto"
                                : mut.mutationType === "update_product"
                                  ? "Edición de producto"
                                  : "Movimiento de stock"}{" "}
                              • {mut.productNameSnapshot}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {formatDateTimeCL(mut.createdAt)}
                            </div>
                          </div>
                          <span className="rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-bold text-red-700">
                            CONFLICTO
                          </span>
                        </div>
                        {mut.lastError && (
                          <p className="mt-1.5 rounded bg-red-50 px-2 py-1 text-xs text-red-800">
                            {mut.lastError}
                          </p>
                        )}
                        <div className="mt-2.5 flex items-center gap-2">
                          <button
                            type="button"
                            disabled={
                              retryingId === mut.clientMutationId ||
                              !syncState.isOnline
                            }
                            onClick={() => void handleRetrySingleInventory(mut)}
                            className="inline-flex flex-1 cursor-pointer items-center justify-center gap-1 rounded-lg bg-red-600 px-2.5 py-1.5 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-50"
                          >
                            <RefreshCw className="h-3.5 w-3.5" />
                            Reintentar
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDiscardInventory(mut)}
                            className="cursor-pointer rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-100"
                          >
                            Descartar
                          </button>
                        </div>
                      </div>
                    ))}

                    {pendingInventory.map((mut) => (
                      <div
                        key={mut.clientMutationId}
                        className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5"
                      >
                        <div>
                          <div className="text-xs font-bold text-slate-900">
                            {mut.mutationType === "create_product"
                              ? "Nuevo producto"
                              : mut.mutationType === "update_product"
                                ? "Editar producto"
                                : "Stock"}{" "}
                            • {mut.productNameSnapshot}
                          </div>
                          <div className="text-[11px] text-slate-600">
                            {formatDateTimeCL(mut.createdAt)} • Se sube antes que las ventas
                          </div>
                        </div>
                        <span className="rounded-full bg-emerald-200 px-2.5 py-0.5 text-[10px] font-bold text-emerald-900">
                          {mut.syncStatus === "syncing"
                            ? "SUBIENDO..."
                            : "EN COLA"}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Sección 3: Cola Pendiente de Ventas (FIFO) */}
              <section>
                <h3 className="mb-2.5 text-sm font-bold text-slate-800">
                  Cola Pendiente de Ventas ({pendingSalesCount})
                </h3>
                {pendingSalesCount === 0 ? (
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs text-slate-600">
                    No hay ventas pendientes esperando conexión.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {pendingSales.map((sale) => (
                      <div
                        key={sale.clientSaleId}
                        className="flex items-center justify-between rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-2.5"
                      >
                        <div>
                          <div className="text-sm font-bold text-slate-900 tabular-nums">
                            {formatCLP(sale.totalAmount)} •{" "}
                            {formatPaymentMethodDetail(
                              sale.paymentMethod,
                              sale.cardType
                            )}
                          </div>
                          <div className="text-xs text-slate-600">
                            {formatDateTimeCL(sale.soldAt)} •{" "}
                            {sale.items.length} ítems
                          </div>
                        </div>
                        <span className="rounded-full bg-amber-200 px-2.5 py-0.5 text-[11px] font-bold text-amber-900">
                          {sale.syncStatus === "syncing"
                            ? "SUBIENDO..."
                            : "EN COLA"}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
