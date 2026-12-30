"use client";

import { Barcode, CheckCircle2, Plus, RotateCcw } from "lucide-react";
import { useMemo, useState } from "react";
import { breakdownGrossCLP, formatCLP } from "@/lib/currency";

interface DemoProduct {
  code: string;
  name: string;
  price: number;
}

const DEMO_PRODUCTS: DemoProduct[] = [
  { code: "7801234500011", name: "Leche entera 1 L", price: 1290 },
  { code: "7801234500028", name: "Pan marraqueta 1 kg", price: 2190 },
  { code: "7801234500035", name: "Arroz grado 1 · 1 kg", price: 1590 },
  { code: "7801234500042", name: "Coca-Cola 1,5 L", price: 2290 },
  { code: "7801234500059", name: "Fideos spaghetti 400 g", price: 1190 },
  { code: "7801234500066", name: "Aceite maravilla 1 L", price: 2490 },
];

const INITIAL_QTY: Record<string, number> = {
  [DEMO_PRODUCTS[0].code]: 1,
  [DEMO_PRODUCTS[1].code]: 1,
  [DEMO_PRODUCTS[2].code]: 2,
};

/**
 * Vista previa interactiva de la caja (datos de ejemplo, sin conexión a ninguna tienda).
 */
export function CartPreview() {
  const [qty, setQty] = useState<Record<string, number>>(INITIAL_QTY);
  const [nextScan, setNextScan] = useState(3);
  const [lastCode, setLastCode] = useState<string>(DEMO_PRODUCTS[2].code);
  const [paid, setPaid] = useState(false);

  const lines = useMemo(
    () =>
      DEMO_PRODUCTS.filter((p) => (qty[p.code] ?? 0) > 0).map((p) => ({
        ...p,
        quantity: qty[p.code],
      })),
    [qty]
  );

  const total = lines.reduce((sum, l) => sum + l.price * l.quantity, 0);
  const { netAmount, taxAmount } = breakdownGrossCLP(total);

  function simulateScan() {
    const product = DEMO_PRODUCTS[nextScan % DEMO_PRODUCTS.length];
    setPaid(false);
    setQty((prev) => ({ ...prev, [product.code]: (prev[product.code] ?? 0) + 1 }));
    setLastCode(product.code);
    setNextScan((n) => n + 1);
  }

  function reset() {
    setQty(INITIAL_QTY);
    setLastCode(DEMO_PRODUCTS[2].code);
    setNextScan(3);
    setPaid(false);
  }

  return (
    <div className="rounded-3xl bg-ink p-3 shadow-2xl ring-1 ring-white/10 sm:p-4 min-w-0">
      <div className="flex items-center justify-between px-2 pb-3 text-sm font-semibold text-slate-200">
        <span>Así se ve tu caja</span>
        <span className="rounded-full bg-ai px-3 py-1 text-xs font-bold text-white">
          Vista de ejemplo
        </span>
      </div>

      <div className="overflow-hidden rounded-2xl bg-white text-ink">
        {/* Barra de escaneo */}
        <div className="border-b border-slate-200 bg-slate-50 p-3">
          <div className="flex items-center gap-2.5 rounded-xl border-2 border-royal bg-white px-3.5 py-2.5">
            <Barcode className="h-6 w-6 shrink-0 text-royal" aria-hidden="true" />
            <span className="truncate font-mono text-base font-bold tabular-nums">
              {lastCode}
            </span>
            <span className="ml-auto rounded-md bg-emerald-100 px-2 py-0.5 text-xs font-bold text-emerald-900">
              Agregado
            </span>
          </div>
        </div>

        {/* Carrito */}
        <ul className="divide-y divide-slate-100 px-4" aria-label="Productos del carrito de ejemplo">
          {lines.length === 0 && (
            <li className="py-8 text-center text-sm font-medium text-slate-600">
              Carrito vacío. Simula un escaneo.
            </li>
          )}
          {lines.map((l) => (
            <li
              key={l.code}
              className={`flex items-center justify-between gap-3 py-3 ${
                l.code === lastCode ? "bg-blue-50/70 -mx-4 px-4" : ""
              }`}
            >
              <div className="min-w-0">
                <p className="truncate text-base font-bold">{l.name}</p>
                <p className="text-sm text-slate-600 tabular-nums">
                  {l.quantity} × {formatCLP(l.price)}
                </p>
              </div>
              <p className="shrink-0 text-lg font-black tabular-nums">
                {formatCLP(l.price * l.quantity)}
              </p>
            </li>
          ))}
        </ul>

        {/* Total y cobro */}
        <div className="border-t border-slate-200 bg-slate-50 p-4">
          <div className="flex items-center justify-between text-sm text-slate-600">
            <span>
              Neto <strong className="tabular-nums text-ink">{formatCLP(netAmount)}</strong>
            </span>
            <span>
              IVA 19% <strong className="tabular-nums text-ink">{formatCLP(taxAmount)}</strong>
            </span>
          </div>
          <div className="mt-1 flex items-end justify-between gap-3">
            <span className="pb-1 text-base font-bold text-slate-700">Total</span>
            <span
              aria-live="polite"
              className="text-4xl leading-none font-black tracking-tight tabular-nums sm:text-5xl"
            >
              {formatCLP(total)}
            </span>
          </div>

          {paid ? (
            <div className="mt-4 flex items-center justify-between gap-3 rounded-xl bg-emerald-50 px-4 py-3 text-emerald-950 ring-2 ring-emerald-700">
              <span className="flex items-center gap-2 text-base font-extrabold">
                <CheckCircle2 className="h-6 w-6 text-emerald-700" aria-hidden="true" />
                ¡Venta registrada!
              </span>
              <button
                type="button"
                onClick={reset}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-white px-3 py-2 text-sm font-bold text-ink ring-1 ring-slate-300 hover:bg-slate-100"
              >
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                Nueva venta
              </button>
            </div>
          ) : (
            <div className="mt-4 grid grid-cols-[auto_minmax(0,1fr)] gap-2.5">
              <button
                type="button"
                onClick={simulateScan}
                className="inline-flex h-14 cursor-pointer items-center gap-2 rounded-xl border-2 border-slate-300 bg-white px-4 text-base font-bold text-ink hover:border-royal hover:bg-blue-50"
              >
                <Plus className="h-5 w-5" aria-hidden="true" />
                Escanear
              </button>
              <button
                type="button"
                disabled={total === 0}
                onClick={() => setPaid(true)}
                className="h-14 min-w-0 cursor-pointer rounded-xl bg-cta text-lg font-black text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-700 sm:text-xl"
              >
                Cobrar {formatCLP(total)}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
