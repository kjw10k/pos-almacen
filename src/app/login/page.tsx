"use client";

import {
  AlertTriangle,
  ArrowLeft,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  ShieldCheck,
  Store,
  X,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import {
  clearLogoutBackupNotice,
  deleteGuestIndexedDbIfExists,
  loadLogoutBackupNotice,
  saveLastStoreBranding,
  saveLastStoreConfigSnapshot,
  setActiveLocalStoreId,
  type LocalStoreInfo,
  type LogoutBackupNotice,
} from "@/lib/offline/db";

// Anchos relativos de las barras del código decorativo (patrón fijo, sin aleatoriedad)
const BARCODE_BARS = [
  2, 1, 3, 1, 2, 4, 1, 2, 1, 3, 2, 1, 1, 4, 2, 1, 3, 1, 2, 2, 1, 4, 1, 3, 2, 1,
  2, 3, 1, 1, 4, 2, 1, 2, 3, 1, 2, 1, 4, 1, 2, 3, 1, 2, 2, 1, 3, 1, 4, 2,
];

function DecorativeBarcode() {
  let x = 0;
  const rects: Array<{ x: number; w: number }> = [];
  BARCODE_BARS.forEach((w, i) => {
    if (i % 2 === 0) rects.push({ x, w });
    x += w;
  });
  return (
    <svg
      viewBox={`0 0 ${x} 40`}
      preserveAspectRatio="none"
      aria-hidden="true"
      className="h-28 w-full"
    >
      {rects.map((r) => (
        <rect key={r.x} x={r.x} y={0} width={r.w} height={40} fill="#0f172a" />
      ))}
    </svg>
  );
}

export default function LoginPage() {
  const [accessCode, setAccessCode] = useState("");
  const [showCode, setShowCode] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [backupNotice, setBackupNotice] = useState<LogoutBackupNotice | null>(
    null
  );

  useEffect(() => {
    setBackupNotice(loadLogoutBackupNotice());
  }, []);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const cleaned = accessCode.trim();
    if (!cleaned) {
      setError("Ingresa la clave de acceso de tu local.");
      return;
    }

    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ accessCode: cleaned }),
      });

      const data = (await res.json().catch(() => null)) as
        | { store?: LocalStoreInfo; error?: string }
        | null;

      if (!res.ok || !data?.store) {
        setError(data?.error ?? "Clave de acceso incorrecta.");
        return;
      }

      // Sobrescritura atómica de identidad y configuración de la tienda recién autenticada
      setActiveLocalStoreId(data.store.id);
      saveLastStoreBranding({
        name: data.store.name,
        logoUrl: data.store.logoUrl ?? null,
        primaryColor: data.store.primaryColor || "#10b981",
      });
      saveLastStoreConfigSnapshot(data.store);
      clearLogoutBackupNotice();
      deleteGuestIndexedDbIfExists();

      // Navegación completa para inicializar Dexie.js aislado para este store_id
      window.location.href = "/caja";
    } catch {
      setError(
        "No fue posible conectar con el servidor. Verifica tu conexión a internet."
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="grid min-h-screen bg-white lg:grid-cols-2">
      {/* Columna izquierda: formulario */}
      <div className="flex flex-col justify-between px-6 py-8 sm:px-12 lg:px-16">
        <div className="flex items-center justify-between gap-4">
          <Link
            href="/"
            className="flex items-center gap-2.5"
            aria-label="POS Almacén Chile, ir al inicio"
          >
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-pizarra text-white">
              <Store className="h-5 w-5" aria-hidden="true" />
            </span>
            <span className="text-base font-extrabold tracking-tight text-ink">
              POS Almacén Chile
            </span>
          </Link>
        </div>

        <div className="mx-auto w-full max-w-md py-10">
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 rounded-lg py-1 text-sm font-bold text-royal hover:underline"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Volver al inicio
          </Link>

          <h1 className="mt-5 text-4xl font-extrabold tracking-tight text-ink">
            Ingresar a mi Local
          </h1>
          <p className="mt-2 text-base text-slate-700">
            Escribe la clave de acceso de tu negocio para abrir la caja.
          </p>

          {backupNotice && (
            <div
              role="status"
              className="mt-5 flex items-start justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950"
            >
              <div className="flex items-start gap-2.5">
                <ShieldCheck
                  className="mt-0.5 h-4 w-4 shrink-0 text-amber-700"
                  aria-hidden="true"
                />
                <div className="space-y-0.5">
                  <div className="font-black">
                    Respaldo local conservado ({backupNotice.storeName})
                  </div>
                  <p className="font-medium text-amber-900">
                    Quedaron{" "}
                    <strong>
                      {backupNotice.total}{" "}
                      {backupNotice.total === 1
                        ? "operación pendiente"
                        : "operaciones pendientes"}
                    </strong>{" "}
                    guardadas en este equipo. Se sincronizarán automáticamente
                    cuando vuelvas a iniciar sesión con internet.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  clearLogoutBackupNotice();
                  setBackupNotice(null);
                }}
                className="cursor-pointer rounded-lg p-1 text-amber-800 hover:bg-amber-200/60"
                aria-label="Cerrar aviso de respaldo"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-8 space-y-5" noValidate>
            <div>
              <label
                htmlFor="access-code"
                className="mb-2 block text-sm font-bold text-ink"
              >
                Clave de acceso del local
              </label>
              <div className="relative">
                <KeyRound
                  className="pointer-events-none absolute top-1/2 left-4 h-5 w-5 -translate-y-1/2 text-slate-500"
                  aria-hidden="true"
                />
                <input
                  id="access-code"
                  name="accessCode"
                  type={showCode ? "text" : "password"}
                  autoFocus
                  autoComplete="current-password"
                  spellCheck={false}
                  autoCapitalize="off"
                  value={accessCode}
                  onChange={(e) => setAccessCode(e.target.value)}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? "login-error" : undefined}
                  placeholder="Tu clave de acceso…"
                  className="h-14 w-full rounded-xl border-2 border-slate-300 bg-white pr-14 pl-12 text-lg font-semibold text-ink placeholder:font-normal placeholder:text-slate-500 focus:border-royal focus:ring-4 focus:ring-royal/15 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowCode((v) => !v)}
                  aria-label={showCode ? "Ocultar clave" : "Mostrar clave"}
                  aria-pressed={showCode}
                  className="absolute inset-y-0 right-0 flex w-14 cursor-pointer items-center justify-center rounded-r-xl text-slate-600 hover:text-ink"
                >
                  {showCode ? (
                    <EyeOff className="h-5 w-5" aria-hidden="true" />
                  ) : (
                    <Eye className="h-5 w-5" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>

            {error && (
              <div
                id="login-error"
                role="alert"
                className="flex items-start gap-2.5 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm font-bold text-red-800"
              >
                <AlertTriangle
                  className="mt-0.5 h-4 w-4 shrink-0 text-red-700"
                  aria-hidden="true"
                />
                <span>{error}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="flex h-16 w-full cursor-pointer items-center justify-center gap-2.5 rounded-2xl bg-cta text-xl font-extrabold text-white shadow-md hover:bg-emerald-800 disabled:cursor-wait disabled:bg-emerald-800"
            >
              {submitting && (
                <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
              )}
              {submitting ? "Verificando clave…" : "Entrar a la caja"}
            </button>
          </form>

          <p className="mt-6 text-sm text-slate-600">
            El acceso queda recordado por 30 días en este equipo.
          </p>
        </div>

        <div className="flex items-center justify-between gap-4 text-sm text-slate-600">
          <span>© {new Date().getFullYear()} POS Almacén Chile</span>
          <Link
            href="/admin/tiendas"
            className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 font-semibold text-slate-600 hover:text-ink"
          >
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            Admin
          </Link>
        </div>
      </div>

      {/* Columna derecha: panel de marca */}
      <div className="hidden flex-col justify-between bg-deep p-12 text-white lg:flex xl:p-16">
        <span className="self-start rounded-full bg-white/15 px-4 py-1.5 text-sm font-semibold text-white ring-1 ring-white/25">
          Espacio de trabajo del local
        </span>

        <div>
          <div className="rounded-3xl bg-white p-6 shadow-2xl">
            <DecorativeBarcode />
            <p className="mt-3 text-center font-mono text-sm font-bold tracking-[0.3em] text-ink">
              7 801234 500011
            </p>
          </div>

          <h2 className="mt-10 text-4xl font-extrabold tracking-tight xl:text-5xl xl:leading-[1.1]">
            Todo listo para abrir tu caja.
          </h2>
          <p className="mt-4 max-w-md text-lg text-slate-200">
            Tus ventas, tu stock y tus precios en un solo lugar, incluso cuando
            se cae el internet.
          </p>
        </div>

        <p className="text-sm font-semibold text-slate-200">
          Hecho para el comercio local chileno
        </p>
      </div>
    </div>
  );
}
