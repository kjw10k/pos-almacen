"use client";

import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Copy,
  Edit3,
  FileSpreadsheet,
  KeyRound,
  Loader2,
  LogOut,
  Package,
  Plus,
  Power,
  RefreshCw,
  ShieldCheck,
  Store,
  X,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  getVerticalPresetList,
  resolveStoreConfig,
  STORE_FEATURE_KEYS,
  STORE_FEATURE_META,
  type ResolvedStoreConfig,
  type StoreFeatureFlags,
  type StoreFeatureKey,
  type StoreFeatureOverrides,
  type StoreModuleConfigs,
} from "@/config/verticals";
import {
  BRAND_COLOR_PRESETS,
  getContrastTextForHex,
  normalizeHexColor,
} from "@/lib/logo-resize";
import { formatChileanRutLive } from "@/lib/sanitize";

interface AdminStoreRow {
  id: string;
  name: string;
  rut: string | null;
  accessCodeHint: string;
  primaryColor: string;
  logoUrl: string | null;
  isActive: boolean;
  monthlyInvoiceLimit: number;
  businessType: string;
  featureOverrides: StoreFeatureOverrides;
  uiOverrides: Record<string, unknown>;
  moduleConfigs: StoreModuleConfigs;
  storeConfig?: ResolvedStoreConfig;
  createdAt: string;
  activeProducts: number;
  monthlyInvoices: number;
  totalInvoices: number;
}

const VERTICAL_PRESET_LIST = getVerticalPresetList();

function getPresetDefaultFeatures(businessType: string): StoreFeatureFlags {
  return { ...resolveStoreConfig({ businessType }).features };
}

function countEnabledFeatures(features: StoreFeatureFlags): number {
  return STORE_FEATURE_KEYS.filter((k) => features[k]).length;
}

