"use client";

import { useLiveQuery } from "dexie-react-hooks";
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Printer,
  ReceiptText,
  RefreshCw,
  WifiOff,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CARD_TYPE_LABELS,
  formatCLP,
  formatDateTimeCL,
  formatPaymentMethodDetail,
  normalizePaymentFields,
  type CardType,
  type PaymentMethod,
} from "@/lib/currency";
import {
  cacheCloudCashMovementsInDexie,
  cacheCloudSalesInDexie,
  posDb,
  SYNC_META_KEYS,
  type CloudCashMovementCacheInput,
  type LocalCashMovementOutbox,
  type LocalSaleOutbox,
  type LocalStoreInfo,
  type SaleConflictItem,
} from "@/lib/offline/db";
import {
  normalizeSaleItemType,
  SALE_ITEM_TYPE_LABELS,
  type CashMovementType,
  type SaleItemType,
} from "@/lib/sale-item-types";
import {
  DEFAULT_STORE_INFO,
  printThermalTicket,
} from "@/lib/thermal-ticket";
import {
  INITIAL_SYNC_ENGINE_STATE,
  retryConflictSale,
  runSyncCycle,
  subscribeSyncEngine,
  type SyncEngineState,
} from "@/lib/offline/sync-engine";

interface CloudSaleItem {
  id: number;
  productId: number | null;
  itemType?: SaleItemType;
  productNameSnapshot: string;
  barcodeSnapshot: string | null;
  departmentSnapshot?: string | null;
  unitCostNetSnapshot: number | null;
  unitPriceGross: number;
  quantity: number;
  lineTotalGross: number;
  isBulk?: boolean;
}

interface CloudSale {
  id: number;
  storeId?: string;
  clientSaleId: string;
  netAmount: number;
  taxAmount: number;
  totalAmount: number;
  taxRate: number;
  paymentMethod: PaymentMethod;
  cardType?: CardType | null;
  cashAmount?: number;
  cardAmount?: number;
  creditAmount?: number;
  creditCustomerId?: string | null;
  cashReceived: number | null;
  changeGiven: number | null;
  status: string;
  soldAt: string;
  syncedAt: string;
  items: CloudSaleItem[];
}

interface UnifiedSale {
  clientSaleId: string;
  serverSaleId: number | null;
  syncStatus: "synced" | "pending" | "syncing" | "conflict";
  soldAt: string;
  syncedAt: string | null;
  paymentMethod: PaymentMethod;
  cardType: CardType | null;
  cashAmount: number;
  cardAmount: number;
  creditAmount: number;
  cashReceived: number | null;
  changeGiven: number | null;
  netAmount: number;
  taxAmount: number;
  totalAmount: number;
  lastError: string | null;
  conflictItems: SaleConflictItem[] | null;
  items: Array<{
    productId: number | null;
    itemType?: SaleItemType;
    productNameSnapshot: string;
    barcodeSnapshot: string | null;
    unitPriceGross: number;
    quantity: number;
    lineTotalGross: number;
    isBulk?: boolean;
  }>;
}

function formatWeightKg(kg: number): string {
  return kg.toLocaleString("es-CL", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 3,
  });
}

function resolveItemIsBulk(
  item: { productId: number | null; quantity: number; isBulk?: boolean },
  productIsBulkById: Map<number, boolean>
): boolean {
  if (item.productId === null) return false;
  if (typeof item.isBulk === "boolean") return item.isBulk;
  const fromCatalog = productIsBulkById.get(item.productId);
  if (typeof fromCatalog === "boolean") return fromCatalog;
  return !Number.isInteger(item.quantity);
}

function formatSaleQuantitySummary(
  items: UnifiedSale["items"],
  productIsBulkById: Map<number, boolean>
): string {
  let unitQty = 0;
  let bulkKg = 0;
  let bulkLines = 0;

  for (const item of items) {
    if (resolveItemIsBulk(item, productIsBulkById)) {
      bulkKg += item.quantity;
      bulkLines += 1;
    } else {
      unitQty += item.quantity;
    }
  }

  const roundedKg = Math.round(bulkKg * 1000) / 1000;

  if (bulkLines === 0) {
    return `${unitQty} ${unitQty === 1 ? "unidad" : "unidades"}`;
  }
  if (unitQty === 0) {
    return bulkLines === 1
      ? `${formatWeightKg(roundedKg)} kg a granel`
      : `${formatWeightKg(roundedKg)} kg (${bulkLines} ítems granel)`;
  }
  return `${unitQty} un. + ${formatWeightKg(roundedKg)} kg`;
}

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

