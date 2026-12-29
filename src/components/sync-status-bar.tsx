"use client";

import { useLiveQuery } from "dexie-react-hooks";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  LogOut,
  Package,
  ReceiptText,
  RefreshCw,
  Settings,
  ShoppingCart,
  Store,
  WifiOff,
  X,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import {
  formatCLP,
  formatDateTimeCL,
  PAYMENT_METHOD_LABELS,
} from "@/lib/currency";
import {
  getContrastTextForHex,
  normalizeHexColor,
} from "@/lib/logo-resize";
import {
  clearActiveLocalStoreSession,
  posDb,
  SYNC_META_KEYS,
  type LocalSaleOutbox,
  type LocalStoreInfo,
} from "@/lib/offline/db";
import {
  getSyncEngineState,
  retryAllConflictSales,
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

const NAV_ITEMS = [
  { href: "/caja", label: "Caja", icon: ShoppingCart },
  { href: "/inventario", label: "Inventario", icon: Package },
  { href: "/ventas", label: "Ventas", icon: ReceiptText },
  { href: "/configuracion", label: "Configuración", icon: Settings },
] as const;

export function SyncStatusBar() {
  const pathname = usePathname();
  // Rutas sin barra superior ni motor de sincronización: captura móvil QR, login y panel maestro
  const isStandaloneRoute =
    pathname.startsWith("/subir-factura") ||
    pathname === "/login" ||
    pathname.startsWith("/admin");
  const [syncState, setSyncState] = useState<SyncEngineState>(getSyncEngineState);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [installPrompt, setInstallPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [retryingAll, setRetryingAll] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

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
    const [pending, syncing, conflicts] = await Promise.all([
      posDb.salesOutbox.where("syncStatus").equals("pending").toArray(),
      posDb.salesOutbox.where("syncStatus").equals("syncing").toArray(),
      posDb.salesOutbox.where("syncStatus").equals("conflict").toArray(),
    ]);

    conflicts.sort((a, b) => b.soldAt.localeCompare(a.soldAt));
    pending.sort((a, b) => a.soldAt.localeCompare(b.soldAt));

    return {
      pendingSales: [...syncing, ...pending],
      conflictSales: conflicts,
      pendingCount: pending.length + syncing.length,
      conflictCount: conflicts.length,
    };
  }, []);

  const pendingCount = outboxSummary?.pendingCount ?? 0;
  const conflictCount = outboxSummary?.conflictCount ?? 0;
  const conflictSales = outboxSummary?.conflictSales ?? [];
  const pendingSales = outboxSummary?.pendingSales ?? [];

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
      await retryAllConflictSales();
    } finally {
      setRetryingAll(false);
    }
  }

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await fetch("/api/auth/logout", {
        method: "POST",
        cache: "no-store",
      });
    } catch {
      // Continuar con limpieza local aunque falte red
    } finally {
      clearActiveLocalStoreSession();
      window.location.href = "/login";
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
    statusLabel = `${conflictCount} ${conflictCount === 1 ? "venta requiere" : "ventas requieren"} ajuste de stock`;
    StatusIcon = AlertTriangle;
  } else if (!syncState.isOnline) {
    statusBadgeClass =
      "bg-orange-500/20 text-orange-200 border-orange-400/60 hover:bg-orange-500/30";
    statusLabel =
      pendingCount > 0
        ? `Sin internet — Modo Offline (${pendingCount} ${pendingCount === 1 ? "venta guardada" : "ventas guardadas"} en este PC)`
        : "Sin internet — Modo Offline activo";
    StatusIcon = WifiOff;
  } else if (syncState.isSyncing || pendingCount > 0) {
    statusBadgeClass =
      "bg-amber-500/20 text-amber-200 border-amber-400/50 hover:bg-amber-500/30";
    statusLabel =
      pendingCount > 0
        ? `Sincronizando ${pendingCount} ${pendingCount === 1 ? "venta" : "ventas"} con la nube...`
        : "Sincronizando catálogo...";
    StatusIcon = RefreshCw;
    spinIcon = true;
  }

  if (isStandaloneRoute) {
    return null;
  }

  return (
    <>
      <header className="sticky top-0 z-40 border-b border-slate-800 bg-slate-950 text-white shadow-md">
        <div className="mx-auto flex h-16 max-w-[1600px] items-center justify-between gap-3 px-4">
          {/* Izquierda: Marca + Navegación principal */}
          <div className="flex items-center gap-4">
            <Link
              href="/caja"
              className="flex items-center gap-2.5 rounded-lg pr-2 transition-opacity hover:opacity-90"
            >
              {storeLogoUrl ? (
                <div className="flex h-9 w-9 items-center justify-center overflow-hidden rounded-lg bg-white p-0.5 shadow-sm">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={storeLogoUrl}
                    alt={storeName}
                    className="max-h-full max-w-full object-contain"
                  />
                </div>
              ) : (
                <div
                  className="flex h-9 w-9 items-center justify-center rounded-lg shadow-sm"
                  style={{
                    backgroundColor: brandColor,
                    color: brandContrast,
                  }}
                >
                  <Store className="h-5 w-5 stroke-[2.4]" />
                </div>
              )}
              <div className="hidden sm:block leading-tight">
                <div className="text-sm font-bold tracking-tight text-white">
                  {storeName}
                </div>
                <div className="text-[11px] font-medium text-slate-400">
                  POS Almacén • CLP IVA 19%
                </div>
              </div>
            </Link>

            <nav className="flex items-center gap-1" aria-label="Navegación principal">
              {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
                const active =
                  pathname === href || pathname.startsWith(`${href}/`);
                return (
                  <Link
                    key={href}
                    href={href}
                    style={
                      active
                        ? {
                            backgroundColor: brandColor,
                            color: brandContrast,
                          }
                        : undefined
                    }
                    className={`flex items-center gap-2 rounded-lg px-3 py-2.5 text-[15px] font-bold transition-colors sm:px-4 ${
                      active
                        ? "shadow-sm"
                        : "text-slate-300 hover:bg-slate-800 hover:text-white"
                    }`}
                  >
                    <Icon className="h-5 w-5" />
                    <span className="hidden md:inline">{label}</span>
                  </Link>
                );
              })}
            </nav>
          </div>

          {/* Derecha: Semáforo Offline/Sync + Botón Instalar PWA + Cambiar local */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              className={`flex cursor-pointer items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-semibold transition-colors sm:text-sm ${statusBadgeClass}`}
              title="Abrir bandeja de sincronización y conflictos"
            >
              <StatusIcon
                className={`h-4 w-4 shrink-0 ${spinIcon ? "animate-spin" : ""}`}
              />
              <span className="max-w-[260px] truncate sm:max-w-[420px]">
                {statusLabel}
              </span>
            </button>

            {installPrompt && (
              <button
                type="button"
                onClick={handleInstallPwa}
                className="hidden cursor-pointer items-center gap-1.5 rounded-lg border border-sky-400/50 bg-sky-500/20 px-3 py-1.5 text-xs font-semibold text-sky-200 transition-colors hover:bg-sky-500/30 md:flex"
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
              className="flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-slate-800 px-2.5 text-xs font-semibold text-slate-400 transition-colors hover:border-slate-700 hover:bg-slate-800 hover:text-white disabled:opacity-50"
            >
              <LogOut className="h-4 w-4 shrink-0" />
              <span className="hidden xl:inline">
                {loggingOut ? "Saliendo..." : "Cambiar local"}
              </span>
            </button>
          </div>
        </div>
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
              <button
                type="button"
                disabled={syncState.isSyncing}
                onClick={() => void runSyncCycle()}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${syncState.isSyncing ? "animate-spin" : ""}`}
                />
                Sincronizar ahora
              </button>
            </div>

            {/* Cuerpo scrollable */}
            <div className="flex-1 space-y-5 overflow-y-auto p-5">
              {/* Sección 1: Alertas Rojas de Conflicto (CHECK stock >= 0) */}
              <section>
                <div className="mb-2.5 flex items-center justify-between">
                  <h3 className="flex items-center gap-2 text-sm font-bold text-red-700">
                    <AlertTriangle className="h-4 w-4" />
                    Conflictos de Stock ({conflictCount})
                  </h3>
                  {conflictCount > 1 && (
                    <button
                      type="button"
                      disabled={retryingAll || !syncState.isOnline}
                      onClick={handleRetryAll}
                      className="cursor-pointer rounded-md bg-red-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                    >
                      {retryingAll ? "Reintentando..." : "Reintentar todas"}
                    </button>
                  )}
                </div>

                {conflictCount === 0 ? (
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs font-medium text-emerald-800">
                    No hay ventas con conflicto de stock. Todo cuadra con Neon.
                  </div>
                ) : (
                  <div className="space-y-3">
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

                    {conflictSales.map((sale) => (
                      <div
                        key={sale.clientSaleId}
                        className="rounded-xl border-2 border-red-300 bg-white p-4 shadow-sm"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="text-sm font-bold text-slate-900 tabular-nums">
                              Venta {formatCLP(sale.totalAmount)} •{" "}
                              {PAYMENT_METHOD_LABELS[sale.paymentMethod]}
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

                          <Link
                            href="/inventario"
                            onClick={() => setDrawerOpen(false)}
                            className="inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            Ajustar en Inventario
                          </Link>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Sección 2: Cola Pendiente (FIFO) */}
              <section>
                <h3 className="mb-2.5 text-sm font-bold text-slate-800">
                  Cola Pendiente de Envío ({pendingCount})
                </h3>
                {pendingCount === 0 ? (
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
                            {PAYMENT_METHOD_LABELS[sale.paymentMethod]}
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
