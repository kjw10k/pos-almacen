import { and, eq } from "drizzle-orm";
import {
  Barcode,
  Check,
  Layers,
  Monitor,
  Printer,
  ShieldCheck,
  Sparkles,
  Store,
  WifiOff,
  X,
} from "lucide-react";
import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { CartPreview } from "@/components/landing/cart-preview";
import { db } from "@/db";
import { stores } from "@/db/schema";
import { STORE_SESSION_COOKIE, verifyStoreSession } from "@/lib/auth";

export const dynamic = "force-dynamic";

const COMPARISON_ROWS: Array<{ topic: string; old: string; ours: string }> = [
  {
    topic: "Cobrar en mostrador",
    old: "Pantallas llenas de menús y botones. Cada venta toma varios clics.",
    ours: "Una sola barra de escaneo. Pasas la pistola, suena el pitido y el producto ya está en el carrito.",
  },
  {
    topic: "Si se cae el internet",
    old: "La caja se detiene o muestra errores hasta que vuelve la conexión.",
    ours: "Sigue cobrando y sumando stock. Todo se sincroniza solo al volver el Wi-Fi, sin duplicar ventas.",
  },
  {
    topic: "Ingresar mercadería",
    old: "Digitar la factura del proveedor línea por línea.",
    ours: "Una foto a la factura: la IA extrae productos, costos netos y displays. Tú revisas y confirmas.",
  },
  {
    topic: "Precios de variantes",
    old: "Cambiar el precio producto por producto y esperar que no se escape ninguno.",
    ours: "Familias de precios: detecta los desfasados y nivela toda la familia con un clic.",
  },
  {
    topic: "IVA y pesos chilenos",
    old: "Planillas aparte para separar neto e IVA.",
    ours: "Neto, IVA 19% y total en CLP exactos en cada venta, con ticket térmico de 58 u 80 mm.",
  },
  {
    topic: "Dónde se usa",
    old: "Instalado en un solo computador del local.",
    ours: "Desde el navegador en PC, tablet o celular, o instalado como app. Sin servidores propios.",
  },
];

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

  const year = new Date().getFullYear();

  return (
    <div className="flex min-h-screen flex-col overflow-x-hidden bg-canvas text-ink">
      {/* Barra superior */}
      <header className="sticky top-0 z-40 border-b border-slate-200 bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
          <Link href="/" className="flex shrink-0 items-center gap-2.5" aria-label="POS Almacén Chile, inicio">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-pizarra text-white">
              <Store className="h-5 w-5" aria-hidden="true" />
            </span>
            <span className="hidden text-base font-extrabold tracking-tight sm:inline">
              POS Almacén Chile
            </span>
          </Link>

          <nav aria-label="Secciones" className="hidden items-center gap-1 md:flex">
            {[
              ["#funciones", "Funciones"],
              ["#diferencias", "Por qué somos distintos"],
              ["#empresa", "Empresa"],
            ].map(([href, label]) => (
              <a
                key={href}
                href={href}
                className="rounded-lg px-3.5 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100 hover:text-ink"
              >
                {label}
              </a>
            ))}
          </nav>

          <Link
            href="/login"
            className="inline-flex h-11 shrink-0 items-center rounded-xl bg-emerald-600 px-4 text-sm font-bold whitespace-nowrap text-white hover:bg-emerald-700 sm:px-5"
          >
            Ingresar a mi Local
          </Link>
        </div>
      </header>

      {/* Hero */}
      <section className="mx-auto grid w-full max-w-6xl items-center gap-10 px-4 py-12 sm:px-6 lg:grid-cols-[1.05fr_1fr] lg:gap-14 lg:py-20">
        <div className="min-w-0">
          <p className="inline-flex items-center gap-2 rounded-full bg-white px-3.5 py-1.5 text-sm font-semibold text-slate-700 ring-1 ring-slate-300">
            <span className="h-2 w-2 rounded-full bg-emerald-600" aria-hidden="true" />
            Punto de venta para almacenes y minimarkets de Chile
          </p>

          <h1 className="mt-5 text-4xl font-extrabold tracking-tight text-ink sm:text-5xl lg:text-6xl lg:leading-[1.05]">
            Cobra con la pistola. Sigue vendiendo aunque se caiga el internet.
          </h1>

          <p className="mt-5 max-w-xl text-lg leading-relaxed text-slate-700">
            Caja ultrarrápida, inventario que se carga con una foto de la
            factura y precios que se nivelan solos. Todo en pesos chilenos, con
            el IVA 19% calculado en cada venta.
          </p>

          <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:items-center">
            <Link
              href="/login"
              className="inline-flex h-16 items-center justify-center rounded-2xl bg-cta px-8 text-xl font-extrabold text-white shadow-lg shadow-emerald-900/15 hover:bg-emerald-800"
            >
              Ingresar a mi Local
            </Link>
            <a
              href="#funciones"
              className="inline-flex h-16 items-center justify-center rounded-2xl border-2 border-slate-300 bg-white px-7 text-lg font-bold text-ink hover:border-royal hover:bg-blue-50"
            >
              Ver funciones
            </a>
          </div>

          <ul className="mt-8 flex flex-wrap gap-x-6 gap-y-2 text-sm font-semibold text-slate-700">
            {[
              "Sin instalar nada",
              "Pistola USB y cámara del celular",
              "Ticket térmico 58 / 80 mm",
            ].map((item) => (
              <li key={item} className="inline-flex items-center gap-1.5">
                <Check className="h-4 w-4 text-emerald-700" aria-hidden="true" />
                {item}
              </li>
            ))}
          </ul>
        </div>

        <div className="min-w-0 rounded-[2rem] bg-deep p-3 sm:p-6">
          <CartPreview />
        </div>
      </section>

      {/* Funcionalidades */}
      <section id="funciones" className="bg-white py-16 sm:py-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6">
          <h2 className="max-w-2xl text-3xl font-extrabold tracking-tight sm:text-4xl">
            Lo que pasa en tu mostrador, resuelto.
          </h2>
          <p className="mt-3 max-w-2xl text-lg text-slate-700">
            Cuatro cosas que un sistema antiguo hace lento o no hace, y que aquí
            vienen listas desde el primer día.
          </p>

          <div className="mt-10 grid gap-5 md:grid-cols-2">
            <article className="rounded-3xl border border-slate-200 bg-canvas p-7">
              <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-pizarra text-white">
                <Barcode className="h-6 w-6" aria-hidden="true" />
              </span>
              <h3 className="mt-5 text-xl font-extrabold">
                Caja ultrarrápida con pistola láser
              </h3>
              <p className="mt-2 text-base leading-relaxed text-slate-700">
                Escaneas y suena el pitido: el producto ya está en el carrito.
                Si no trae código, escribes “pan” o “coca” y eliges de la lista.
                Cobras en efectivo, tarjeta o pago mixto, con el vuelto
                calculado al instante.
              </p>
            </article>

            <article className="rounded-3xl border border-slate-200 bg-canvas p-7">
              <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-pizarra text-white">
                <WifiOff className="h-6 w-6" aria-hidden="true" />
              </span>
              <h3 className="mt-5 text-xl font-extrabold">
                Funciona 100% sin internet
              </h3>
              <p className="mt-2 text-base leading-relaxed text-slate-700">
                Sigue cobrando y sumando stock aunque se caiga el Wi-Fi del
                local. Todo queda guardado en el equipo y se sincroniza solo
                cuando vuelve la conexión, sin duplicar ventas.
              </p>
            </article>

            <article className="rounded-3xl bg-deep p-7 text-white md:row-span-1">
              <div className="flex items-center justify-between gap-3">
                <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-white/15 text-white">
                  <Sparkles className="h-6 w-6" aria-hidden="true" />
                </span>
                <span className="rounded-full bg-ai px-3 py-1 text-sm font-bold text-white ring-1 ring-white/30">
                  Inteligencia Artificial
                </span>
              </div>
              <h3 className="mt-5 text-xl font-extrabold">
                Carga de inventario con IA
              </h3>
              <p className="mt-2 text-base leading-relaxed text-slate-200">
                Saca una foto a la factura del proveedor. La IA extrae los
                productos y sus costos netos, y desglosa los displays por ti.
                Tú revisas y confirmas antes de que cambie el stock.
              </p>
            </article>

            <article className="rounded-3xl border border-slate-200 bg-canvas p-7">
              <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-pizarra text-white">
                <Layers className="h-6 w-6" aria-hidden="true" />
              </span>
              <h3 className="mt-5 text-xl font-extrabold">
                Precios inteligentes por familia
              </h3>
              <p className="mt-2 text-base leading-relaxed text-slate-700">
                Agrupa las variantes automáticamente (sabores, formatos) y, si
                una queda con el precio desfasado, nivela toda la familia con un
                clic. Ves el recargo y la ganancia de cada producto sobre su
                costo con IVA.
              </p>
            </article>
          </div>
        </div>
      </section>

      {/* Comparativa */}
      <section id="diferencias" className="py-16 sm:py-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6">
          <h2 className="max-w-2xl text-3xl font-extrabold tracking-tight sm:text-4xl">
            Por qué somos distintos a los sistemas antiguos.
          </h2>
          <p className="mt-3 max-w-2xl text-lg text-slate-700">
            Los sistemas de siempre fueron pensados para un computador fijo y
            una conexión perfecta. El tuyo no tiene por qué parar.
          </p>

          {/* Tarjetas en móvil */}
          <ul className="mt-10 space-y-4 md:hidden">
            {COMPARISON_ROWS.map((row) => (
              <li key={row.topic} className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
                <h3 className="px-4 pt-4 text-base font-extrabold">{row.topic}</h3>
                <p className="mx-4 mt-3 flex gap-2.5 rounded-xl bg-slate-100 p-3 text-sm text-slate-700">
                  <X className="mt-0.5 h-4 w-4 shrink-0 text-red-700" aria-hidden="true" />
                  <span>
                    <strong className="block text-slate-800">Sistema antiguo</strong>
                    {row.old}
                  </span>
                </p>
                <p className="m-4 mt-2 flex gap-2.5 rounded-xl bg-blue-50 p-3 text-sm font-medium text-ink">
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
                  <span>
                    <strong className="block text-deep">POS Almacén Chile</strong>
                    {row.ours}
                  </span>
                </p>
              </li>
            ))}
          </ul>

          <div className="mt-10 hidden overflow-x-auto rounded-3xl border border-slate-200 bg-white md:block">
            <table className="w-full border-collapse text-left">
              <caption className="sr-only">
                Comparación entre un sistema antiguo y POS Almacén Chile
              </caption>
              <thead>
                <tr>
                  <th scope="col" className="w-[18%] bg-white px-5 py-4 text-sm font-bold text-slate-600">
                    En el día a día
                  </th>
                  <th scope="col" className="w-[38%] bg-slate-100 px-5 py-4 text-base font-bold text-slate-800">
                    Sistema antiguo
                  </th>
                  <th scope="col" className="w-[44%] bg-deep px-5 py-4 text-base font-bold text-white">
                    POS Almacén Chile
                  </th>
                </tr>
              </thead>
              <tbody>
                {COMPARISON_ROWS.map((row) => (
                  <tr key={row.topic} className="border-t border-slate-200 align-top">
                    <th scope="row" className="px-5 py-5 text-base font-extrabold text-ink">
                      {row.topic}
                    </th>
                    <td className="bg-slate-50 px-5 py-5 text-base text-slate-700">
                      <span className="flex gap-2.5">
                        <X className="mt-0.5 h-5 w-5 shrink-0 text-red-700" aria-hidden="true" />
                        <span>
                          <span className="sr-only">Sistema antiguo: </span>
                          {row.old}
                        </span>
                      </span>
                    </td>
                    <td className="bg-blue-50 px-5 py-5 text-base font-medium text-ink">
                      <span className="flex gap-2.5">
                        <Check className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700" aria-hidden="true" />
                        <span>
                          <span className="sr-only">POS Almacén Chile: </span>
                          {row.ours}
                        </span>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Empresa */}
      <section id="empresa" className="bg-white py-16 sm:py-20">
        <div className="mx-auto grid max-w-6xl gap-10 px-4 sm:px-6 lg:grid-cols-2 lg:gap-16">
          <div>
            <h2 className="text-3xl font-extrabold tracking-tight sm:text-4xl">
              Hecho en Chile, para cómo se vende en Chile.
            </h2>
            <p className="mt-4 max-w-lg text-lg leading-relaxed text-slate-700">
              Pesos sin decimales, IVA 19% en cada boleta interna, ticket
              térmico de 58 u 80 mm y pagos en efectivo, tarjeta o mixto. Un
              solo lugar para vender, controlar el stock y revisar el día.
            </p>
          </div>

          <ul className="space-y-4">
            {[
              {
                icon: ShieldCheck,
                title: "Cada local con su propia clave",
                text: "Entras con la clave de tu negocio y ves solo tus productos, tus ventas y tu configuración.",
              },
              {
                icon: Monitor,
                title: "Funciona en PC, tablet o celular",
                text: "Se abre desde el navegador y se puede instalar como app. No necesitas servidor propio.",
              },
              {
                icon: Printer,
                title: "Historial y estadísticas del día",
                text: "Revisa ventas por fecha con neto, IVA y medios de pago, y reimprime el ticket cuando lo pidan.",
              },
            ].map(({ icon: Icon, title, text }) => (
              <li
                key={title}
                className="flex gap-4 rounded-2xl border border-slate-200 bg-canvas p-5"
              >
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-royal text-white">
                  <Icon className="h-5 w-5" aria-hidden="true" />
                </span>
                <div>
                  <h3 className="text-base font-extrabold">{title}</h3>
                  <p className="mt-1 text-base text-slate-700">{text}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* Llamado final */}
      <section className="bg-deep py-14 text-white">
        <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-6 px-4 sm:px-6 md:flex-row md:items-center">
          <div>
            <h2 className="text-3xl font-extrabold tracking-tight sm:text-4xl">
              Abre tu caja hoy.
            </h2>
            <p className="mt-2 text-lg text-slate-200">
              Ingresa con la clave de tu local y empieza a cobrar.
            </p>
          </div>
          <Link
            href="/login"
            className="inline-flex h-16 shrink-0 items-center justify-center rounded-2xl bg-cta px-8 text-xl font-extrabold text-white hover:bg-emerald-800"
          >
            Ingresar a mi Local
          </Link>
        </div>
      </section>

      {/* Pie con acceso discreto a Admin */}
      <footer className="bg-ink text-slate-300">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-6 text-sm sm:px-6">
          <span>© {year} POS Almacén Chile</span>
          <Link
            href="/admin/tiendas"
            className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 font-semibold text-slate-300 hover:text-white"
          >
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            Admin
          </Link>
        </div>
      </footer>
    </div>
  );
}
