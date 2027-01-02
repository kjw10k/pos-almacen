"use client";

import {
  AlertTriangle,
  Award,
  BarChart3,
  Calendar,
  Clock,
  DollarSign,
  Loader2,
  PieChart as PieChartIcon,
  ReceiptText,
  RefreshCw,
  TrendingUp,
  WifiOff,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { useStoreConfig } from "@/components/store-config-provider";
import { formatCLP } from "@/lib/currency";
import {
  cacheCloudCashMovementsInDexie,
  cacheCloudSalesInDexie,
  type CloudCashMovementCacheInput,
  type CloudSaleCacheInput,
} from "@/lib/offline/db";
import {
  computeLocalAnalytics,
  type AnalyticsData,
} from "@/lib/offline/local-analytics";
import {
  INITIAL_SYNC_ENGINE_STATE,
  runSyncCycle,
  subscribeSyncEngine,
  type SyncEngineState,
} from "@/lib/offline/sync-engine";

type PeriodPreset = "today" | "last7" | "month" | "custom";

const CHART_PALETTE = [
  "#059669", // Emerald 600
  "#2563eb", // Blue 600
  "#d97706", // Amber 600
  "#7c3aed", // Violet 600
  "#0891b2", // Cyan 600
  "#e11d48", // Rose 600
  "#4f46e5", // Indigo 600
  "#65a30d", // Lime 600
  "#0f766e", // Teal 700
  "#475569", // Slate 600
];

function getTodayChileDateString(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Santiago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());

  const year = parts.find((p) => p.type === "year")?.value ?? "2026";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  const day = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}

