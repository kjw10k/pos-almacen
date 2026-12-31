"use client";

import { normalizePaymentFields } from "@/lib/currency";
import { posDb, type LocalProduct } from "./db";

export interface AnalyticsData {
  range: { from: string; to: string };
  kpis: {
    totalSalesGross: number;
    totalSalesNet: number;
    totalCostGross: number;
    estimatedProfit: number;
    profitMarginPercent: number;
    salesCount: number;
    averageTicket: number;
    cashSalesTotal: number;
    cardSalesTotal: number;
    creditSalesTotal: number;
    creditPaymentsTotal: number;
    itemsWithoutCost: number;
    totalItemsCount: number;
  };
  byDepartment: Array<{
    department: string;
    totalSalesGross: number;
    estimatedProfit: number;
    unitsSold: number;
    ticketsCount: number;
    percentage: number;
  }>;
  topProducts: Array<{
    productId: number;
    name: string;
    department: string;
    isBulk: boolean;
    unitsSold: number;
    totalSalesGross: number;
    estimatedProfit: number;
  }>;
  byWeekday: Array<{
    isoDow: number;
    dayLabel: string;
    salesCount: number;
    totalSalesGross: number;
  }>;
  byHour: Array<{
    hour: number;
    hourLabel: string;
    salesCount: number;
    totalSalesGross: number;
  }>;
}

const WEEKDAY_LABELS = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];

const WEEKDAY_TO_ISO: Record<string, number> = {
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
  Sun: 7,
};

const chileDateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Santiago",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const chileDateTimePartsFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Santiago",
  weekday: "short",
  hour: "2-digit",
  hourCycle: "h23",
});

function toChileDateString(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return chileDateFormatter.format(d);
}

function getChileWeekdayAndHour(iso: string): {
  isoDow: number;
  hour: number;
} | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const parts = chileDateTimePartsFormatter.formatToParts(d);
  const weekdayStr = parts.find((p) => p.type === "weekday")?.value ?? "";
  const hourStr = parts.find((p) => p.type === "hour")?.value ?? "";
  const isoDow = WEEKDAY_TO_ISO[weekdayStr] ?? 1;
  const parsedHour = Number.parseInt(hourStr, 10);
  const hour = Number.isFinite(parsedHour) ? parsedHour % 24 : 0;
  return { isoDow, hour };
}

/**
 * Calcula las estadísticas comerciales 100% localmente desde IndexedDB (Dexie.js),
 * replicando las mismas fórmulas de `/api/analytics` (CLP enteros, costo bruto 1.19
 * y zona horaria America/Santiago) para operar sin conexión.
 */
