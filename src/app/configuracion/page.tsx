"use client";

import { useLiveQuery } from "dexie-react-hooks";
import {
  AlertTriangle,
  CheckCircle2,
  ImagePlus,
  Loader2,
  Palette,
  Printer,
  Save,
  Settings,
  Store,
  Trash2,
  WifiOff,
} from "lucide-react";
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import {
  getStoreSettingsAction,
  updateStoreSettingsAction,
} from "@/actions/store";
import { MercadoPagoSettingsCard } from "@/components/mercadopago-settings-card";
import { QuickCommonItemsSettingsCard } from "@/components/quick-common-items-settings-card";
import { FeatureGate } from "@/components/store-config-provider";
import { formatCLP } from "@/lib/currency";
import {
  getDataUrlBinaryBytes,
  processStoreLogoFile,
} from "@/lib/logo-processor";
import {
  BRAND_COLOR_PRESETS,
  getContrastTextForHex,
  normalizeHexColor,
} from "@/lib/logo-resize";
import {
  getLocalStoreConfig,
  saveLastStoreBranding,
  saveLocalStoreConfig,
  type LocalStoreInfo,
} from "@/lib/offline/db";
import {
  INITIAL_SYNC_ENGINE_STATE,
  pullCatalogDelta,
  subscribeSyncEngine,
  type SyncEngineState,
} from "@/lib/offline/sync-engine";
import {
  formatChileanRutLive,
  validateChileanRut,
} from "@/lib/sanitize";
import {
  DEFAULT_STORE_INFO,
  printThermalTicket,
} from "@/lib/thermal-ticket";