export default function MasterAdminStoresPage() {
  const [authChecked, setAuthChecked] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [password, setPassword] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(false);

  const [stores, setStores] = useState<AdminStoreRow[]>([]);
  const [monthLabel, setMonthLabel] = useState("");
  const [loadingStores, setLoadingStores] = useState(false);
  const [storesError, setStoresError] = useState<string | null>(null);
  const [copiedKeyBanner, setCopiedKeyBanner] = useState(false);
  const [oneTimeKeyNotice, setOneTimeKeyNotice] = useState<{
    storeName: string;
    plainCode: string;
  } | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  // Modal Crear Tienda
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newAccessCode, setNewAccessCode] = useState("");
  const [newRut, setNewRut] = useState("");
  const [newColor, setNewColor] = useState("#10b981");
  const [newMonthlyLimit, setNewMonthlyLimit] = useState("200");
  const [newBusinessType, setNewBusinessType] = useState("almacen");
  const [newFeatures, setNewFeatures] = useState<StoreFeatureFlags>(() =>
    getPresetDefaultFeatures("almacen")
  );
  const [newDefaultMargin, setNewDefaultMargin] = useState("30");
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  // Modal Editar Tienda
  const [editingStore, setEditingStore] = useState<AdminStoreRow | null>(null);
  const [editName, setEditName] = useState("");
  const [editAccessCode, setEditAccessCode] = useState("");
  const [editColor, setEditColor] = useState("#10b981");
  const [editMonthlyLimit, setEditMonthlyLimit] = useState("200");
  const [editBusinessType, setEditBusinessType] = useState("almacen");
  const [editFeatures, setEditFeatures] = useState<StoreFeatureFlags>(() =>
    getPresetDefaultFeatures("almacen")
  );
  const [editDefaultMargin, setEditDefaultMargin] = useState("30");
  const [editError, setEditError] = useState<string | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  const loadStores = useCallback(async () => {
    setLoadingStores(true);
    setStoresError(null);
    try {
      const res = await fetch("/api/admin/stores", { cache: "no-store" });
      if (res.status === 401) {
        setAuthenticated(false);
        return;
      }
      const data = (await res.json().catch(() => null)) as {
        stores?: AdminStoreRow[];
        monthLabel?: string;
        month?: string;
        error?: string;
      } | null;
      if (!res.ok || !data?.stores) {
        setStoresError(data?.error ?? "Error al cargar las tiendas.");
        return;
      }
      setStores(data.stores);
      setMonthLabel(data.monthLabel ?? data.month ?? "");
    } catch {
      setStoresError("No se pudo conectar con el servidor.");
    } finally {
      setLoadingStores(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/admin/auth", { cache: "no-store" });
        const data = (await res.json().catch(() => null)) as {
          authenticated?: boolean;
        } | null;
        if (!active) return;
        const ok = Boolean(data?.authenticated);
        setAuthenticated(ok);
        if (ok) {
          void loadStores();
        }
      } finally {
        if (active) setAuthChecked(true);
      }
    })();
    return () => {
      active = false;
    };
  }, [loadStores]);

  async function handleAdminLogin(e: FormEvent) {
    e.preventDefault();
    if (!password.trim()) {
      setAuthError("Ingresa la contraseña maestra.");
      return;
    }
    setAuthError(null);
    setAuthLoading(true);
    try {
      const res = await fetch("/api/admin/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ password }),
      });
      const data = (await res.json().catch(() => null)) as {
        error?: string;
      } | null;
      if (!res.ok) {
        setAuthError(data?.error ?? "Contraseña maestra incorrecta.");
        return;
      }
      setPassword("");
      setAuthenticated(true);
      await loadStores();
    } catch {
      setAuthError("No fue posible conectar con el servidor.");
    } finally {
      setAuthLoading(false);
    }
  }

  async function handleAdminLogout() {
    await fetch("/api/admin/auth", { method: "DELETE", cache: "no-store" });
    setAuthenticated(false);
    setStores([]);
  }

  async function handleCreateStore(e: FormEvent) {
    e.preventDefault();
    setCreateError(null);
    setCreating(true);
    try {
      const parsedMargin = Math.min(
        500,
        Math.max(
          0,
          Number.parseInt(newDefaultMargin.replace(/[^\d]/g, "") || "30", 10)
        )
      );
      const res = await fetch("/api/admin/stores", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: newName.trim(),
          accessCode: newAccessCode.trim(),
          rut: newRut.trim() || null,
          primaryColor: newColor,
          monthlyInvoiceLimit: Math.max(
            0,
            Number.parseInt(newMonthlyLimit.replace(/[^\d]/g, "") || "200", 10)
          ),
          businessType: newBusinessType,
          featureOverrides: newFeatures,
          moduleConfigs: {
            defaultTargetMarginPercent: parsedMargin,
          },
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        error?: string;
      } | null;
      if (!res.ok) {
        setCreateError(data?.error ?? "No se pudo crear la tienda.");
        return;
      }
      const createdName = newName.trim();
      const createdCode = newAccessCode.trim();
      setCreateOpen(false);
      setNewName("");
      setNewAccessCode("");
      setNewRut("");
      setNewColor("#10b981");
      setNewMonthlyLimit("200");
      setNewBusinessType("almacen");
      setNewFeatures(getPresetDefaultFeatures("almacen"));
      setNewDefaultMargin("30");
      setCopiedKeyBanner(false);
      setOneTimeKeyNotice({ storeName: createdName, plainCode: createdCode });
      await loadStores();
    } catch {
      setCreateError("Error de conexión al crear la tienda.");
    } finally {
      setCreating(false);
    }
  }

  function openEditModal(store: AdminStoreRow) {
    const resolved = store.storeConfig ?? resolveStoreConfig(store);
    setEditingStore(store);
    setEditName(store.name);
    setEditAccessCode("");
    setEditColor(normalizeHexColor(store.primaryColor));
    setEditMonthlyLimit(String(store.monthlyInvoiceLimit ?? 200));
    setEditBusinessType(store.businessType || "almacen");
    setEditFeatures({ ...resolved.features });
    setEditDefaultMargin(
      String(resolved.moduleConfigs.defaultTargetMarginPercent ?? 30)
    );
    setEditError(null);
  }

  async function handleSaveEdit(e: FormEvent) {
    e.preventDefault();
    if (!editingStore) return;
    setEditError(null);
    setSavingEdit(true);
    try {
      const trimmedNewCode = editAccessCode.trim();
      const parsedMargin = Math.min(
        500,
        Math.max(
          0,
          Number.parseInt(editDefaultMargin.replace(/[^\d]/g, "") || "30", 10)
        )
      );
      const res = await fetch(`/api/admin/stores/${editingStore.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: editName.trim(),
          ...(trimmedNewCode.length > 0 ? { accessCode: trimmedNewCode } : {}),
          primaryColor: editColor,
          monthlyInvoiceLimit: Math.max(
            0,
            Number.parseInt(editMonthlyLimit.replace(/[^\d]/g, "") || "200", 10)
          ),
          businessType: editBusinessType,
          featureOverrides: editFeatures,
          moduleConfigs: {
            ...(editingStore.moduleConfigs ?? {}),
            defaultTargetMarginPercent: parsedMargin,
          },
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        error?: string;
      } | null;
      if (!res.ok) {
        setEditError(data?.error ?? "No se pudo actualizar la tienda.");
        return;
      }
      const updatedName = editName.trim();
      setEditingStore(null);
      if (trimmedNewCode.length > 0) {
        setCopiedKeyBanner(false);
        setOneTimeKeyNotice({
          storeName: updatedName,
          plainCode: trimmedNewCode,
        });
      }
      await loadStores();
    } catch {
      setEditError("Error de conexión al guardar cambios.");
    } finally {
      setSavingEdit(false);
    }
  }

  async function handleToggleActive(store: AdminStoreRow) {
    setTogglingId(store.id);
    setStoresError(null);
    try {
      const res = await fetch(`/api/admin/stores/${store.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: !store.isActive }),
      });
      const data = (await res.json().catch(() => null)) as {
        error?: string;
      } | null;
      if (!res.ok) {
        setStoresError(data?.error ?? "No se pudo cambiar el estado.");
        return;
      }
      await loadStores();
    } catch {
      setStoresError("Error de conexión al cambiar el estado.");
    } finally {
      setTogglingId(null);
    }
  }

  async function handleCopyOneTimeCode(plainCode: string) {
    try {
      await navigator.clipboard.writeText(plainCode);
      setCopiedKeyBanner(true);
      setTimeout(() => setCopiedKeyBanner(false), 2500);
    } catch {
      // Silenciar si el navegador bloquea portapapeles
    }
  }

  if (!authChecked) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950 text-slate-300">
        <Loader2 className="h-7 w-7 animate-spin text-emerald-400" />
      </div>
    );
  }

  if (!authenticated) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-slate-950 px-4 py-10">
        <div className="w-full max-w-md overflow-hidden rounded-3xl border border-slate-800 bg-white shadow-2xl">
          <div className="flex flex-col items-center bg-slate-900 px-6 py-8 text-center text-white">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-500/20 text-emerald-400 ring-1 ring-emerald-500/40">
              <ShieldCheck className="h-8 w-8" />
            </div>
            <h1 className="mt-4 text-2xl font-black tracking-tight">
              Panel Maestro SaaS
            </h1>
            <p className="mt-1 text-xs font-medium text-slate-300">
              Administración de tiendas clientes, claves de acceso y consumo IA
            </p>
          </div>

          <form onSubmit={handleAdminLogin} className="space-y-4 p-6">
            {authError && (
              <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-3 text-xs font-bold text-red-800">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                <span>{authError}</span>
              </div>
            )}

            <div>
              <label
                htmlFor="master-password"
                className="mb-1.5 block text-xs font-extrabold uppercase tracking-wide text-slate-600"
              >
                Contraseña Maestra
              </label>
              <div className="relative">
                <KeyRound className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  id="master-password"
                  type="password"
                  autoFocus
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Ingresa MASTER_ADMIN_PASSWORD"
                  className="w-full rounded-xl border-2 border-slate-300 bg-slate-50 py-3 pr-4 pl-10 text-base font-bold text-slate-900 placeholder:font-normal placeholder:text-slate-400 focus:border-slate-900 focus:bg-white focus:outline-none"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={authLoading}
              className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-slate-900 py-3.5 text-sm font-black text-white shadow-md hover:bg-slate-800 disabled:opacity-60"
            >
              {authLoading && <Loader2 className="h-4 w-4 animate-spin" />}
              {authLoading ? "Verificando..." : "Entrar al Panel Maestro"}
            </button>

            <div className="border-t border-slate-100 pt-4 text-center">
              <Link
                href="/login"
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-slate-900"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Volver al ingreso de almacenes
              </Link>
            </div>
          </form>
        </div>
      </div>
    );
  }

  const activeCount = stores.filter((s) => s.isActive).length;
  const totalMonthlyInvoices = stores.reduce(
    (sum, s) => sum + s.monthlyInvoices,
    0
  );

  return (
    <div className="min-h-screen bg-slate-100">
      {/* Barra superior del Panel Maestro */}
      <header className="sticky top-0 z-30 border-b border-slate-800 bg-slate-950 text-white shadow-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-3 px-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-500 text-slate-950">
              <ShieldCheck className="h-5 w-5 stroke-[2.4]" />
            </div>
            <div className="leading-tight">
              <div className="text-sm font-black tracking-tight">
                Panel Maestro • Tiendas SaaS
              </div>
              <div className="text-[11px] text-slate-400">
                Multi-tenant Neon Postgres + Dexie.js
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Link
              href="/login"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-800"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Ir al Login
            </Link>
            <button
              type="button"
              onClick={() => void handleAdminLogout()}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:bg-slate-800 hover:text-white"
            >
              <LogOut className="h-3.5 w-3.5" />
              Salir Admin
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-6 px-4 py-6">
        {/* KPIs */}
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wide text-slate-500">
                Tiendas Registradas
              </span>
              <Store className="h-4 w-4 text-slate-400" />
            </div>
            <div className="mt-2 text-3xl font-black text-slate-900 tabular-nums">
              {stores.length}
            </div>
            <p className="mt-1 text-xs text-slate-500">
              {activeCount} {activeCount === 1 ? "activa" : "activas"} •{" "}
              {stores.length - activeCount} desactivadas
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wide text-slate-500">
                Facturas IA este Mes
              </span>
              <FileSpreadsheet className="h-4 w-4 text-emerald-600" />
            </div>
            <div className="mt-2 text-3xl font-black text-emerald-700 tabular-nums">
              {totalMonthlyInvoices}
            </div>
            <p className="mt-1 text-xs text-slate-500">
              Periodo {monthLabel || "actual"} (zona horaria Chile)
            </p>
          </div>

          <div className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="text-xs font-bold uppercase tracking-wide text-slate-500">
              Acciones Rápidas
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => {
                  setCreateError(null);
                  setCreateOpen(true);
                }}
                className="inline-flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-black text-white shadow-sm hover:bg-emerald-700"
              >
                <Plus className="h-4 w-4" />
                Nueva Tienda
              </button>
              <button
                type="button"
                disabled={loadingStores}
                onClick={() => void loadStores()}
                className="inline-flex cursor-pointer items-center justify-center rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                title="Actualizar listado"
              >
                <RefreshCw
                  className={`h-4 w-4 ${loadingStores ? "animate-spin" : ""}`}
                />
              </button>
            </div>
          </div>
        </div>

        {oneTimeKeyNotice && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border-2 border-emerald-400 bg-emerald-50 px-4 py-3.5 text-emerald-950 shadow-xs">
            <div className="space-y-0.5 text-xs">
              <div className="text-sm font-black">
                Clave encriptada (scrypt) guardada para &ldquo;{oneTimeKeyNotice.storeName}&rdquo;
              </div>
              <p>
                Cópiala ahora si necesitas entregársela al cliente. Por seguridad,
                no se guarda en texto plano y no volverá a mostrarse:
              </p>
            </div>
            <div className="flex items-center gap-2">
              <code className="rounded-lg border border-emerald-300 bg-white px-3 py-1.5 font-mono text-sm font-black text-slate-950">
                {oneTimeKeyNotice.plainCode}
              </code>
              <button
                type="button"
                onClick={() => void handleCopyOneTimeCode(oneTimeKeyNotice.plainCode)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-black text-white hover:bg-emerald-700"
              >
                {copiedKeyBanner ? (
                  <>
                    <Check className="h-3.5 w-3.5" />
                    Copiada
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    Copiar clave
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => setOneTimeKeyNotice(null)}
                className="cursor-pointer rounded-lg p-1.5 text-emerald-800 hover:bg-emerald-100"
                aria-label="Cerrar aviso"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {storesError && (
          <div className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800">
            <AlertTriangle className="h-4 w-4 shrink-0 text-red-600" />
            <span>{storesError}</span>
          </div>
        )}

        {/* Tabla de Tiendas */}
        <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <div>
              <h2 className="text-base font-black text-slate-900">
                Tiendas Independientes ({stores.length})
              </h2>
              <p className="text-xs text-slate-500">
                Cada tienda tiene su propia clave de acceso, inventario, ventas y
                base local aislada en Dexie.js.
              </p>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-bold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-5 py-3">Tienda</th>
                  <th className="px-4 py-3">Rubro y Módulos</th>
                  <th className="px-4 py-3">Clave (access_code)</th>
                  <th className="px-4 py-3">Estado</th>
                  <th className="px-4 py-3 text-right">Productos</th>
                  <th className="px-4 py-3 text-right">Facturas IA (Mes)</th>
                  <th className="px-5 py-3 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loadingStores && stores.length === 0 ? (
                  <tr>
                    <td
                      colSpan={7}
                      className="px-5 py-10 text-center text-slate-500"
                    >
                      <Loader2 className="mx-auto h-6 w-6 animate-spin text-emerald-600" />
                    </td>
                  </tr>
                ) : stores.length === 0 ? (
                  <tr>
                    <td
                      colSpan={7}
                      className="px-5 py-10 text-center text-sm text-slate-500"
                    >
                      No hay tiendas registradas todavía.
                    </td>
                  </tr>
                ) : (
                  stores.map((store) => {
                    const color = normalizeHexColor(store.primaryColor);
                    const contrast = getContrastTextForHex(color);
                    const resolvedCfg =
                      store.storeConfig ?? resolveStoreConfig(store);
                    const enabledModulesCount = countEnabledFeatures(
                      resolvedCfg.features
                    );
                    return (
                      <tr
                        key={store.id}
                        className={`transition-colors hover:bg-slate-50/80 ${
                          store.isActive ? "" : "bg-slate-50/60 opacity-75"
                        }`}
                      >
                        <td className="px-5 py-3.5">
                          <div className="flex items-center gap-3">
                            {store.logoUrl ? (
                              <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-slate-200 bg-white p-1">
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={store.logoUrl}
                                  alt={store.name}
                                  className="max-h-full max-w-full object-contain"
                                />
                              </div>
                            ) : (
                              <div
                                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl shadow-xs"
                                style={{
                                  backgroundColor: color,
                                  color: contrast,
                                }}
                              >
                                <Store className="h-5 w-5" />
                              </div>
                            )}
                            <div>
                              <div className="font-bold text-slate-900">
                                {store.name}
                              </div>
                              <div className="text-xs text-slate-500">
                                {store.rut ? `RUT ${store.rut}` : "Sin RUT"} •{" "}
                                <span className="font-mono text-[11px]">
                                  {store.id.slice(0, 8)}
                                </span>
                              </div>
                            </div>
                          </div>
                        </td>

                        <td className="px-4 py-3.5">
                          <div className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 text-xs font-bold text-slate-800">
                            {resolvedCfg.presetLabel}
                          </div>
                          <div className="mt-0.5 text-[11px] font-semibold text-slate-500 tabular-nums">
                            {enabledModulesCount}/{STORE_FEATURE_KEYS.length}{" "}
                            módulos activos
                          </div>
                        </td>

                        <td className="px-4 py-3.5">
                          <div
                            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-xs font-bold text-slate-800"
                            title="Clave almacenada encriptada con scrypt + salt aleatorio"
                          >
                            <KeyRound className="h-3.5 w-3.5 text-emerald-600" />
                            <span>{store.accessCodeHint}</span>
                          </div>
                        </td>

                        <td className="px-4 py-3.5">
                          {store.isActive ? (
                            <span className="inline-flex items-center rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-bold text-emerald-800">
                              Activa
                            </span>
                          ) : (
                            <span className="inline-flex items-center rounded-full bg-red-100 px-2.5 py-0.5 text-xs font-bold text-red-700">
                              Desactivada
                            </span>
                          )}
                        </td>

                        <td className="px-4 py-3.5 text-right tabular-nums">
                          <span className="inline-flex items-center gap-1 font-semibold text-slate-700">
                            <Package className="h-3.5 w-3.5 text-slate-400" />
                            {store.activeProducts}
                          </span>
                        </td>

                        <td className="px-4 py-3.5 text-right tabular-nums">
                          <div
                            className={`font-black ${
                              store.monthlyInvoices >= store.monthlyInvoiceLimit
                                ? "text-red-600"
                                : "text-slate-900"
                            }`}
                          >
                            {store.monthlyInvoices} / {store.monthlyInvoiceLimit}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {store.totalInvoices} confirmadas total
                          </div>
                        </td>

                        <td className="px-5 py-3.5 text-right">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => openEditModal(store)}
                              className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                              Editar
                            </button>
                            <button
                              type="button"
                              disabled={togglingId === store.id}
                              onClick={() => void handleToggleActive(store)}
                              className={`inline-flex cursor-pointer items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-bold disabled:opacity-50 ${
                                store.isActive
                                  ? "border-red-200 bg-red-50 text-red-700 hover:bg-red-100"
                                  : "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                              }`}
                            >
                              <Power className="h-3.5 w-3.5" />
                              {store.isActive ? "Desactivar" : "Reactivar"}
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      </main>

      {/* Modal: Nueva Tienda */}
      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[1px]">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-lg font-black text-slate-900">
                Crear Nueva Tienda
              </h3>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="cursor-pointer rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleCreateStore} className="mt-4 space-y-4">
              {createError && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-bold text-red-800">
                  {createError}
                </div>
              )}

              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">
                  Nombre inicial del almacén *
                </label>
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Ej: Almacén Doña Rosa"
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-semibold text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">
                  Clave de acceso (mínimo 8 caracteres) *
                </label>
                <input
                  type="text"
                  required
                  minLength={8}
                  value={newAccessCode}
                  onChange={(e) => setNewAccessCode(e.target.value)}
                  placeholder="Ej: donarosa2026"
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 font-mono text-sm font-bold text-slate-900 focus:border-slate-900 focus:outline-none"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  Mínimo 8 caracteres, sin espacios. Se guarda encriptada con scrypt.
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    RUT (opcional)
                  </label>
                  <input
                    type="text"
                    maxLength={12}
                    value={newRut}
                    onChange={(e) =>
                      setNewRut(formatChileanRutLive(e.target.value))
                    }
                    placeholder="Ej: 76.543.210-K"
                    className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 font-mono text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Cuota mensual Facturas IA
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={newMonthlyLimit}
                    onChange={(e) =>
                      setNewMonthlyLimit(e.target.value.replace(/[^\d]/g, ""))
                    }
                    className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-right text-sm font-bold tabular-nums text-slate-900 focus:border-slate-900 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Rubro / Vertical
                  </label>
                  <select
                    value={newBusinessType}
                    onChange={(e) => {
                      const nextType = e.target.value;
                      setNewBusinessType(nextType);
                      const resolved = resolveStoreConfig({
                        businessType: nextType,
                      });
                      setNewFeatures({ ...resolved.features });
                      setNewDefaultMargin(
                        String(resolved.moduleConfigs.defaultTargetMarginPercent)
                      );
                    }}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-semibold text-slate-900 focus:border-slate-900 focus:outline-none"
                  >
                    {VERTICAL_PRESET_LIST.map((preset) => (
                      <option key={preset.id} value={preset.id}>
                        {preset.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Margen objetivo base (%)
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={newDefaultMargin}
                    onChange={(e) =>
                      setNewDefaultMargin(e.target.value.replace(/[^\d]/g, ""))
                    }
                    className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-right text-sm font-bold tabular-nums text-slate-900 focus:border-slate-900 focus:outline-none"
                  />
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-extrabold uppercase tracking-wide text-slate-700">
                    Módulos Habilitados ({countEnabledFeatures(newFeatures)}/
                    {STORE_FEATURE_KEYS.length})
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setNewFeatures(getPresetDefaultFeatures(newBusinessType))
                    }
                    className="cursor-pointer text-[11px] font-bold text-emerald-700 hover:underline"
                  >
                    Restaurar del rubro
                  </button>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {STORE_FEATURE_KEYS.map((key: StoreFeatureKey) => {
                    const meta = STORE_FEATURE_META[key];
                    const checked = newFeatures[key];
                    return (
                      <label
                        key={key}
                        className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 text-xs transition-colors ${
                          checked
                            ? "border-emerald-300 bg-emerald-50/70 text-slate-900"
                            : "border-slate-200 bg-white text-slate-500"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setNewFeatures((prev) => ({
                              ...prev,
                              [key]: e.target.checked,
                            }))
                          }
                          className="mt-0.5 h-4 w-4 accent-emerald-600"
                        />
                        <span className="leading-tight">
                          <span className="block font-bold text-slate-900">
                            {meta.label}
                          </span>
                          <span className="mt-0.5 block text-[11px] text-slate-500">
                            {meta.description}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-bold text-slate-700">
                  Color de marca
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  {BRAND_COLOR_PRESETS.map((preset) => (
                    <button
                      key={preset.hex}
                      type="button"
                      onClick={() => setNewColor(preset.hex)}
                      title={preset.name}
                      style={{ backgroundColor: preset.hex }}
                      className={`h-8 w-8 cursor-pointer rounded-full border-2 transition-transform ${
                        newColor.toLowerCase() === preset.hex.toLowerCase()
                          ? "scale-110 border-slate-900 ring-2 ring-slate-300"
                          : "border-white shadow-xs"
                      }`}
                    />
                  ))}
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCreateOpen(false)}
                  className="cursor-pointer rounded-xl border border-slate-300 px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-black text-white hover:bg-emerald-700 disabled:opacity-60"
                >
                  {creating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Crear Tienda
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Editar Tienda */}
      {editingStore && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[1px]">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-lg font-black text-slate-900">
                Editar Tienda
              </h3>
              <button
                type="button"
                onClick={() => setEditingStore(null)}
                className="cursor-pointer rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="mt-4 space-y-4">
              {editError && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-bold text-red-800">
                  {editError}
                </div>
              )}

              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">
                  Nombre de la tienda *
                </label>
                <input
                  type="text"
                  required
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-semibold text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">
                  Restablecer Clave de Acceso (opcional, mín. 8 caracteres)
                </label>
                <input
                  type="text"
                  minLength={8}
                  value={editAccessCode}
                  onChange={(e) => setEditAccessCode(e.target.value)}
                  placeholder={`Actual: ${editingStore.accessCodeHint} (dejar vacío para mantener)`}
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 font-mono text-sm font-bold text-slate-900 placeholder:font-sans placeholder:font-normal placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  Encriptada con scrypt + salt aleatorio. Mínimo 8 caracteres si
                  deseas reemplazarla.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Rubro / Vertical
                  </label>
                  <select
                    value={editBusinessType}
                    onChange={(e) => {
                      const nextType = e.target.value;
                      setEditBusinessType(nextType);
                      const resolved = resolveStoreConfig({
                        businessType: nextType,
                      });
                      setEditFeatures({ ...resolved.features });
                    }}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-semibold text-slate-900 focus:border-slate-900 focus:outline-none"
                  >
                    {VERTICAL_PRESET_LIST.map((preset) => (
                      <option key={preset.id} value={preset.id}>
                        {preset.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Cuota mensual Facturas IA
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={editMonthlyLimit}
                    onChange={(e) =>
                      setEditMonthlyLimit(e.target.value.replace(/[^\d]/g, ""))
                    }
                    className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-right text-sm font-bold tabular-nums text-slate-900 focus:border-slate-900 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Margen objetivo base (%)
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={editDefaultMargin}
                    onChange={(e) =>
                      setEditDefaultMargin(e.target.value.replace(/[^\d]/g, ""))
                    }
                    className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-right text-sm font-bold tabular-nums text-slate-900 focus:border-slate-900 focus:outline-none"
                  />
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-extrabold uppercase tracking-wide text-slate-700">
                    Módulos Habilitados ({countEnabledFeatures(editFeatures)}/
                    {STORE_FEATURE_KEYS.length})
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setEditFeatures(
                        getPresetDefaultFeatures(editBusinessType)
                      )
                    }
                    className="cursor-pointer text-[11px] font-bold text-emerald-700 hover:underline"
                  >
                    Restaurar del rubro
                  </button>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {STORE_FEATURE_KEYS.map((key: StoreFeatureKey) => {
                    const meta = STORE_FEATURE_META[key];
                    const checked = editFeatures[key];
                    return (
                      <label
                        key={key}
                        className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 text-xs transition-colors ${
                          checked
                            ? "border-emerald-300 bg-emerald-50/70 text-slate-900"
                            : "border-slate-200 bg-white text-slate-500"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setEditFeatures((prev) => ({
                              ...prev,
                              [key]: e.target.checked,
                            }))
                          }
                          className="mt-0.5 h-4 w-4 accent-emerald-600"
                        />
                        <span className="leading-tight">
                          <span className="block font-bold text-slate-900">
                            {meta.label}
                          </span>
                          <span className="mt-0.5 block text-[11px] text-slate-500">
                            {meta.description}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-bold text-slate-700">
                  Color de marca
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  {BRAND_COLOR_PRESETS.map((preset) => (
                    <button
                      key={preset.hex}
                      type="button"
                      onClick={() => setEditColor(preset.hex)}
                      title={preset.name}
                      style={{ backgroundColor: preset.hex }}
                      className={`h-8 w-8 cursor-pointer rounded-full border-2 transition-transform ${
                        editColor.toLowerCase() === preset.hex.toLowerCase()
                          ? "scale-110 border-slate-900 ring-2 ring-slate-300"
                          : "border-white shadow-xs"
                      }`}
                    />
                  ))}
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingStore(null)}
                  className="cursor-pointer rounded-xl border border-slate-300 px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-black text-white hover:bg-slate-800 disabled:opacity-60"
                >
                  {savingEdit && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  )}
                  Guardar Cambios
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