export async function computeLocalAnalytics(
  fromDate: string,
  toDate: string
): Promise<AnalyticsData> {
  const [allSales, allProducts, allCreditTx] = await Promise.all([
    posDb.salesOutbox.toArray(),
    posDb.products.toArray(),
    posDb.creditTransactions.toArray(),
  ]);

  const productsById = new Map<number, LocalProduct>();
  for (const p of allProducts) {
    productsById.set(p.id, p);
  }

  let salesCount = 0;
  let totalSalesGross = 0;
  let totalSalesNet = 0;
  let totalCostGross = 0;
  let cashSalesTotal = 0;
  let cardSalesTotal = 0;
  let creditSalesTotal = 0;
  let itemsWithoutCost = 0;
  let totalItemsCount = 0;

  const deptAcc = new Map<
    string,
    {
      totalSalesGross: number;
      totalCostGross: number;
      unitsSold: number;
      ticketIds: Set<string>;
    }
  >();

  const prodAcc = new Map<
    number,
    {
      productId: number;
      name: string;
      department: string;
      isBulk: boolean;
      unitsSold: number;
      totalSalesGross: number;
      totalCostGross: number;
    }
  >();

  const weekdayAcc = new Map<
    number,
    { salesCount: number; totalSalesGross: number }
  >();
  const hourAcc = new Map<
    number,
    { salesCount: number; totalSalesGross: number }
  >();

  for (const sale of allSales) {
    // Excluir ventas en conflicto (no confirmadas en Neon)
    if (sale.syncStatus === "conflict") continue;
    const saleDate = toChileDateString(sale.soldAt);
    if (!saleDate || saleDate < fromDate || saleDate > toDate) continue;

    const norm = normalizePaymentFields(sale);
    salesCount += 1;
    totalSalesGross += sale.totalAmount;
    totalSalesNet += sale.netAmount;
    cashSalesTotal += norm.cashAmount;
    cardSalesTotal += norm.cardAmount;
    creditSalesTotal += norm.creditAmount;

    const timeInfo = getChileWeekdayAndHour(sale.soldAt);
    if (timeInfo) {
      const wd = weekdayAcc.get(timeInfo.isoDow) ?? {
        salesCount: 0,
        totalSalesGross: 0,
      };
      wd.salesCount += 1;
      wd.totalSalesGross += sale.totalAmount;
      weekdayAcc.set(timeInfo.isoDow, wd);

      const hr = hourAcc.get(timeInfo.hour) ?? {
        salesCount: 0,
        totalSalesGross: 0,
      };
      hr.salesCount += 1;
      hr.totalSalesGross += sale.totalAmount;
      hourAcc.set(timeInfo.hour, hr);
    }

    for (const item of sale.items) {
      const catalogProduct = productsById.get(item.productId);
      const lineCostGross = Math.round(
        item.unitCostNetSnapshot * 1.19 * item.quantity
      );
      totalCostGross += lineCostGross;
      totalItemsCount += 1;
      if (item.unitCostNetSnapshot <= 0) {
        itemsWithoutCost += 1;
      }

      const itemDept =
        item.departmentSnapshot?.trim() ||
        catalogProduct?.department?.trim() ||
        "Sin Departamento";

      const dept = deptAcc.get(itemDept) ?? {
        totalSalesGross: 0,
        totalCostGross: 0,
        unitsSold: 0,
        ticketIds: new Set<string>(),
      };
      dept.totalSalesGross += item.lineTotalGross;
      dept.totalCostGross += lineCostGross;
      dept.unitsSold += item.quantity;
      dept.ticketIds.add(sale.clientSaleId);
      deptAcc.set(itemDept, dept);

      const prodDept =
        catalogProduct?.department?.trim() ||
        item.departmentSnapshot?.trim() ||
        "Sin Departamento";
      const prodName = catalogProduct?.name || item.productNameSnapshot;
      const isBulk =
        typeof item.isBulk === "boolean"
          ? item.isBulk
          : typeof catalogProduct?.isBulk === "boolean"
            ? catalogProduct.isBulk
            : !Number.isInteger(item.quantity);

      const prod = prodAcc.get(item.productId) ?? {
        productId: item.productId,
        name: prodName,
        department: prodDept,
        isBulk,
        unitsSold: 0,
        totalSalesGross: 0,
        totalCostGross: 0,
      };
      prod.isBulk = prod.isBulk || isBulk;
      prod.unitsSold += item.quantity;
      prod.totalSalesGross += item.lineTotalGross;
      prod.totalCostGross += lineCostGross;
      prodAcc.set(item.productId, prod);
    }
  }

  let creditPaymentsTotal = 0;
  for (const tx of allCreditTx) {
    if (tx.type !== "payment") continue;
    const txDate = toChileDateString(tx.createdAt);
    if (!txDate || txDate < fromDate || txDate > toDate) continue;
    creditPaymentsTotal += tx.amount;
  }

  const estimatedProfit = totalSalesGross - totalCostGross;
  const profitMarginPercent =
    totalSalesGross > 0
      ? Math.round((estimatedProfit / totalSalesGross) * 1000) / 10
      : 0;
  const averageTicket =
    salesCount > 0 ? Math.round(totalSalesGross / salesCount) : 0;

  const byDepartment = Array.from(deptAcc.entries())
    .map(([department, acc]) => ({
      department,
      totalSalesGross: acc.totalSalesGross,
      estimatedProfit: acc.totalSalesGross - acc.totalCostGross,
      unitsSold: Math.round(acc.unitsSold * 1000) / 1000,
      ticketsCount: acc.ticketIds.size,
      percentage:
        totalSalesGross > 0
          ? Math.round((acc.totalSalesGross / totalSalesGross) * 1000) / 10
          : 0,
    }))
    .sort((a, b) => b.totalSalesGross - a.totalSalesGross);

  const topProducts = Array.from(prodAcc.values())
    .map((acc) => ({
      productId: acc.productId,
      name: acc.name,
      department: acc.department,
      isBulk: acc.isBulk,
      unitsSold: Math.round(acc.unitsSold * 1000) / 1000,
      totalSalesGross: acc.totalSalesGross,
      estimatedProfit: acc.totalSalesGross - acc.totalCostGross,
    }))
    .sort((a, b) => b.totalSalesGross - a.totalSalesGross)
    .slice(0, 20);

  const byWeekday = WEEKDAY_LABELS.map((dayLabel, idx) => {
    const isoDow = idx + 1;
    const entry = weekdayAcc.get(isoDow);
    return {
      isoDow,
      dayLabel,
      salesCount: entry?.salesCount ?? 0,
      totalSalesGross: entry?.totalSalesGross ?? 0,
    };
  });

  const activeHours = Array.from(hourAcc.keys());
  const minHour = Math.min(8, ...(activeHours.length > 0 ? activeHours : [8]));
  const maxHour = Math.max(
    22,
    ...(activeHours.length > 0 ? activeHours : [22])
  );

  const byHour: AnalyticsData["byHour"] = [];
  for (let h = minHour; h <= maxHour; h += 1) {
    const entry = hourAcc.get(h);
    byHour.push({
      hour: h,
      hourLabel: `${String(h).padStart(2, "0")}:00`,
      salesCount: entry?.salesCount ?? 0,
      totalSalesGross: entry?.totalSalesGross ?? 0,
    });
  }

  return {
    range: { from: fromDate, to: toDate },
    kpis: {
      totalSalesGross,
      totalSalesNet,
      totalCostGross,
      estimatedProfit,
      profitMarginPercent,
      salesCount,
      averageTicket,
      cashSalesTotal,
      cardSalesTotal,
      creditSalesTotal,
      creditPaymentsTotal,
      itemsWithoutCost,
      totalItemsCount,
    },
    byDepartment,
    topProducts,
    byWeekday,
    byHour,
  };
}
