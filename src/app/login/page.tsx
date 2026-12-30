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
} from "lucide-react";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import {
  setActiveLocalStoreId,
  type LocalStoreInfo,
} from "@/lib/offline/db";

export default function LoginPage() {
  const [accessCode, setAccessCode] = useState("");
  const [showCode, setShowCode] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const cleaned = accessCode.trim();
    if (!cleaned) {
      setError("Ingresa la clave de acceso de tu almacén.");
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

      setActiveLocalStoreId(data.store.id);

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
    <div className="flex min-h-screen flex-col items-center justify-center bg-slate-950 px-4 py-10">
      <div className="mb-4 w-full max-w-md">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-bold text-slate-400 transition-colors hover:bg-slate-900 hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Volver al inicio
        </Link>
      </div>

      <div className="w-full max-w-md overflow-hidden rounded-3xl border border-slate-800 bg-white shadow-2xl">
        {/* Cabecera 100% neutra de la plataforma */}
        <div className="flex flex-col items-center bg-slate-900 px-6 py-8 text-center text-white">
          <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-emerald-500 text-slate-950 shadow-md">
            <Store className="h-9 w-9 stroke-[2.2]" />
          </div>

          <h1 className="mt-4 text-2xl font-black tracking-tight">
            POS Almacén Chile
          </h1>
          <p className="mt-1 text-xs font-medium text-slate-300">
            Ingresa la clave de acceso de tu negocio para abrir Caja e
            Inventario
          </p>
        </div>

        {/* Formulario */}
        <form onSubmit={handleSubmit} className="space-y-4 p-6">
          {error && (
            <div className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-3 text-xs font-bold text-red-800">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
              <span>{error}</span>
            </div>
          )}

          <div>
            <label
              htmlFor="access-code"
              className="mb-1.5 block text-xs font-extrabold uppercase tracking-wide text-slate-600"
            >
              Clave de Acceso del Local
            </label>
            <div className="relative">
              <KeyRound className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                id="access-code"
                type={showCode ? "text" : "password"}
                autoFocus
                autoComplete="current-password"
                value={accessCode}
                onChange={(e) => setAccessCode(e.target.value)}
                placeholder="Ingresa tu clave de acceso"
                className="w-full rounded-xl border-2 border-slate-300 bg-slate-50 py-3 pr-12 pl-10 text-base font-bold text-slate-900 placeholder:font-normal placeholder:text-slate-400 focus:border-emerald-600 focus:bg-white focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowCode((v) => !v)}
                aria-label={showCode ? "Ocultar clave" : "Mostrar clave"}
                className="absolute inset-y-0 right-0 flex w-11 cursor-pointer items-center justify-center text-slate-400 hover:text-slate-700"
              >
                {showCode ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-emerald-600 py-3.5 text-sm font-black text-white shadow-md transition-colors hover:bg-emerald-700 disabled:opacity-60"
          >
            {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
            {submitting ? "Verificando clave..." : "Ingresar a mi Negocio"}
          </button>

          <div className="flex items-center justify-between border-t border-slate-100 pt-4 text-[11px] text-slate-400">
            <span>Sesión segura por 30 días • Offline-First</span>
            <Link
              href="/admin/tiendas"
              className="inline-flex items-center gap-1 font-semibold text-slate-500 hover:text-slate-900"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              Admin
            </Link>
          </div>
        </form>
      </div>
    </div>
  );
}