function toChileDateString(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Santiago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

export default function VentasPage() {
  const todayChile = getTodayChileDateString();
  const [dateFrom, setDateFrom] = useState<string>(() => todayChile);
  const [dateTo, setDateTo] = useState<string>(() => todayChile);
  const [dateRangeNotice, setDateRangeNotice] = useState<string | null>(null);
  const [cloudSales, setCloudSales] = useState<CloudSale[]>([]);
  const [cloudCashMovements, setCloudCashMovements] = useState<
    CloudCashMovementCacheInput[]
  >([]);
  const [creditPaymentsSummary, setCreditPaymentsSummary] = useState<{
    count: number;
    cashTotal: number;
    cardDebitTotal: number;
    cardCreditTotal: number;
    cardTotal: number;
    total: number;
  }>({
    count: 0,
    cashTotal: 0,
    cardDebitTotal: 0,
    cardCreditTotal: 0,
    cardTotal: 0,
    total: 0,
  });
  const [loadingCloud, setLoadingCloud] = useState(false);
  const [cloudFetchError, setCloudFetchError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [syncState, setSyncState] = useState<SyncEngineState>(
    INITIAL_SYNC_ENGINE_STATE
  );

  useEffect(() => {
    return subscribeSyncEngine(setSyncState);
  }, []);

  useEffect(() => {
    if (!dateRangeNotice) return;
    const t = setTimeout(() => setDateRangeNotice(null), 4000);
    return () => clearTimeout(t);
  }, [dateRangeNotice]);

  function handleDateFromChange(rawValue: string) {
    const maxDate = getTodayChileDateString();
    let nextFrom = rawValue || maxDate;
    if (nextFrom > maxDate) {
      nextFrom = maxDate;
      setDateRangeNotice(
        "No puedes consultar fechas futuras (límite: fecha actual de Chile)."
      );
    }
    setDateFrom(nextFrom);
    if (nextFrom > dateTo) {
      setDateTo(nextFrom);
      setDateRangeNotice(
        "Rango ajustado automáticamente: la fecha 'Hasta' se igualó a 'Desde'."
      );
    }
  }

  function handleDateToChange(rawValue: string) {
    const maxDate = getTodayChileDateString();
    let nextTo = rawValue || maxDate;
    if (nextTo > maxDate) {
      nextTo = maxDate;
      setDateRangeNotice(
        "No puedes consultar fechas futuras (límite: fecha actual de Chile)."
      );
    }
    setDateTo(nextTo);
    if (nextTo < dateFrom) {
      setDateFrom(nextTo);
      setDateRangeNotice(
        "Rango ajustado automáticamente: la fecha 'Desde' se igualó a 'Hasta'."
      );
    }
  }

  // Lectura reactiva de todas las ventas locales guardadas en Dexie.js
  const localOutbox = useLiveQuery(async () => {
    return posDb.salesOutbox.orderBy("soldAt").reverse().toArray();
  }, []);

  const localProducts = useLiveQuery(async () => {
    return posDb.products.toArray();
  }, []);

  const localCashMovements = useLiveQuery(async () => {
    return posDb.cashMovementsOutbox
      .orderBy("occurredAt")
      .reverse()
      .toArray();
  }, []);

  const productIsBulkById = useMemo(() => {
    const map = new Map<number, boolean>();
    for (const p of localProducts ?? []) {
      map.set(p.id, Boolean(p.isBulk));
    }
    return map;
  }, [localProducts]);

  const activeStore = useLiveQuery(async () => {
    const rec = await posDb.syncMeta.get(SYNC_META_KEYS.ACTIVE_STORE);
    if (!rec?.value) return DEFAULT_STORE_INFO;
    try {
      return JSON.parse(rec.value) as LocalStoreInfo;
    } catch {
      return DEFAULT_STORE_INFO;
    }
  }, []);

  const fetchCloudSales = useCallback(async (fromVal: string, toVal: string) => {
    if (!fromVal || !toVal || fromVal > toVal) return;
    setLoadingCloud(true);
    setCloudFetchError(null);
    try {
      const res = await fetch(
        `/api/sales?from=${encodeURIComponent(fromVal)}&to=${encodeURIComponent(toVal)}`,
        { cache: "no-store" }
      );
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        sales: CloudSale[];
        cashMovements?: CloudCashMovementCacheInput[];
        creditPaymentsSummary?: {
          count: number;
          cashTotal: number;
          cardDebitTotal: number;
          cardCreditTotal: number;
          cardTotal: number;
          total: number;
        };
      };
      setCloudSales(data.sales);
      void cacheCloudSalesInDexie(data.sales).catch(() => {});
      if (data.cashMovements) {
        setCloudCashMovements(data.cashMovements);
        void cacheCloudCashMovementsInDexie(data.cashMovements).catch(() => {});
      } else {
        setCloudCashMovements([]);
      }
      if (data.creditPaymentsSummary) {
        setCreditPaymentsSummary(data.creditPaymentsSummary);
      }
    } catch {
      setCloudFetchError(
        "Sin conexión con Neon: mostrando las ventas registradas localmente en este PC."
      );
    } finally {
      setLoadingCloud(false);
    }
  }, []);

  // Recargar historial desde Neon cuando cambia el rango de fechas o vuelve la red/sync termina
  useEffect(() => {
    if (syncState.isOnline) {
      void fetchCloudSales(dateFrom, dateTo);
    }
  }, [dateFrom, dateTo, syncState.isOnline, syncState.lastCatalogSyncAt, fetchCloudSales]);

  // Fusión deduplicada por clientSaleId: Neon (cloud) + Dexie.js (local pendiente/conflicto/offline)
  const unifiedSales = useMemo(() => {
    const byClientSaleId = new Map<string, UnifiedSale>();

    // 1° Agregar ventas confirmadas en Neon
    for (const sale of cloudSales) {
      const norm = normalizePaymentFields(sale);
      byClientSaleId.set(sale.clientSaleId, {
        clientSaleId: sale.clientSaleId,
        serverSaleId: sale.id,
        syncStatus: "synced",
        soldAt: sale.soldAt,
        syncedAt: sale.syncedAt,
        paymentMethod: norm.paymentMethod,
        cardType: norm.cardType,
        cashAmount: norm.cashAmount,
        cardAmount: norm.cardAmount,
        creditAmount: norm.creditAmount,
        cashReceived: sale.cashReceived,
        changeGiven: sale.changeGiven,
        netAmount: sale.netAmount,
        taxAmount: sale.taxAmount,
        totalAmount: sale.totalAmount,
        lastError: null,
        conflictItems: null,
        items: sale.items,
      });
    }

    // 2° Fusionar ventas locales (pendientes, en conflicto o ya sincronizadas si estamos offline)
    for (const local of (localOutbox ?? []) as LocalSaleOutbox[]) {
      const localDate = toChileDateString(local.soldAt);
      if (!localDate || localDate < dateFrom || localDate > dateTo) {
        continue;
      }
      if (!byClientSaleId.has(local.clientSaleId)) {
        const norm = normalizePaymentFields(local);
        byClientSaleId.set(local.clientSaleId, {
          clientSaleId: local.clientSaleId,
          serverSaleId: local.serverSaleId,
          syncStatus: local.syncStatus,
          soldAt: local.soldAt,
          syncedAt: local.syncedAt,
          paymentMethod: norm.paymentMethod,
          cardType: norm.cardType,
          cashAmount: norm.cashAmount,
          cardAmount: norm.cardAmount,
          creditAmount: norm.creditAmount,
          cashReceived: local.cashReceived,
          changeGiven: local.changeGiven,
          netAmount: local.netAmount,
          taxAmount: local.taxAmount,
          totalAmount: local.totalAmount,
          lastError: local.lastError,
          conflictItems: local.conflictItems,
          items: local.items,
        });
      }
    }

    return Array.from(byClientSaleId.values()).sort((a, b) =>
      b.soldAt.localeCompare(a.soldAt)
    );
  }, [cloudSales, localOutbox, dateFrom, dateTo]);

  // Fusión deduplicada de movimientos de efectivo y devoluciones de garantía (Neon + Dexie local)
  const unifiedCashMovements = useMemo(() => {
    const byId = new Map<
      string,
      {
        clientMovementId: string;
        movementType: CashMovementType;
        description: string;
        quantity: number;
        amount: number;
        occurredAt: string;
        syncStatus: LocalCashMovementOutbox["syncStatus"];
      }
    >();

    for (const mov of cloudCashMovements) {
      byId.set(mov.clientMovementId, {
        clientMovementId: mov.clientMovementId,
        movementType: mov.movementType ?? "deposit_return",
        description: mov.description,
        quantity: mov.quantity,
        amount: mov.amount,
        occurredAt: mov.occurredAt,
        syncStatus: "synced",
      });
    }

    for (const mov of localCashMovements ?? []) {
      const existing = byId.get(mov.clientMovementId);
      if (existing && mov.syncStatus === "synced") continue;
      byId.set(mov.clientMovementId, {
        clientMovementId: mov.clientMovementId,
        movementType: mov.movementType ?? "deposit_return",
        description: mov.description,
        quantity: mov.quantity,
        amount: mov.amount,
        occurredAt: mov.occurredAt,
        syncStatus: mov.syncStatus,
      });
    }

    return Array.from(byId.values())
      .filter((m) => {
        const d = toChileDateString(m.occurredAt);
        return d >= dateFrom && d <= dateTo;
      })
      .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
  }, [cloudCashMovements, localCashMovements, dateFrom, dateTo]);

  // Resumen financiero, tributario y cuadratura exacta de caja (Efectivo + Tarjetas Débito/Crédito + Entradas - Salidas - Devoluciones)
  const summary = useMemo(() => {
    let totalGross = 0;
    let totalNet = 0;
    let totalTax = 0;
    let pendingCount = 0;
    let conflictCount = 0;
    let totalCashInDrawer = 0;
    let totalCards = 0;
    let totalDebit = 0;
    let totalCredit = 0;
    let totalFiadoSales = 0;

    for (const sale of unifiedSales) {
      totalGross += sale.totalAmount;
      totalNet += sale.netAmount;
      totalTax += sale.taxAmount;
      totalCashInDrawer += sale.cashAmount;
      totalCards += sale.cardAmount;
      totalFiadoSales += sale.creditAmount;
      if (sale.cardAmount > 0) {
        if (sale.cardType === "credit") {
          totalCredit += sale.cardAmount;
        } else {
          totalDebit += sale.cardAmount;
        }
      }
      if (sale.syncStatus === "pending" || sale.syncStatus === "syncing") {
        pendingCount += 1;
      }
      if (sale.syncStatus === "conflict") {
        conflictCount += 1;
      }
    }

    // Sumar abonos de Fiados cobrados en Efectivo o Tarjeta a la cuadratura de caja del período
    totalCashInDrawer += creditPaymentsSummary.cashTotal;
    totalCards += creditPaymentsSummary.cardTotal;
    totalDebit += creditPaymentsSummary.cardDebitTotal;
    totalCredit += creditPaymentsSummary.cardCreditTotal;

    // Aplicar movimientos de efectivo (F3) y devoluciones de garantías (F2)
    let cashInTotal = 0;
    let cashInCount = 0;
    let cashOutTotal = 0;
    let cashOutCount = 0;
    let depositReturnsTotal = 0;
    let depositReturnsCount = 0;
    let depositReturnsUnits = 0;
    for (const mov of unifiedCashMovements) {
      if (mov.syncStatus === "conflict") continue;
      if (mov.movementType === "cash_in") {
        cashInTotal += mov.amount;
        cashInCount += 1;
      } else if (mov.movementType === "cash_out") {
        cashOutTotal += mov.amount;
        cashOutCount += 1;
      } else {
        depositReturnsTotal += mov.amount;
        depositReturnsCount += 1;
        depositReturnsUnits += mov.quantity;
      }
    }
    totalCashInDrawer += cashInTotal;
    totalCashInDrawer -= cashOutTotal;
    totalCashInDrawer -= depositReturnsTotal;

    return {
      count: unifiedSales.length,
      totalGross,
      totalNet,
      totalTax,
      pendingCount,
      conflictCount,
      totalCashInDrawer,
      totalCards,
      totalDebit,
      totalCredit,
      totalFiadoSales,
      cashInTotal,
      cashInCount,
      cashOutTotal,
      cashOutCount,
      depositReturnsTotal,
      depositReturnsCount,
      depositReturnsUnits,
    };
  }, [unifiedSales, creditPaymentsSummary, unifiedCashMovements]);

  async function handleRetryConflict(clientSaleId: string) {
    setRetryingId(clientSaleId);
    try {
      await retryConflictSale(clientSaleId);
      if (syncState.isOnline) {
        await fetchCloudSales(dateFrom, dateTo);
      }
    } finally {
      setRetryingId(null);
    }
  }

  return (
    <div className="mx-auto max-w-[1600px] space-y-5 p-4 sm:p-6">
      {/* Cabecera y selector de fecha */}
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <h1 className="flex items-center gap-2.5 text-3xl font-black tracking-tight text-slate-900">
          <ReceiptText className="h-7 w-7 text-emerald-600" />
          Ventas
        </h1>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex h-11 items-center gap-2 rounded-xl border border-slate-300 bg-white px-3">
            <Calendar className="h-4 w-4 shrink-0 text-slate-400" />
            <span className="text-xs font-bold uppercase text-slate-500">
              Desde
            </span>
            <input
              type="date"
              aria-label="Fecha desde"
              max={todayChile}
              value={dateFrom}
              onChange={(e) => handleDateFromChange(e.target.value)}
              className="text-sm font-bold text-slate-800 focus:outline-none"
            />
          </div>

          <div className="flex h-11 items-center gap-2 rounded-xl border border-slate-300 bg-white px-3">
            <span className="text-xs font-bold uppercase text-slate-500">
              Hasta
            </span>
            <input
              type="date"
              aria-label="Fecha hasta"
              min={dateFrom}
              max={todayChile}
              value={dateTo}
              onChange={(e) => handleDateToChange(e.target.value)}
              className="text-sm font-bold text-slate-800 focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={() => {
              const today = getTodayChileDateString();
              setDateFrom(today);
              setDateTo(today);
              setDateRangeNotice(null);
            }}
            className="h-11 cursor-pointer rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 hover:bg-slate-50"
          >
            Hoy
          </button>

          <button
            type="button"
            disabled={loadingCloud}
            onClick={async () => {
              await runSyncCycle();
              await fetchCloudSales(dateFrom, dateTo);
            }}
            className="inline-flex h-11 cursor-pointer items-center gap-1.5 rounded-xl bg-slate-900 px-4 text-sm font-bold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loadingCloud ? "animate-spin" : ""}`}
            />
            Actualizar
          </button>
        </div>
      </div>

      {dateRangeNotice && (
        <div className="flex items-center gap-2.5 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs font-bold text-amber-950">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
          <span>{dateRangeNotice}</span>
        </div>
      )}

      {(!syncState.isOnline || cloudFetchError) && (
        <div className="flex items-center gap-2.5 rounded-xl border border-orange-300 bg-orange-50 px-4 py-2.5 text-sm font-semibold text-orange-950">
          <WifiOff className="h-4 w-4 shrink-0 text-orange-600" />
          <span>Sin conexión — mostrando ventas locales</span>
        </div>
      )}

      {/* Fila 1: Tarjetas compactas de resumen tributario */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
          <div className="text-xs font-extrabold uppercase tracking-wide text-slate-500">
            Total Vendido
          </div>
          <div className="mt-1 text-3xl font-black text-slate-950 tabular-nums">
            {formatCLP(summary.totalGross)}
          </div>
          <div className="mt-1 text-xs font-medium text-slate-500">
            {summary.count} {summary.count === 1 ? "venta" : "ventas"}
            {summary.pendingCount > 0 && (
              <span className="ml-1.5 font-bold text-amber-700">
                ({summary.pendingCount} pendiente
                {summary.pendingCount > 1 ? "s" : ""})
              </span>
            )}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
          <div className="text-xs font-extrabold uppercase tracking-wide text-slate-500">
            Neto
          </div>
          <div className="mt-1 text-3xl font-black text-slate-900 tabular-nums">
            {formatCLP(summary.totalNet)}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
          <div className="text-xs font-extrabold uppercase tracking-wide text-slate-500">
            IVA 19%
          </div>
          <div className="mt-1 text-3xl font-black text-emerald-700 tabular-nums">
            {formatCLP(summary.totalTax)}
          </div>
        </div>
      </div>

      {/* Fila 2: Panel horizontal de Cuadratura de Caja */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
        <div className="text-xs font-extrabold uppercase tracking-wide text-slate-500">
          Cuadratura de Caja
        </div>
        <div
          className={`mt-3 grid grid-cols-1 gap-4 ${
            summary.totalFiadoSales > 0 || creditPaymentsSummary.total > 0
              ? "md:grid-cols-3"
              : "md:grid-cols-2"
          }`}
        >
          {/* Efectivo y ajustes de caja */}
          <div className="space-y-1.5">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-sm font-bold text-slate-700">
                💵 Efectivo en Caja
              </span>
              <span
                className={`text-xl font-black tabular-nums ${
                  summary.totalCashInDrawer < 0
                    ? "text-rose-700"
                    : "text-emerald-700"
                }`}
              >
                {summary.totalCashInDrawer < 0
                  ? `-${formatCLP(Math.abs(summary.totalCashInDrawer))}`
                  : formatCLP(summary.totalCashInDrawer)}
              </span>
            </div>
            {summary.cashInTotal > 0 && (
              <div className="flex items-center justify-between text-xs text-emerald-800">
                <span className="font-semibold">
                  📥 Entradas efectivo ({summary.cashInCount})
                </span>
                <span className="font-extrabold tabular-nums">
                  +{formatCLP(summary.cashInTotal)}
                </span>
              </div>
            )}
            {summary.cashOutTotal > 0 && (
              <div className="flex items-center justify-between text-xs text-rose-800">
                <span className="font-semibold">
                  📤 Salidas efectivo ({summary.cashOutCount})
                </span>
                <span className="font-extrabold tabular-nums">
                  -{formatCLP(summary.cashOutTotal)}
                </span>
              </div>
            )}
            {summary.depositReturnsTotal > 0 && (
              <div className="flex items-center justify-between text-xs text-sky-900">
                <span className="font-semibold">
                  ♻️ Devoluciones garantías ({summary.depositReturnsUnits} un.)
                </span>
                <span className="font-extrabold tabular-nums">
                  -{formatCLP(summary.depositReturnsTotal)}
                </span>
              </div>
            )}
          </div>

          {/* Tarjetas */}
          <div className="space-y-1.5 border-t border-slate-100 pt-3 md:border-t-0 md:border-l md:pt-0 md:pl-4">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-sm font-bold text-slate-700">
                💳 Total Tarjetas
              </span>
              <span className="text-xl font-black text-slate-900 tabular-nums">
                {formatCLP(summary.totalCards)}
              </span>
            </div>
            <div className="flex items-center justify-between text-xs text-slate-600 tabular-nums">
              <span>Débito</span>
              <span className="font-bold text-slate-800">
                {formatCLP(summary.totalDebit)}
              </span>
            </div>
            <div className="flex items-center justify-between text-xs text-slate-600 tabular-nums">
              <span>Crédito</span>
              <span className="font-bold text-slate-800">
                {formatCLP(summary.totalCredit)}
              </span>
            </div>
          </div>

          {/* Fiados y Abonos (solo si existen en el período) */}
          {(summary.totalFiadoSales > 0 || creditPaymentsSummary.total > 0) && (
            <div className="space-y-1.5 border-t border-slate-100 pt-3 md:border-t-0 md:border-l md:pt-0 md:pl-4">
              {summary.totalFiadoSales > 0 && (
                <div className="flex items-baseline justify-between gap-2 text-amber-800">
                  <span className="text-sm font-bold">📒 Ventas Fiadas</span>
                  <span className="text-xl font-black tabular-nums">
                    {formatCLP(summary.totalFiadoSales)}
                  </span>
                </div>
              )}
              {creditPaymentsSummary.total > 0 && (
                <div className="flex items-center justify-between text-xs text-emerald-800">
                  <span className="font-semibold">
                    Incluye {creditPaymentsSummary.count} abono(s) fiados
                  </span>
                  <span className="font-extrabold tabular-nums">
                    +{formatCLP(creditPaymentsSummary.total)}
                  </span>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Movimientos de Efectivo (F3) y Devoluciones de Garantías (F2) en el período */}
      {unifiedCashMovements.length > 0 && (
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-slate-50/70 shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
            <div className="text-sm font-black text-slate-900">
              💵 Movimientos de Efectivo y Devoluciones (
              {unifiedCashMovements.length})
            </div>
            <div className="flex flex-wrap items-center gap-3 text-xs font-extrabold tabular-nums">
              {summary.cashInTotal > 0 && (
                <span className="text-emerald-700">
                  Entradas: +{formatCLP(summary.cashInTotal)}
                </span>
              )}
              {summary.cashOutTotal > 0 && (
                <span className="text-rose-700">
                  Salidas: -{formatCLP(summary.cashOutTotal)}
                </span>
              )}
              {summary.depositReturnsTotal > 0 && (
                <span className="text-sky-900">
                  Devoluciones: -{formatCLP(summary.depositReturnsTotal)} (
                  {summary.depositReturnsUnits} un.)
                </span>
              )}
            </div>
          </div>
          <div className="divide-y divide-slate-200/70 bg-white">
            {unifiedCashMovements.map((mov) => {
              const isCashIn = mov.movementType === "cash_in";
              const isCashOut = mov.movementType === "cash_out";
              return (
                <div
                  key={mov.clientMovementId}
                  className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs"
                >
                  <div className="flex flex-wrap items-center gap-2.5">
                    {isCashIn ? (
                      <span className="rounded bg-emerald-100 px-2 py-0.5 text-[10px] font-extrabold text-emerald-900">
                        Entrada
                      </span>
                    ) : isCashOut ? (
                      <span className="rounded bg-rose-100 px-2 py-0.5 text-[10px] font-extrabold text-rose-900">
                        Salida
                      </span>
                    ) : (
                      <span className="rounded bg-sky-100 px-2 py-0.5 text-[10px] font-extrabold text-sky-900">
                        Devolución
                      </span>
                    )}
                    <span className="font-bold text-slate-900">
                      {mov.description}
                    </span>
                    <span className="text-slate-500 tabular-nums">
                      {!isCashIn && !isCashOut ? `${mov.quantity} un. · ` : ""}
                      {formatDateTimeCL(mov.occurredAt)}
                    </span>
                    {mov.syncStatus !== "synced" && (
                      <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                        Pendiente sync
                      </span>
                    )}
                  </div>
                  <span
                    className={`text-sm font-black tabular-nums ${
                      isCashIn ? "text-emerald-700" : "text-rose-700"
                    }`}
                  >
                    {isCashIn ? "+" : "-"}
                    {formatCLP(mov.amount)}
                  </span>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Lista de ventas */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs">
        {unifiedSales.length === 0 ? (
          <div className="p-12 text-center">
            <ReceiptText className="mx-auto h-10 w-10 text-slate-300" />
            <p className="mt-2 text-sm font-bold text-slate-600">
              Sin ventas en esta fecha
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            {unifiedSales.map((sale) => {
              const isExpanded = expandedId === sale.clientSaleId;
              const quantitySummary = formatSaleQuantitySummary(
                sale.items,
                productIsBulkById
              );
              const resolvedItems = sale.items.map((item) => ({
                ...item,
                resolvedIsBulk: resolveItemIsBulk(item, productIsBulkById),
              }));
              const hasBulkItems = resolvedItems.some((i) => i.resolvedIsBulk);
              const allBulkItems =
                resolvedItems.length > 0 &&
                resolvedItems.every((i) => i.resolvedIsBulk);
              const qtyColumnHeader = allBulkItems
                ? "Peso (kg)"
                : hasBulkItems
                  ? "Cant. / Peso"
                  : "Cant.";

              return (
                <div key={sale.clientSaleId} className="bg-white">
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedId(isExpanded ? null : sale.clientSaleId)
                    }
                    className="flex w-full cursor-pointer flex-wrap items-center justify-between gap-3 px-5 py-4 text-left transition-colors hover:bg-slate-50"
                  >
                    <div className="flex items-center gap-3">
                      {sale.syncStatus === "synced" ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-bold text-emerald-800">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {sale.serverSaleId
                            ? `Ticket #${sale.serverSaleId}`
                            : "Sincronizada"}
                        </span>
                      ) : sale.syncStatus === "conflict" ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-red-600 px-2.5 py-1 text-xs font-bold text-white">
                          <AlertTriangle className="h-3.5 w-3.5" />
                          Conflicto Stock
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-orange-100 px-2.5 py-1 text-xs font-bold text-orange-900">
                          <Clock className="h-3.5 w-3.5" />
                          Pendiente Local
                        </span>
                      )}

                      <div>
                        <div className="text-base font-bold text-slate-900">
                          {formatDateTimeCL(sale.soldAt)} •{" "}
                          {formatPaymentMethodDetail(
                            sale.paymentMethod,
                            sale.cardType
                          )}
                        </div>
                        <div className="text-sm text-slate-600">
                          {quantitySummary} • Neto{" "}
                          {formatCLP(sale.netAmount)} + IVA{" "}
                          {formatCLP(sale.taxAmount)}
                          {sale.paymentMethod === "mixed" && (
                            <span className="ml-1.5 font-semibold text-sky-800">
                              • Efectivo {formatCLP(sale.cashAmount)} +{" "}
                              {CARD_TYPE_LABELS[sale.cardType ?? "debit"]}{" "}
                              {formatCLP(sale.cardAmount)}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-3">
                      <div className="text-right">
                        <div className="text-xl font-black text-slate-950 tabular-nums">
                          {formatCLP(sale.totalAmount)}
                        </div>
                        {sale.paymentMethod === "cash" &&
                          sale.changeGiven !== null && (
                            <div className="text-[11px] text-slate-500 tabular-nums">
                              Vuelto: {formatCLP(sale.changeGiven)}
                            </div>
                          )}
                      </div>
                      {isExpanded ? (
                        <ChevronUp className="h-4 w-4 text-slate-400" />
                      ) : (
                        <ChevronDown className="h-4 w-4 text-slate-400" />
                      )}
                    </div>
                  </button>

                  {isExpanded && (
                    <div className="border-t border-slate-100 bg-slate-50 px-5 py-4">
                      {sale.syncStatus === "conflict" && (
                        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-300 bg-red-50 p-3 text-xs text-red-900">
                          <div>
                            <div className="font-bold">
                              {sale.lastError ??
                                "Conflicto de stock al sincronizar con Neon."}
                            </div>
                            {sale.conflictItems?.map((ci) => (
                              <div key={ci.productId} className="mt-0.5">
                                • <strong>{ci.productName}</strong>: vendido{" "}
                                {ci.requestedQty}, stock disponible en Neon{" "}
                                {ci.availableStock}
                              </div>
                            ))}
                          </div>
                          <button
                            type="button"
                            disabled={
                              retryingId === sale.clientSaleId ||
                              !syncState.isOnline
                            }
                            onClick={() =>
                              void handleRetryConflict(sale.clientSaleId)
                            }
                            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-50"
                          >
                            <RefreshCw
                              className={`h-3.5 w-3.5 ${
                                retryingId === sale.clientSaleId
                                  ? "animate-spin"
                                  : ""
                              }`}
                            />
                            Reintentar (1 clic)
                          </button>
                        </div>
                      )}

                      <table className="w-full text-xs">
                        <thead>
                          <tr className="border-b border-slate-200 text-slate-500">
                            <th className="pb-2 text-left font-bold">
                              Producto
                            </th>
                            <th className="pb-2 text-right font-bold">
                              {qtyColumnHeader}
                            </th>
                            <th className="pb-2 text-right font-bold">
                              Precio c/IVA
                            </th>
                            <th className="pb-2 text-right font-bold">
                              Subtotal
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200/70">
                          {resolvedItems.map((item, idx) => (
                            <tr
                              key={`${sale.clientSaleId}-${item.productId ?? "common"}-${idx}`}
                            >
                              <td className="py-2 font-semibold text-slate-800">
                                <span>{item.productNameSnapshot}</span>
                                {item.productId === null && (() => {
                                  const itemType = normalizeSaleItemType(
                                    item.itemType,
                                    item.productId
                                  );
                                  const badgeClass =
                                    itemType === "DEPOSIT"
                                      ? "bg-sky-100 text-sky-900"
                                      : "bg-amber-100 text-amber-900";
                                  return (
                                    <span
                                      className={`ml-2 inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-extrabold ${badgeClass}`}
                                    >
                                      {SALE_ITEM_TYPE_LABELS[itemType]}
                                    </span>
                                  );
                                })()}
                                {item.resolvedIsBulk && (
                                  <span className="ml-2 inline-flex items-center rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-extrabold text-emerald-900">
                                    ⚖️ Granel
                                  </span>
                                )}
                                {item.barcodeSnapshot && (
                                  <span className="ml-2 font-mono text-[11px] font-normal text-slate-400">
                                    {item.barcodeSnapshot}
                                  </span>
                                )}
                              </td>
                              <td
                                className={`py-2 text-right font-bold tabular-nums ${
                                  item.resolvedIsBulk
                                    ? "text-emerald-800"
                                    : "text-slate-900"
                                }`}
                              >
                                {item.resolvedIsBulk
                                  ? `${formatWeightKg(item.quantity)} kg`
                                  : hasBulkItems
                                    ? `${item.quantity} un.`
                                    : item.quantity}
                              </td>
                              <td className="py-2 text-right tabular-nums text-slate-600">
                                {formatCLP(item.unitPriceGross)}
                                {item.resolvedIsBulk && (
                                  <span className="ml-0.5 text-[10px] font-bold text-emerald-700">
                                    /kg
                                  </span>
                                )}
                              </td>
                              <td className="py-2 text-right font-bold tabular-nums text-slate-900">
                                {formatCLP(item.lineTotalGross)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>

                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-2.5 text-[11px] text-slate-500">
                        <div className="flex flex-wrap items-center gap-3">
                          <span className="font-mono">
                            ID Idempotencia: {sale.clientSaleId}
                          </span>
                          {sale.syncedAt && (
                            <span>
                              Sincronizada en Neon:{" "}
                              {formatDateTimeCL(sale.syncedAt)}
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            printThermalTicket({
                              store: activeStore ?? DEFAULT_STORE_INFO,
                              sale: {
                                ticketNumber: sale.serverSaleId
                                  ? `#${sale.serverSaleId}`
                                  : `#${sale.clientSaleId.slice(0, 8).toUpperCase()}`,
                                soldAt: sale.soldAt,
                                paymentMethod: sale.paymentMethod,
                                cardType: sale.cardType,
                                cashAmount: sale.cashAmount,
                                cardAmount: sale.cardAmount,
                                cashReceived: sale.cashReceived,
                                changeGiven: sale.changeGiven,
                                netAmount: sale.netAmount,
                                taxAmount: sale.taxAmount,
                                totalAmount: sale.totalAmount,
                                items: resolvedItems.map((item) => ({
                                  productNameSnapshot: item.productNameSnapshot,
                                  quantity: item.quantity,
                                  unitPriceGross: item.unitPriceGross,
                                  lineTotalGross: item.lineTotalGross,
                                  isBulk: item.resolvedIsBulk,
                                })),
                              },
                            })
                          }
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-800 hover:bg-slate-100"
                        >
                          <Printer className="h-3.5 w-3.5" />
                          Reimprimir Ticket
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