export default function ConfiguracionPage() {
  const [syncState, setSyncState] = useState<SyncEngineState>(
    INITIAL_SYNC_ENGINE_STATE
  );
  const [name, setName] = useState("");
  const [rut, setRut] = useState("");
  const [address, setAddress] = useState("");
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  const [primaryColor, setPrimaryColor] = useState<string>("#10b981");
  const [ticketFooter, setTicketFooter] = useState(
    DEFAULT_STORE_INFO.ticketFooter ?? "¡Gracias por su compra!"
  );
  const [ticketWidthMm, setTicketWidthMm] = useState<58 | 80>(80);
  const logoInputRef = useRef<HTMLInputElement>(null);

  const hydratedFromDexieRef = useRef(false);
  const userEditedRef = useRef(false);
  const [rutError, setRutError] = useState<string | null>(null);
  const [processingLogo, setProcessingLogo] = useState(false);
  const [logoOptimizationNotice, setLogoOptimizationNotice] = useState<
    string | null
  >(null);
  const [logoError, setLogoError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  useEffect(() => {
    return subscribeSyncEngine(setSyncState);
  }, []);

  // Lectura instantánea desde la tabla local `storeConfig` en Dexie.js (sin esperar Neon)
  const localStore = useLiveQuery(async () => {
    return getLocalStoreConfig();
  }, []);

  function applyStoreToForm(store: LocalStoreInfo) {
    setName(store.name);
    setRut(store.rut ? formatChileanRutLive(store.rut) : "");
    setRutError(null);
    setAddress(store.address ?? "");
    setLogoUrl(store.logoUrl ?? null);
    setPrimaryColor(normalizeHexColor(store.primaryColor));
    setTicketFooter(store.ticketFooter ?? "¡Gracias por su compra!");
    setTicketWidthMm(store.ticketWidthMm === 58 ? 58 : 80);
  }

  // 1° Hidratación instantánea desde Dexie.js (cero parpadeos al abrir o recargar)
  useEffect(() => {
    if (localStore && !hydratedFromDexieRef.current && !userEditedRef.current) {
      applyStoreToForm(localStore);
      hydratedFromDexieRef.current = true;
    }
  }, [localStore]);

  // 2° Sincronización silenciosa en segundo plano con Neon (actualiza Dexie `storeConfig`
  // y refresca el formulario solo si el usuario aún no editó ningún campo)
  useEffect(() => {
    if (!syncState.isOnline) return;
    let active = true;

    (async () => {
      const res = await getStoreSettingsAction();
      if (!active || !res.ok || !res.data) return;

      await saveLocalStoreConfig(res.data);
      if (!userEditedRef.current) {
        applyStoreToForm(res.data);
        hydratedFromDexieRef.current = true;
      }
    })();

    return () => {
      active = false;
    };
  }, [syncState.isOnline]);

  function validateRutOnBlur() {
    const trimmed = rut.trim();
    if (!trimmed) {
      setRutError(null);
      return;
    }
    const check = validateChileanRut(trimmed);
    setRutError(check.valid ? null : "RUT inválido");
  }

  async function handleLogoSelected(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setMessage(null);
    setLogoError(null);
    setLogoOptimizationNotice(null);
    setProcessingLogo(true);
    try {
      const processed = await processStoreLogoFile(file);
      userEditedRef.current = true;
      setLogoUrl(processed.dataUrl);
      setLogoOptimizationNotice(
        `Logo optimizado automáticamente (${processed.sizeKB} KB • ${processed.width}×${processed.height}px)`
      );
    } catch (err) {
      const friendlyError =
        err instanceof Error
          ? err.message
          : "No se pudo procesar el archivo. Asegúrate de elegir una imagen PNG, JPG o WEBP válida.";
      setLogoError(friendlyError);
      setMessage({
        type: "error",
        text: friendlyError,
      });
    } finally {
      setProcessingLogo(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setMessage(null);

    if (!syncState.isOnline) {
      setMessage({
        type: "error",
        text: "Sin internet para guardar cambios.",
      });
      return;
    }

    if (!name.trim()) {
      setMessage({ type: "error", text: "Nombre del almacén obligatorio" });
      return;
    }

    if (rut.trim().length > 0) {
      const check = validateChileanRut(rut);
      if (!check.valid) {
        setRutError("RUT inválido");
        setMessage({
          type: "error",
          text: "RUT inválido",
        });
        return;
      }
    }
    setRutError(null);

    setSaving(true);
    try {
      const cleanColor = normalizeHexColor(primaryColor);
      const res = await updateStoreSettingsAction({
        name: name.trim(),
        rut: rut.trim() || null,
        address: address.trim() || null,
        logoUrl,
        primaryColor: cleanColor,
        ticketFooter: ticketFooter.trim() || null,
        ticketWidthMm,
      });

      if (!res.ok || !res.data) {
        setMessage({
          type: "error",
          text: res.error ?? "No se pudo guardar la configuración.",
        });
        return;
      }

      // Persistir inmediatamente en la tabla local `storeConfig` de Dexie.js
      await saveLocalStoreConfig(res.data);
      saveLastStoreBranding({
        name: res.data.name,
        logoUrl: res.data.logoUrl ?? null,
        primaryColor: normalizeHexColor(res.data.primaryColor),
      });
      userEditedRef.current = false;
      applyStoreToForm(res.data);
      void pullCatalogDelta();

      setMessage({
        type: "success",
        text: "Configuración e identidad visual guardadas y sincronizadas en Caja.",
      });
    } finally {
      setSaving(false);
    }
  }

  const previewStore: LocalStoreInfo = {
    id: localStore?.id ?? "preview",
    name: name.trim() || "Mi Almacén",
    rut: rut.trim() || null,
    address: address.trim() || null,
    logoUrl,
    primaryColor: normalizeHexColor(primaryColor),
    ticketFooter: ticketFooter.trim() || "¡Gracias por su compra!",
    ticketWidthMm,
    taxRate: 19,
  };

  function handleTestPrint() {
    printThermalTicket({
      store: previewStore,
      widthMm: ticketWidthMm,
      sale: {
        ticketNumber: "#PRUEBA-001",
        soldAt: new Date().toISOString(),
        paymentMethod: "cash",
        cashReceived: 5000,
        changeGiven: 1410,
        netAmount: 3017,
        taxAmount: 573,
        totalAmount: 3590,
        items: [
          {
            productNameSnapshot: "Coca-Cola Original 1.5L",
            quantity: 1,
            unitPriceGross: 2190,
            lineTotalGross: 2190,
          },
          {
            productNameSnapshot: "Pan Marraqueta (kg)",
            quantity: 1,
            unitPriceGross: 1400,
            lineTotalGross: 1400,
          },
        ],
      },
    });
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-4 sm:p-6">
      <h1 className="flex items-center gap-2.5 text-3xl font-black tracking-tight text-slate-900">
        <Settings className="h-7 w-7 text-emerald-600" />
        Configuración
      </h1>

      {!syncState.isOnline && (
        <div className="flex items-center gap-2.5 rounded-xl border border-orange-300 bg-orange-50 px-4 py-2.5 text-sm font-semibold text-orange-950">
          <WifiOff className="h-4 w-4 shrink-0 text-orange-600" />
          <span>Sin internet — guardar cambios requiere conexión</span>
        </div>
      )}

      {message && (
        <div
          className={`flex items-center gap-2.5 rounded-xl border px-4 py-3 text-sm font-semibold ${
            message.type === "success"
              ? "border-emerald-300 bg-emerald-50 text-emerald-900"
              : "border-red-300 bg-red-50 text-red-800"
          }`}
        >
          {message.type === "success" && (
            <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" />
          )}
          <span>{message.text}</span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Formulario */}
        <form
          onSubmit={handleSubmit}
          className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs lg:col-span-7"
        >
          <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
            <Store className="h-5 w-5 text-emerald-600" />
            <h2 className="text-base font-extrabold text-slate-900">
              Datos del Almacén
            </h2>
          </div>

          <div>
            <label
              htmlFor="store-name"
              className="mb-1.5 block text-sm font-bold tracking-wide text-slate-700 uppercase"
            >
              Nombre del Almacén *
            </label>
            <input
              id="store-name"
              type="text"
              required
              maxLength={120}
              value={name}
              onChange={(e) => {
                userEditedRef.current = true;
                setName(e.target.value);
              }}
              placeholder="Ej. Almacén Don Pedro"
              className="w-full rounded-xl border border-slate-300 px-4 py-3 text-base font-bold text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="store-rut"
                className="mb-1.5 block text-sm font-bold tracking-wide text-slate-700 uppercase"
              >
                RUT del Negocio
              </label>
              <input
                id="store-rut"
                type="text"
                inputMode="text"
                maxLength={12}
                value={rut}
                onChange={(e) => {
                  userEditedRef.current = true;
                  setRut(formatChileanRutLive(e.target.value));
                  if (rutError) setRutError(null);
                  if (message?.type === "error") setMessage(null);
                }}
                onBlur={validateRutOnBlur}
                placeholder="Ej. 76.543.210-K"
                className={`w-full rounded-xl border px-4 py-3 font-mono text-base text-slate-900 focus:outline-none ${
                  rutError
                    ? "border-red-400 bg-red-50/40 focus:border-red-600"
                    : "border-slate-300 focus:border-emerald-600"
                }`}
              />
              {rutError && (
                <p className="mt-1 flex items-center gap-1 text-xs font-bold text-red-700">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  <span>{rutError}</span>
                </p>
              )}
            </div>

            <div>
              <label className="mb-1.5 block text-sm font-bold tracking-wide text-slate-700 uppercase">
                Ancho Impresora Térmica
              </label>
              <div className="grid grid-cols-2 gap-2">
                {([58, 80] as const).map((w) => (
                  <button
                    key={w}
                    type="button"
                    onClick={() => {
                      userEditedRef.current = true;
                      setTicketWidthMm(w);
                    }}
                    className={`h-12 cursor-pointer rounded-xl border-2 text-base font-extrabold transition-colors ${
                      ticketWidthMm === w
                        ? "border-slate-900 bg-slate-900 text-white"
                        : "border-slate-200 bg-white text-slate-700 hover:border-slate-400"
                    }`}
                  >
                    {w} mm
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div>
            <label
              htmlFor="store-address"
              className="mb-1.5 block text-sm font-bold tracking-wide text-slate-700 uppercase"
            >
              Dirección
            </label>
            <input
              id="store-address"
              type="text"
              maxLength={200}
              value={address}
              onChange={(e) => {
                userEditedRef.current = true;
                setAddress(e.target.value);
              }}
              placeholder="Ej. Av. Los Leones 450, Providencia"
              className="w-full rounded-xl border border-slate-300 px-4 py-3 text-base text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
          </div>

          {/* Identidad Visual: Logo del Local y Color de Marca */}
          <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wide text-slate-700">
                <Palette className="h-4 w-4 text-emerald-600" />
                Logo y Color
              </div>
              {logoUrl && !logoOptimizationNotice && (
                <span className="text-[11px] font-semibold text-slate-500">
                  Peso actual: {Math.max(1, Math.round(getDataUrlBinaryBytes(logoUrl) / 1024))} KB
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <input
                ref={logoInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => void handleLogoSelected(e)}
                className="hidden"
              />
              <button
                type="button"
                disabled={processingLogo}
                onClick={() => logoInputRef.current?.click()}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-800 hover:bg-slate-100 disabled:opacity-60"
              >
                {processingLogo ? (
                  <Loader2 className="h-4 w-4 animate-spin text-emerald-600" />
                ) : (
                  <ImagePlus className="h-4 w-4" />
                )}
                {processingLogo
                  ? "Optimizando logo..."
                  : logoUrl
                    ? "Cambiar Logo"
                    : "Subir Logo (PNG/JPG/WEBP)"}
              </button>
              {logoUrl && (
                <button
                  type="button"
                  onClick={() => {
                    userEditedRef.current = true;
                    setLogoUrl(null);
                    setLogoOptimizationNotice(null);
                    setLogoError(null);
                  }}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-xl border border-red-200 bg-white px-3 py-2 text-xs font-bold text-red-700 hover:bg-red-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Quitar
                </button>
              )}
            </div>

            {logoOptimizationNotice && (
              <div className="flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-900">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                <span>{logoOptimizationNotice}</span>
              </div>
            )}

            {logoError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2.5 text-xs font-bold text-red-800"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                <span>{logoError}</span>
              </div>
            )}

            {/* Vista previa dual en vivo: Barra Superior + Ticket Térmico B/N */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-slate-800 bg-slate-950 p-3 text-white">
                <div className="mb-2 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Vista en Barra Superior
                </div>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    {logoUrl ? (
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-white p-0.5">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={logoUrl}
                          alt="Logo barra superior"
                          className="max-h-full max-w-full object-contain"
                        />
                      </div>
                    ) : (
                      <div
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"
                        style={{
                          backgroundColor: normalizeHexColor(primaryColor),
                          color: getContrastTextForHex(
                            normalizeHexColor(primaryColor)
                          ),
                        }}
                      >
                        <Store className="h-5 w-5" />
                      </div>
                    )}
                    <div className="min-w-0 leading-tight">
                      <div className="truncate text-xs font-bold text-white">
                        {previewStore.name}
                      </div>
                      <div className="text-[10px] text-slate-400">
                        POS Almacén
                      </div>
                    </div>
                  </div>
                  <span
                    className="shrink-0 rounded-md px-2 py-1 text-[10px] font-black"
                    style={{
                      backgroundColor: normalizeHexColor(primaryColor),
                      color: getContrastTextForHex(
                        normalizeHexColor(primaryColor)
                      ),
                    }}
                  >
                    Caja
                  </span>
                </div>
              </div>

              <div className="rounded-xl border border-slate-300 bg-white p-3 text-slate-900">
                <div className="mb-2 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Ticket Térmico (Blanco y Negro)
                </div>
                <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-slate-300 py-2 text-center">
                  {logoUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={logoUrl}
                      alt="Logo ticket blanco y negro"
                      className="max-h-10 max-w-[110px] object-contain grayscale contrast-150"
                    />
                  ) : (
                    <span className="text-[11px] italic text-slate-400">
                      Sin logo cargado
                    </span>
                  )}
                  <div className="mt-1 font-mono text-[10px] font-extrabold uppercase text-slate-900">
                    {previewStore.name}
                  </div>
                </div>
              </div>
            </div>

            <div>
              <span className="mb-1.5 block text-xs font-semibold text-slate-600">
                Color principal
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {BRAND_COLOR_PRESETS.map((preset) => {
                  const selected =
                    normalizeHexColor(primaryColor) === preset.hex;
                  return (
                    <button
                      key={preset.hex}
                      type="button"
                      onClick={() => {
                        userEditedRef.current = true;
                        setPrimaryColor(preset.hex);
                      }}
                      title={preset.name}
                      className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border-2 transition-transform ${
                        selected
                          ? "scale-110 border-slate-900 ring-2 ring-slate-400"
                          : "border-white shadow-xs hover:scale-105"
                      }`}
                      style={{ backgroundColor: preset.hex }}
                    />
                  );
                })}
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-bold text-slate-700">
                  <span>Personalizado</span>
                  <input
                    type="color"
                    value={normalizeHexColor(primaryColor)}
                    onChange={(e) => {
                      userEditedRef.current = true;
                      setPrimaryColor(e.target.value);
                    }}
                    className="h-5 w-6 cursor-pointer border-0 bg-transparent p-0"
                  />
                </label>
              </div>
            </div>
          </div>

          <div>
            <label
              htmlFor="store-footer"
              className="mb-1.5 block text-sm font-bold tracking-wide text-slate-700 uppercase"
            >
              Mensaje al Pie del Ticket
            </label>
            <textarea
              id="store-footer"
              rows={3}
              maxLength={260}
              value={ticketFooter}
              onChange={(e) => {
                userEditedRef.current = true;
                setTicketFooter(e.target.value);
              }}
              placeholder="Ej. ¡Gracias por preferir nuestro almacén! Horario: 08:30 a 21:30 hrs."
              className="w-full rounded-xl border border-slate-300 px-4 py-3 text-base text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <button
              type="button"
              onClick={handleTestPrint}
              className="inline-flex h-12 cursor-pointer items-center gap-2 rounded-xl border border-slate-300 bg-white px-5 text-base font-bold text-slate-700 hover:bg-slate-50"
            >
              <Printer className="h-4 w-4" />
              Imprimir Ticket de Prueba ({ticketWidthMm}mm)
            </button>

            <button
              type="submit"
              disabled={saving || !syncState.isOnline}
              className="inline-flex h-12 cursor-pointer items-center gap-2 rounded-xl bg-emerald-600 px-7 text-base font-black text-white shadow-sm hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600"
            >
              <Save className="h-4 w-4" />
              {saving ? "Guardando..." : "Guardar Cambios"}
            </button>
          </div>
        </form>

        {/* Vista previa en vivo del ticket térmico */}
        <div className="flex flex-col items-center rounded-2xl border border-slate-200 bg-slate-100 p-5 lg:col-span-5">
          <div className="mb-3 text-xs font-extrabold uppercase tracking-wider text-slate-500">
            Vista Previa Ticket Térmico ({ticketWidthMm}mm)
          </div>

          <div
            className={`rounded-lg border border-slate-300 bg-white p-4 font-mono text-slate-900 shadow-md ${
              ticketWidthMm === 58 ? "w-[230px] text-[11px]" : "w-[300px] text-xs"
            }`}
          >
            <div className="text-center">
              {previewStore.logoUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={previewStore.logoUrl}
                  alt="Logo en ticket"
                  className="mx-auto mb-1.5 max-h-12 max-w-[120px] object-contain grayscale contrast-125"
                />
              )}
              <div className="text-sm font-extrabold uppercase">
                {previewStore.name}
              </div>
              {previewStore.rut && (
                <div className="text-[11px] text-slate-700">
                  RUT: {previewStore.rut}
                </div>
              )}
              {previewStore.address && (
                <div className="text-[11px] text-slate-700">
                  {previewStore.address}
                </div>
              )}
            </div>

            <div className="my-2 border-t border-dashed border-slate-400" />

            <div className="flex justify-between">
              <span>Comprobante</span>
              <span className="font-bold">#000123</span>
            </div>
            <div className="flex justify-between">
              <span>Pago</span>
              <span>Efectivo</span>
            </div>

            <div className="my-2 border-t border-dashed border-slate-400" />

            <div className="space-y-1">
              <div className="flex justify-between gap-2 font-bold">
                <span>1x Coca-Cola 1.5L</span>
                <span className="tabular-nums">{formatCLP(2190)}</span>
              </div>
              <div className="flex justify-between gap-2 font-bold">
                <span>1x Pan Marraqueta</span>
                <span className="tabular-nums">{formatCLP(1400)}</span>
              </div>
            </div>

            <div className="my-2 border-t border-dashed border-slate-400" />

            <div className="flex justify-between tabular-nums">
              <span>Monto Neto</span>
              <span>{formatCLP(3017)}</span>
            </div>
            <div className="flex justify-between tabular-nums">
              <span>IVA (19%)</span>
              <span>{formatCLP(573)}</span>
            </div>
            <div className="mt-1 flex justify-between text-sm font-black tabular-nums">
              <span>TOTAL</span>
              <span>{formatCLP(3590)}</span>
            </div>

            <div className="my-2 border-t border-dashed border-slate-400" />

            <div className="my-2 border border-slate-900 p-1.5 text-center text-[10px] font-extrabold uppercase leading-snug">
              Comprobante interno - No válido como boleta SII
            </div>

            <div className="mt-2 whitespace-pre-wrap text-center text-[11px] text-slate-700">
              {previewStore.ticketFooter}
            </div>
          </div>
        </div>
      </div>

      {/* Accesos rápidos de Producto Común (Envases y Varios) */}
      <FeatureGate feature="commonProducts">
        <QuickCommonItemsSettingsCard
          store={localStore ?? null}
          isOnline={syncState.isOnline}
          onUpdated={(nextStore) => {
            void saveLocalStoreConfig(nextStore);
            void pullCatalogDelta();
          }}
        />
      </FeatureGate>

      {/* Integración multi-tienda con Terminal Mercado Pago Point Smart (Modo PDV / Standalone) */}
      <FeatureGate feature="mercadoPagoPoint">
        <MercadoPagoSettingsCard
          store={localStore ?? null}
          isOnline={syncState.isOnline}
          onUpdated={(nextStore) => {
            void saveLocalStoreConfig(nextStore);
          }}
        />
      </FeatureGate>
    </div>
  );
}
