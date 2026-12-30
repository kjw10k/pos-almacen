import { and, eq } from "drizzle-orm";
import {
  ArrowRight,
  Barcode,
  Printer,
  ShieldCheck,
  Sparkles,
  Store,
  WifiOff,
} from "lucide-react";
import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { stores } from "@/db/schema";
import { STORE_SESSION_COOKIE, verifyStoreSession } from "@/lib/auth";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  // Si el usuario ya tiene sesión válida y su tienda sigue activa, redirigir directo a /caja
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get(STORE_SESSION_COOKIE)?.value;
    const storeId = await verifyStoreSession(token);
    if (storeId) {
      const [activeStore] = await db
        .select({ id: stores.id })
        .from(stores)
        .where(and(eq(stores.id, storeId), eq(stores.isActive, true)))
        .limit(1);
      if (activeStore) {
        redirect("/caja");
      }
    }
  } catch (err) {
    // Re-lanzar redirecciones internas de Next.js; ante fallos de red mostrar portada neutra
    if (
      err &&
      typeof err === "object" &&
      "digest" in err &&
      String((err as { digest?: unknown }).digest ?? "").startsWith(
        "NEXT_REDIRECT"
      )
    ) {
      throw err;
    }
  }

  return (
    <div className="flex min-h-screen flex-col bg-slate-950 text-white">
      {/* Barra superior neutra de la plataforma */}
      <header className="border-b border-slate-800/80 bg-slate-950/90 backdrop-blur-sm">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500 text-slate-950 shadow-sm">
              <Store className="h-5 w-5 stroke-[2.4]" />
            </div>
            <div className="leading-tight">
              <div className="text-sm font-black tracking-tight text-white">
                POS Almacén Chile
              </div>
              <div className="text-[11px] font-medium text-slate-400">
                Plataforma Punto de Venta &amp; Inventario IA
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <Link
              href="/login"
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-black text-slate-950 transition-colors hover:bg-emerald-400 sm:text-sm"
            >
              Ingresar a mi Negocio
              <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
        </div>
      </header>

      {/* Hero principal neutro */}
      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col justify-center px-4 py-14 sm:px-6 lg:py-20">
        <div className="mx-auto max-w-3xl text-center">
          <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-1 text-xs font-bold text-emerald-300">
            <WifiOff className="h-3.5 w-3.5" />
            Funciona 100% sin internet • IVA 19% CLP • Multi-Local
          </div>

          <h1 className="mt-6 text-4xl font-black tracking-tight text-white sm:text-5xl lg:text-6xl">
            Punto de Venta moderno para{" "}
            <span className="text-emerald-400">almacenes y minimarkets</span>
          </h1>

          <p className="mx-auto mt-5 max-w-2xl text-base leading-relaxed text-slate-300 sm:text-lg">
            Cobra rápido con pistola USB o cámara del celular, ingresa facturas
            de proveedores con Inteligencia Artificial y controla tu stock en
            tiempo real incluso cuando se corta internet.
          </p>

          <div className="mt-9 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <Link
              href="/login"
              className="inline-flex w-full items-center justify-center gap-2.5 rounded-2xl bg-emerald-500 px-8 py-4 text-base font-black text-slate-950 shadow-lg shadow-emerald-500/20 transition-all hover:bg-emerald-400 sm:w-auto"
            >
              <Store className="h-5 w-5" />
              Ingresar a mi Negocio
              <ArrowRight className="h-5 w-5" />
            </Link>
          </div>
        </div>

        {/* Tarjetas de capacidades */}
        <div className="mt-16 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
              <WifiOff className="h-5 w-5" />
            </div>
            <h2 className="mt-3.5 text-sm font-extrabold text-white">
              Caja e Inventario Offline
            </h2>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
              Sigue cobrando, creando productos y recibiendo stock aunque se
              caiga la red. Sincronización automática al reconectar.
            </p>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-500/15 text-sky-400">
              <Sparkles className="h-5 w-5" />
            </div>
            <h2 className="mt-3.5 text-sm font-extrabold text-white">
              Facturas de Proveedor con IA
            </h2>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
              Saca una foto a la factura desde tu celular y revisa cantidades,
              displays y costos netos antes de ingresar al stock.
            </p>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400">
              <Barcode className="h-5 w-5" />
            </div>
            <h2 className="mt-3.5 text-sm font-extrabold text-white">
              Pistola USB y Cámara Móvil
            </h2>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
              Compatible con lectores láser de código de barras y escáner con
              cámara trasera para productos envasados y a granel.
            </p>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-purple-500/15 text-purple-400">
              <Printer className="h-5 w-5" />
            </div>
            <h2 className="mt-3.5 text-sm font-extrabold text-white">
              Ticket Térmico 58 / 80 mm
            </h2>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
              Desglose exacto de IVA 19% en CLP, cálculo de vuelto al instante e
              impresión térmica personalizada con tu marca.
            </p>
          </div>
        </div>
      </main>

      {/* Pie discreto con acceso al Panel Maestro */}
      <footer className="border-t border-slate-800/80 bg-slate-950">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-5 text-xs text-slate-500 sm:px-6">
          <span>POS Almacén Chile • Plataforma Multi-Tienda</span>
          <Link
            href="/admin/tiendas"
            className="inline-flex items-center gap-1.5 font-semibold text-slate-400 transition-colors hover:text-white"
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            Administración de Tiendas
          </Link>
        </div>
      </footer>
    </div>
  );
}