function shiftDateString(dateStr: string, deltaDays: number): string {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

function getMonthStartChile(todayStr: string): string {
  return `${todayStr.slice(0, 7)}-01`;
}

function formatCompactCLP(value: number): string {
  if (Math.abs(value) >= 1_000_000) {
    return `$${(value / 1_000_000).toFixed(1)}M`;
  }
  if (Math.abs(value) >= 1_000) {
    return `$${Math.round(value / 1_000)}k`;
  }
  return `$${value}`;
}

export default function EstadisticasPage() {
  const router = useRouter();
  const { features, isLoaded } = useStoreConfig();
  const todayChile = getTodayChileDateString();
  const [syncState, setSyncState] = useState<SyncEngineState>(
    INITIAL_SYNC_ENGINE_STATE
  );
  const [preset, setPreset] = useState<PeriodPreset>("last7");
  const [dateFrom, setDateFrom] = useState<string>(() =>
    shiftDateString(todayChile, -6)
  );
  const [dateTo, setDateTo] = useState<string>(() => todayChile);
  const [topSortBy, setTopSortBy] = useState<"revenue" | "units">("revenue");

  const [data, setData] = useState<AnalyticsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isOfflineFallback, setIsOfflineFallback] = useState(false);
  const cachedRangesRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    return subscribeSyncEngine(setSyncState);
  }, []);

  function applyPreset(next: PeriodPreset) {
    const today = getTodayChileDateString();
    setPreset(next);
    if (next === "today") {
      setDateFrom(today);
      setDateTo(today);
    } else if (next === "last7") {
      setDateFrom(shiftDateString(today, -6));
      setDateTo(today);
    } else if (next === "month") {
      setDateFrom(getMonthStartChile(today));
      setDateTo(today);
    }
  }

  const fetchAnalytics = useCallback(
    async (fromVal: string, toVal: string) => {
      setLoading(true);
      setError(null);

      const browserOffline =
        typeof navigator !== "undefined" &&
        typeof navigator.onLine === "boolean" &&
        !navigator.onLine;

      if (!syncState.isOnline || browserOffline) {
        try {
          const localData = await computeLocalAnalytics(fromVal, toVal);
          setData(localData);
          setIsOfflineFallback(true);
        } catch {
          setError("No fue posible calcular las estadísticas locales.");
        } finally {
          setLoading(false);
        }
        return;
      }

      try {
        const res = await fetch(
          `/api/analytics?from=${encodeURIComponent(fromVal)}&to=${encodeURIComponent(toVal)}`,
          { cache: "no-store" }
        );
        const body = (await res.json().catch(() => null)) as
          | AnalyticsData
          | { error?: string }
          | null;
        if (!res.ok || !body || !("kpis" in body)) {
          setError(
            res.status === 401
              ? "Tu sesión expiró. Vuelve a iniciar sesión para ver las estadísticas."
              : (body && "error" in body && body.error) ||
                  "No fue posible cargar las estadísticas."
          );
          setIsOfflineFallback(false);
          return;
        }
        setData(body);
        setIsOfflineFallback(false);

        // Caché pasivo en segundo plano del rango consultado para disponibilidad offline
        const rangeKey = `${fromVal}|${toVal}|${syncState.lastCatalogSyncAt ?? "init"}`;
        if (
          body.kpis.salesCount > 0 &&
          !cachedRangesRef.current.has(rangeKey)
        ) {
          cachedRangesRef.current.add(rangeKey);
          void fetch(
            `/api/sales?from=${encodeURIComponent(fromVal)}&to=${encodeURIComponent(toVal)}`,
            { cache: "no-store" }
          )
            .then((r) => (r.ok ? r.json() : null))
            .then(
              (
                salesPayload: {
                  sales?: CloudSaleCacheInput[];
                  cashMovements?: CloudCashMovementCacheInput[];
                } | null
              ) => {
                const tasks: Array<Promise<void>> = [];
                if (salesPayload?.sales && salesPayload.sales.length > 0) {
                  tasks.push(cacheCloudSalesInDexie(salesPayload.sales));
                }
                if (
                  salesPayload?.cashMovements &&
                  salesPayload.cashMovements.length > 0
                ) {
                  tasks.push(
                    cacheCloudCashMovementsInDexie(salesPayload.cashMovements)
                  );
                }
                return Promise.all(tasks);
              }
            )
            .catch(() => {
              cachedRangesRef.current.delete(rangeKey);
            });
        }
      } catch {
        // Error de red (ej. corte momentáneo / NetworkError): fallback transparente a IndexedDB
        try {
          const localData = await computeLocalAnalytics(fromVal, toVal);
          setData(localData);
          setIsOfflineFallback(true);
          setError(null);
        } catch {
          setError("Sin conexión para consultar estadísticas.");
        }
      } finally {
        setLoading(false);
      }
    },
    [syncState.isOnline, syncState.lastCatalogSyncAt]
  );

  useEffect(() => {
    if (isLoaded && !features.analyticsAdvanced) {
      router.replace("/caja");
    }
  }, [isLoaded, features.analyticsAdvanced, router]);

  useEffect(() => {
    if (!isLoaded || !features.analyticsAdvanced) return;
    void fetchAnalytics(dateFrom, dateTo);
  }, [
    isLoaded,
    features.analyticsAdvanced,
    dateFrom,
    dateTo,
    syncState.isOnline,
    syncState.lastCatalogSyncAt,
    fetchAnalytics,
  ]);

  const top10Products = useMemo(() => {
    if (!data) return [];
    const list = [...data.topProducts];
    if (topSortBy === "units") {
      list.sort((a, b) => b.unitsSold - a.unitsSold);
    } else {
      list.sort((a, b) => b.totalSalesGross - a.totalSalesGross);
    }
    return list.slice(0, 10);
  }, [data, topSortBy]);

  const peakWeekday = useMemo(() => {
    if (!data) return null;
    let best = data.byWeekday[0] ?? null;
    for (const d of data.byWeekday) {
      if (best && d.totalSalesGross > best.totalSalesGross) best = d;
    }
    return best && best.totalSalesGross > 0 ? best : null;
  }, [data]);

  const peakHour = useMemo(() => {
    if (!data) return null;
    let best = data.byHour[0] ?? null;
    for (const h of data.byHour) {
      if (best && h.totalSalesGross > best.totalSalesGross) best = h;
    }
    return best && best.totalSalesGross > 0 ? best : null;
  }, [data]);

  const maxTopValue = useMemo(() => {
    if (top10Products.length === 0) return 1;
    return Math.max(
      1,
      ...top10Products.map((p) =>
        topSortBy === "units" ? p.unitsSold : p.totalSalesGross
      )
    );
  }, [top10Products, topSortBy]);

  const hasNoData =
    data !== null &&
    data.kpis.salesCount === 0 &&
    data.kpis.depositReturnsCount === 0 &&
    data.kpis.cashInCount === 0 &&
    data.kpis.cashOutCount === 0 &&
    data.kpis.creditPaymentsTotal === 0;

  if (isLoaded && !features.analyticsAdvanced) {
    return null;
  }

  return (
    <div className="mx-auto max-w-[1600px] space-y-6 p-4 sm:p-6">
      {/* Cabecera */}
      <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
        <div>
          <h1 className="flex items-center gap-2.5 text-3xl font-black tracking-tight text-slate-900">
            <BarChart3 className="h-8 w-8 text-emerald-600" />
            Estadísticas y Ganancias
          </h1>
          <p className="mt-1 text-base text-slate-600">
            Rendimiento comercial de tu almacén en Pesos Chilenos (CLP), margen
            histórico por venta, departamentos y horas peak (horario Chile).
          </p>
        </div>

        {/* Selector de período */}
        <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-slate-200 bg-white p-2 shadow-2xs">
          {(
            [
              { id: "today", label: "Hoy" },
              { id: "last7", label: "Últimos 7 días" },
              { id: "month", label: "Este Mes" },
              { id: "custom", label: "Personalizado" },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => applyPreset(item.id)}
              className={`cursor-pointer rounded-xl px-3.5 py-2 text-sm font-extrabold transition-colors ${
                preset === item.id
                  ? "bg-slate-900 text-white shadow-xs"
                  : "bg-slate-100 text-slate-700 hover:bg-slate-200"
              }`}
            >
              {item.label}
            </button>
          ))}

          <div className="flex items-center gap-1.5 border-l border-slate-200 pl-2">
            <Calendar className="h-4 w-4 text-slate-400" />
            <input
              type="date"
              max={todayChile}
              value={dateFrom}
              onChange={(e) => {
                const v = e.target.value || todayChile;
                const clamped = v > todayChile ? todayChile : v;
                setPreset("custom");
                setDateFrom(clamped);
                if (clamped > dateTo) setDateTo(clamped);
              }}
              className="rounded-lg border border-slate-300 bg-slate-50 px-2 py-1.5 text-xs font-bold text-slate-800 focus:border-emerald-600 focus:outline-none"
            />
            <span className="text-xs font-bold text-slate-400">a</span>
            <input
              type="date"
              max={todayChile}
              value={dateTo}
              onChange={(e) => {
                const v = e.target.value || todayChile;
                const clamped = v > todayChile ? todayChile : v;
                setPreset("custom");
                setDateTo(clamped);
                if (clamped < dateFrom) setDateFrom(clamped);
              }}
              className="rounded-lg border border-slate-300 bg-slate-50 px-2 py-1.5 text-xs font-bold text-slate-800 focus:border-emerald-600 focus:outline-none"
            />
            <button
              type="button"
              disabled={loading}
              onClick={async () => {
                const rangeKey = `${dateFrom}|${dateTo}|${syncState.lastCatalogSyncAt ?? "init"}`;
                cachedRangesRef.current.delete(rangeKey);
                if (syncState.isOnline) {
                  await runSyncCycle();
                }
                await fetchAnalytics(dateFrom, dateTo);
              }}
              title="Actualizar estadísticas"
              className="cursor-pointer rounded-lg border border-slate-300 bg-white p-1.5 text-slate-700 hover:bg-slate-100 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-4 w-4 ${loading ? "animate-spin" : ""}`}
              />
            </button>
          </div>
        </div>
      </div>

      {(!syncState.isOnline || isOfflineFallback) && (
        <div className="flex items-center gap-3 rounded-xl border-2 border-amber-300 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-950">
          <WifiOff className="h-5 w-5 shrink-0 text-amber-600" />
          <span>
            Modo Offline: mostrando estadísticas calculadas con las ventas
            guardadas en este equipo (ventas locales + períodos consultados en
            Ventas o Estadísticas).
          </span>
        </div>
      )}

      {error && (
        <div className="flex items-center gap-2.5 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm font-bold text-red-800">
          <AlertTriangle className="h-5 w-5 shrink-0 text-red-600" />
          <span>{error}</span>
        </div>
      )}

      {loading && !data ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-slate-200 bg-white py-20 text-slate-500">
          <Loader2 className="h-10 w-10 animate-spin text-emerald-600" />
          <p className="mt-3 text-sm font-bold">
            Calculando métricas comerciales...
          </p>
        </div>
      ) : data && hasNoData ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-slate-200 bg-white px-6 py-16 text-center shadow-2xs">
          <BarChart3 className="h-10 w-10 text-slate-300" />
          <h2 className="mt-3 text-lg font-black text-slate-800">
            No hay datos disponibles para este período
          </h2>
          <p className="mt-1 max-w-md text-sm text-slate-500">
            Aún no se registran ventas ni movimientos de caja en las fechas
            seleccionadas. Registra una venta en Caja o prueba con otro rango de
            fechas.
          </p>
        </div>
      ) : data ? (
        <>
          {/* 4 TARJETAS KPI RESUMEN */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <div className="rounded-2xl border-2 border-slate-200 bg-white p-5 shadow-2xs">
              <div className="flex items-center justify-between">
                <span className="text-xs font-extrabold uppercase tracking-wider text-slate-500">
                  {data.kpis.depositSalesGross > 0
                    ? "Ventas de Mercadería (c/IVA)"
                    : "Ventas Totales (c/IVA)"}
                </span>
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
                  <DollarSign className="h-5 w-5" />
                </span>
              </div>
              <div className="mt-2 text-4xl font-black tracking-tight text-slate-950 tabular-nums">
                {formatCLP(
                  data.kpis.depositSalesGross > 0
                    ? data.kpis.merchandiseSalesGross
                    : data.kpis.totalSalesGross
                )}
              </div>
              <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs font-semibold text-slate-500 tabular-nums">
                {data.kpis.depositSalesGross > 0 && (
                  <span className="font-bold text-slate-700">
                    Total caja: {formatCLP(data.kpis.totalSalesGross)}
                  </span>
                )}
                {data.kpis.depositReturnsGross > 0 && (
                  <span className="font-bold text-sky-800">
                    Dev. garantías: -{formatCLP(data.kpis.depositReturnsGross)}
                  </span>
                )}
                <span>Efectivo: {formatCLP(data.kpis.cashSalesTotal)}</span>
                <span>Tarjeta: {formatCLP(data.kpis.cardSalesTotal)}</span>
                {data.kpis.creditSalesTotal > 0 && (
                  <span className="text-amber-700">
                    Fiado: {formatCLP(data.kpis.creditSalesTotal)}
                  </span>
                )}
              </div>
            </div>

            <div className="rounded-2xl border-2 border-emerald-300 bg-emerald-50/70 p-5 shadow-2xs">
              <div className="flex items-center justify-between">
                <span className="text-xs font-extrabold uppercase tracking-wider text-emerald-900">
                  Ganancia Estimada
                </span>
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-600 text-white">
                  <TrendingUp className="h-5 w-5" />
                </span>
              </div>
              <div className="mt-2 text-4xl font-black tracking-tight text-emerald-900 tabular-nums">
                {formatCLP(data.kpis.estimatedProfit)}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs font-bold text-emerald-800">
                <span className="rounded-full bg-emerald-200 px-2.5 py-0.5 tabular-nums">
                  Margen {data.kpis.profitMarginPercent}%
                </span>
                <span className="font-medium text-emerald-900/75 tabular-nums">
                  Costo c/IVA: {formatCLP(data.kpis.totalCostGross)}
                </span>
              </div>
              {data.kpis.itemsWithoutCost > 0 && (
                <p className="mt-1 text-[11px] font-semibold text-amber-800">
                  Nota: {data.kpis.itemsWithoutCost} de{" "}
                  {data.kpis.totalItemsCount} líneas de catálogo tenían costo
                  $0.
                </p>
              )}
            </div>

            <div className="rounded-2xl border-2 border-slate-200 bg-white p-5 shadow-2xs">
              <div className="flex items-center justify-between">
                <span className="text-xs font-extrabold uppercase tracking-wider text-slate-500">
                  Cantidad de Boletas
                </span>
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-100 text-blue-700">
                  <ReceiptText className="h-5 w-5" />
                </span>
              </div>
              <div className="mt-2 text-4xl font-black tracking-tight text-slate-950 tabular-nums">
                {data.kpis.salesCount.toLocaleString("es-CL")}
              </div>
              <div className="mt-2 text-xs font-semibold text-slate-500">
                {data.kpis.creditPaymentsTotal > 0
                  ? `+ ${formatCLP(data.kpis.creditPaymentsTotal)} en abonos de fiados cobrados`
                  : "Ventas confirmadas en el período seleccionado"}
              </div>
            </div>

            <div className="rounded-2xl border-2 border-slate-200 bg-white p-5 shadow-2xs">
              <div className="flex items-center justify-between">
                <span className="text-xs font-extrabold uppercase tracking-wider text-slate-500">
                  Ticket Promedio
                </span>
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-violet-100 text-violet-700">
                  <Award className="h-5 w-5" />
                </span>
              </div>
              <div className="mt-2 text-4xl font-black tracking-tight text-slate-950 tabular-nums">
                {formatCLP(data.kpis.averageTicket)}
              </div>
              <div className="mt-2 text-xs font-semibold text-slate-500">
                Promedio por cliente atendido en Caja
              </div>
            </div>
          </div>

          {/* OTROS MOVIMIENTOS DE CAJA (Envases retornables y Entradas/Salidas de Efectivo) */}
          {(data.kpis.depositSalesGross > 0 ||
            data.kpis.depositReturnsGross > 0 ||
            data.kpis.cashInTotal > 0 ||
            data.kpis.cashOutTotal > 0) && (() => {
            const otherMovementsNet =
              data.kpis.depositNetBalanceGross + data.kpis.cashMovementsNet;
            return (
              <section className="rounded-2xl border-2 border-slate-200 bg-white p-5 shadow-2xs">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-black text-slate-900">
                      Otros Movimientos de Caja (Fuera de Mercadería)
                    </h2>
                    <p className="text-xs text-slate-500">
                      Se contabilizan en el arqueo de caja sin distorsionar el
                      margen de tus productos.
                    </p>
                  </div>
                  <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-extrabold text-slate-700 tabular-nums">
                    Saldo neto otros mov.:{" "}
                    {otherMovementsNet < 0
                      ? `-${formatCLP(Math.abs(otherMovementsNet))}`
                      : formatCLP(otherMovementsNet)}
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  <div className="rounded-xl border border-sky-200 bg-sky-50/70 p-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-extrabold uppercase tracking-wide text-sky-900">
                        Envases Retornables (Garantía)
                      </span>
                      <span className="rounded-full bg-sky-200/80 px-2 py-0.5 text-[11px] font-black text-sky-950 tabular-nums">
                        Saldo retenido
                      </span>
                    </div>
                    <div className="mt-1.5 text-2xl font-black text-sky-950 tabular-nums">
                      {data.kpis.depositNetBalanceGross < 0
                        ? `-${formatCLP(Math.abs(data.kpis.depositNetBalanceGross))}`
                        : formatCLP(data.kpis.depositNetBalanceGross)}
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs font-bold tabular-nums">
                      <span className="text-emerald-800">
                        Cobrados: +{formatCLP(data.kpis.depositSalesGross)} (
                        {data.kpis.depositUnitsCount} un.)
                      </span>
                      <span className="text-rose-700">
                        Devueltos: -{formatCLP(data.kpis.depositReturnsGross)} (
                        {data.kpis.depositReturnsUnitsCount} un.)
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] font-semibold text-sky-900/80">
                      No suma a ventas de mercadería ni a ganancia ($0 utilidad;
                      pasivo en garantía).
                    </p>
                  </div>

                  <div className="rounded-xl border border-violet-200 bg-violet-50/70 p-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-extrabold uppercase tracking-wide text-violet-900">
                        Entradas y Salidas de Efectivo
                      </span>
                      <span className="rounded-full bg-violet-200/80 px-2 py-0.5 text-[11px] font-black text-violet-950 tabular-nums">
                        {data.kpis.cashInCount + data.kpis.cashOutCount}{" "}
                        {data.kpis.cashInCount + data.kpis.cashOutCount === 1
                          ? "movimiento"
                          : "movimientos"}
                      </span>
                    </div>
                    <div
                      className={`mt-1.5 text-2xl font-black tabular-nums ${
                        data.kpis.cashMovementsNet < 0
                          ? "text-rose-700"
                          : "text-violet-950"
                      }`}
                    >
                      {data.kpis.cashMovementsNet < 0
                        ? `-${formatCLP(Math.abs(data.kpis.cashMovementsNet))}`
                        : formatCLP(data.kpis.cashMovementsNet)}
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs font-bold tabular-nums">
                      <span className="text-emerald-800">
                        Entradas: +{formatCLP(data.kpis.cashInTotal)} (
                        {data.kpis.cashInCount})
                      </span>
                      <span className="text-rose-700">
                        Salidas: -{formatCLP(data.kpis.cashOutTotal)} (
                        {data.kpis.cashOutCount})
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] font-semibold text-violet-900/80">
                      Movimientos directos de caja (no afectan ventas ni
                      ganancia).
                    </p>
                  </div>
                </div>
              </section>
            );
          })()}

          {/* FILA 1: Departamentos + Top 10 Productos */}
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
            {/* Distribución por Departamento */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs xl:col-span-5">
              <div className="mb-4 flex items-center justify-between gap-2">
                <div>
                  <h2 className="flex items-center gap-2 text-lg font-black text-slate-900">
                    <PieChartIcon className="h-5 w-5 text-emerald-600" />
                    Ventas por Departamento
                  </h2>
                  <p className="text-xs text-slate-500">
                    Participación por categoría del almacén
                  </p>
                </div>
              </div>

              {data.byDepartment.length === 0 ? (
                <div className="py-16 text-center text-sm font-medium text-slate-400">
                  Sin ventas registradas en este período.
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="h-64 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={data.byDepartment}
                          dataKey="totalSalesGross"
                          nameKey="department"
                          cx="50%"
                          cy="50%"
                          innerRadius={58}
                          outerRadius={96}
                          paddingAngle={2}
                        >
                          {data.byDepartment.map((entry, idx) => (
                            <Cell
                              key={entry.department}
                              fill={CHART_PALETTE[idx % CHART_PALETTE.length]}
                            />
                          ))}
                        </Pie>
                        <Tooltip
                          formatter={(value) => formatCLP(Number(value ?? 0))}
                          contentStyle={{
                            borderRadius: "12px",
                            border: "1px solid #cbd5e1",
                            fontWeight: 700,
                            fontSize: "12px",
                          }}
                        />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>

                  <div className="max-h-60 space-y-2 overflow-y-auto pr-1">
                    {data.byDepartment.map((dep, idx) => (
                      <div
                        key={dep.department}
                        className="flex items-center justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50 px-3 py-2 text-xs"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className="h-3 w-3 shrink-0 rounded-full"
                            style={{
                              backgroundColor:
                                CHART_PALETTE[idx % CHART_PALETTE.length],
                            }}
                          />
                          <span className="truncate font-extrabold text-slate-900">
                            {dep.department}
                          </span>
                          <span className="rounded bg-white px-1.5 py-0.5 text-[10px] font-bold text-slate-600 tabular-nums">
                            {dep.percentage}%
                          </span>
                        </div>
                        <div className="shrink-0 text-right tabular-nums">
                          <div className="font-black text-slate-950">
                            {formatCLP(dep.totalSalesGross)}
                          </div>
                          <div className="text-[10px] font-semibold text-emerald-700">
                            Gan. {formatCLP(dep.estimatedProfit)}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>

            {/* Top 10 Productos Más Vendidos */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs xl:col-span-7">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="flex items-center gap-2 text-lg font-black text-slate-900">
                    <Award className="h-5 w-5 text-amber-500" />
                    Top 10 Productos Más Vendidos
                  </h2>
                  <p className="text-xs text-slate-500">
                    Ranking por monto generado o unidades/kg vendidos
                  </p>
                </div>

                <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-1 text-xs font-extrabold">
                  <button
                    type="button"
                    onClick={() => setTopSortBy("revenue")}
                    className={`cursor-pointer rounded-lg px-3 py-1.5 transition-colors ${
                      topSortBy === "revenue"
                        ? "bg-slate-900 text-white"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Por Monto ($)
                  </button>
                  <button
                    type="button"
                    onClick={() => setTopSortBy("units")}
                    className={`cursor-pointer rounded-lg px-3 py-1.5 transition-colors ${
                      topSortBy === "units"
                        ? "bg-slate-900 text-white"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Por Cantidad
                  </button>
                </div>
              </div>

              {top10Products.length === 0 ? (
                <div className="py-16 text-center text-sm font-medium text-slate-400">
                  Aún no hay productos vendidos en este período.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {top10Products.map((prod, idx) => {
                    const metric =
                      topSortBy === "units"
                        ? prod.unitsSold
                        : prod.totalSalesGross;
                    const widthPct = Math.max(
                      6,
                      Math.round((metric / maxTopValue) * 100)
                    );
                    const qtyText =
                      prod.isBulk || !Number.isInteger(prod.unitsSold)
                        ? `${prod.unitsSold.toLocaleString("es-CL", { maximumFractionDigits: 3 })} kg`
                        : `${prod.unitsSold} un.`;

                    return (
                      <div
                        key={
                          prod.productKey ??
                          (prod.productId !== null
                            ? `prod-${prod.productId}`
                            : `common-${prod.name}-${idx}`)
                        }
                        className="rounded-xl border border-slate-100 bg-slate-50/80 p-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2.5">
                            <span
                              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-xs font-black tabular-nums ${
                                idx === 0
                                  ? "bg-amber-400 text-slate-950"
                                  : idx === 1
                                    ? "bg-slate-300 text-slate-900"
                                    : idx === 2
                                      ? "bg-orange-200 text-orange-950"
                                      : "bg-white text-slate-600 border border-slate-200"
                              }`}
                            >
                              {idx + 1}
                            </span>
                            <div className="min-w-0">
                              <div className="truncate text-sm font-extrabold text-slate-900">
                                {prod.name}
                              </div>
                              <div className="text-[11px] font-semibold text-slate-500">
                                {prod.department}
                              </div>
                            </div>
                          </div>

                          <div className="text-right tabular-nums">
                            <div className="text-sm font-black text-slate-950">
                              {formatCLP(prod.totalSalesGross)}
                            </div>
                            <div className="text-[11px] font-bold text-emerald-700">
                              {qtyText} · Gan. {formatCLP(prod.estimatedProfit)}
                            </div>
                          </div>
                        </div>

                        <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-200">
                          <div
                            className="h-full rounded-full bg-emerald-600 transition-all"
                            style={{ width: `${widthPct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>

          {/* FILA 2: Días Peak y Horas Peak (America/Santiago) */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Días de la Semana */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="flex items-center gap-2 text-lg font-black text-slate-900">
                    <Calendar className="h-5 w-5 text-blue-600" />
                    Días Peak de la Semana
                  </h2>
                  <p className="text-xs text-slate-500">
                    Concentración de ventas por día (horario Chile)
                  </p>
                </div>
                {peakWeekday && (
                  <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-black text-emerald-900">
                    Día Peak: {peakWeekday.dayLabel} (
                    {formatCLP(peakWeekday.totalSalesGross)})
                  </span>
                )}
              </div>

              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={data.byWeekday}
                    margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis
                      dataKey="dayLabel"
                      tick={{ fill: "#334155", fontSize: 12, fontWeight: 700 }}
                    />
                    <YAxis
                      tickFormatter={(v) => formatCompactCLP(Number(v))}
                      tick={{ fill: "#64748b", fontSize: 11 }}
                      width={58}
                    />
                    <Tooltip
                      formatter={(value, name) => [
                        name === "totalSalesGross"
                          ? formatCLP(Number(value ?? 0))
                          : `${value} boletas`,
                        name === "totalSalesGross" ? "Ventas" : "Boletas",
                      ]}
                      contentStyle={{
                        borderRadius: "12px",
                        border: "1px solid #cbd5e1",
                        fontWeight: 700,
                        fontSize: "12px",
                      }}
                    />
                    <Bar dataKey="totalSalesGross" radius={[8, 8, 0, 0]}>
                      {data.byWeekday.map((entry) => (
                        <Cell
                          key={entry.isoDow}
                          fill={
                            peakWeekday && entry.isoDow === peakWeekday.isoDow
                              ? "#059669"
                              : "#2563eb"
                          }
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </section>

            {/* Horas Peak del Día */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="flex items-center gap-2 text-lg font-black text-slate-900">
                    <Clock className="h-5 w-5 text-violet-600" />
                    Horas Peak del Día
                  </h2>
                  <p className="text-xs text-slate-500">
                    Franjas horarias con mayor flujo en Caja (America/Santiago)
                  </p>
                </div>
                {peakHour && (
                  <span className="rounded-full bg-violet-100 px-3 py-1 text-xs font-black text-violet-900">
                    Hora Peak: {peakHour.hourLabel} ({peakHour.salesCount}{" "}
                    {peakHour.salesCount === 1 ? "boleta" : "boletas"})
                  </span>
                )}
              </div>

              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={data.byHour}
                    margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis
                      dataKey="hourLabel"
                      tick={{ fill: "#334155", fontSize: 11, fontWeight: 700 }}
                      interval={0}
                      angle={-30}
                      textAnchor="end"
                      height={46}
                    />
                    <YAxis
                      tickFormatter={(v) => formatCompactCLP(Number(v))}
                      tick={{ fill: "#64748b", fontSize: 11 }}
                      width={58}
                    />
                    <Tooltip
                      formatter={(value, name) => [
                        name === "totalSalesGross"
                          ? formatCLP(Number(value ?? 0))
                          : `${value} boletas`,
                        name === "totalSalesGross" ? "Ventas" : "Boletas",
                      ]}
                      contentStyle={{
                        borderRadius: "12px",
                        border: "1px solid #cbd5e1",
                        fontWeight: 700,
                        fontSize: "12px",
                      }}
                    />
                    <Bar dataKey="totalSalesGross" radius={[6, 6, 0, 0]}>
                      {data.byHour.map((entry) => (
                        <Cell
                          key={entry.hour}
                          fill={
                            peakHour && entry.hour === peakHour.hour
                              ? "#059669"
                              : "#7c3aed"
                          }
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </section>
          </div>
        </>
      ) : null}
    </div>
  );
}
