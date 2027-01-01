"use client";

import { normalizePaymentFields } from "@/lib/currency";
import {
  normalizeSaleItemType,
  SALE_ITEM_DEFAULT_DEPARTMENTS,
} from "@/lib/sale-item-types";
import { posDb, type LocalProduct } from "./db";

export interface AnalyticsData {
  range: { from: string; to: string };
  kpis: {
    totalSalesGross: number;
    totalSalesNet: number;
    merchandiseSalesGross: number;
    merchandiseCoveredGross: number;
    profitCoveragePercent: number;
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
    adHocWithoutCostGross: number;
    adHocWithoutCostCount: number;
    depositSalesGross: number;
    depositUnitsCount: number;
    depositLinesCount: number;
    depositReturnsGross: number;
    depositReturnsUnitsCount: number;
    depositReturnsCount: number;
    depositNetBalanceGross: number;
    serviceSalesGross: number;
    serviceCommissionTotal: number;
    serviceLinesCount: number;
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
    productId: number | null;
    productKey?: string;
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
  const [allSales, allProducts, allCreditTx, allCashMovements] =
    await Promise.all([
      posDb.salesOutbox.toArray(),
      posDb.products.toArray(),
      posDb.creditTransactions.toArray(),
      posDb.cashMovementsOutbox.toArray(),
    ]);

  const productsById = new Map<number, LocalProduct>();
  for (const p of allProducts) {
    productsById.set(p.id, p);
  }

  let salesCount = 0;
  let totalSalesGross = 0;
  let totalSalesNet = 0;
  let merchandiseSalesGross = 0;
  let merchandiseCoveredGross = 0;
  let totalCostGross = 0;
  let cashSalesTotal = 0;
  let cardSalesTotal = 0;
  let creditSalesTotal = 0;
  let itemsWithoutCost = 0;
  let adHocWithoutCostGross = 0;
  let adHocWithoutCostCount = 0;
  let depositSalesGross = 0;
  let depositUnitsCount = 0;
  let depositLinesCount = 0;
  let serviceSalesGross = 0;
  let serviceCommissionTotal = 0;
  let serviceLinesCount = 0;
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
    string,
    {
      productId: number | null;
      productKey: string;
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
      const itemType = normalizeSaleItemType(item.itemType, item.productId);

      if (itemType === "DEPOSIT") {
        depositSalesGross += item.lineTotalGross;
        depositUnitsCount += item.quantity;
        depositLinesCount += 1;
        continue;
      }

      if (itemType === "SERVICE") {
        serviceSalesGross += item.lineTotalGross;
        serviceCommissionTotal += Math.max(0, item.commissionAmount ?? 0);
        serviceLinesCount += 1;
        continue;
      }

      const catalogProduct =
        item.productId !== null ? productsById.get(item.productId) : undefined;
      const isAdHocUnknownCost =
        itemType === "AD_HOC" && item.unitCostNetSnapshot === null;
      const lineCostGross = isAdHocUnknownCost
        ? 0
        : Math.round((item.unitCostNetSnapshot ?? 0) * 1.19 * item.quantity);

      merchandiseSalesGross += item.lineTotalGross;
      totalItemsCount += 1;

      if (isAdHocUnknownCost) {
        adHocWithoutCostGross += item.lineTotalGross;
        adHocWithoutCostCount += 1;
      } else {
        merchandiseCoveredGross += item.lineTotalGross;
        totalCostGross += lineCostGross;
        if (
          itemType === "CATALOG" &&
          (item.unitCostNetSnapshot === null || item.unitCostNetSnapshot <= 0)
        ) {
          itemsWithoutCost += 1;
        }
      }

      const effectiveDeptCostForProfit = isAdHocUnknownCost
        ? item.lineTotalGross
        : lineCostGross;

      const itemDept =
        item.departmentSnapshot?.trim() ||
        catalogProduct?.department?.trim() ||
        (itemType === "AD_HOC"
          ? SALE_ITEM_DEFAULT_DEPARTMENTS.AD_HOC
          : "Sin Departamento");

      const dept = deptAcc.get(itemDept) ?? {
        totalSalesGross: 0,
        totalCostGross: 0,
        unitsSold: 0,
        ticketIds: new Set<string>(),
      };
      dept.totalSalesGross += item.lineTotalGross;
      dept.totalCostGross += effectiveDeptCostForProfit;
      dept.unitsSold += item.quantity;
      dept.ticketIds.add(sale.clientSaleId);
      deptAcc.set(itemDept, dept);

      const prodDept =
        catalogProduct?.department?.trim() ||
        item.departmentSnapshot?.trim() ||
        (itemType === "AD_HOC"
          ? SALE_ITEM_DEFAULT_DEPARTMENTS.AD_HOC
          : "Sin Departamento");
      const prodName =
        item.productId === null
          ? item.productNameSnapshot
          : catalogProduct?.name || item.productNameSnapshot;
      const isBulk =
        item.productId === null
          ? false
          : typeof item.isBulk === "boolean"
            ? item.isBulk
            : typeof catalogProduct?.isBulk === "boolean"
              ? catalogProduct.isBulk
              : !Number.isInteger(item.quantity);

      const prodKey =
        item.productId !== null
          ? `prod:${item.productId}`
          : `common:${item.productNameSnapshot.trim().toLowerCase()}`;

      const prod = prodAcc.get(prodKey) ?? {
        productId: item.productId,
        productKey: prodKey,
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
      prod.totalCostGross += effectiveDeptCostForProfit;
      prodAcc.set(prodKey, prod);
    }
  }

  let creditPaymentsTotal = 0;
  for (const tx of allCreditTx) {
    if (tx.type !== "payment") continue;
    const txDate = toChileDateString(tx.createdAt);
    if (!txDate || txDate < fromDate || txDate > toDate) continue;
    creditPaymentsTotal += tx.amount;
  }

  let depositReturnsGross = 0;
  let depositReturnsUnitsCount = 0;
  let depositReturnsCount = 0;
  for (const mov of allCashMovements) {
    if (mov.syncStatus === "conflict") continue;
    if (mov.movementType !== "deposit_return") continue;
    const movDate = toChileDateString(mov.occurredAt);
    if (!movDate || movDate < fromDate || movDate > toDate) continue;
    depositReturnsGross += mov.amount;
    depositReturnsUnitsCount += mov.quantity;
    depositReturnsCount += 1;
  }
  const depositNetBalanceGross = depositSalesGross - depositReturnsGross;

  const merchandiseProfit = merchandiseCoveredGross - totalCostGross;
  const estimatedProfit = merchandiseProfit + serviceCommissionTotal;
  const profitMarginPercent =
    merchandiseCoveredGross > 0
      ? Math.round((merchandiseProfit / merchandiseCoveredGross) * 1000) / 10
      : 0;
  const profitCoveragePercent =
    merchandiseSalesGross > 0
      ? Math.round((merchandiseCoveredGross / merchandiseSalesGross) * 100)
      : 100;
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
        merchandiseSalesGross > 0
          ? Math.round((acc.totalSalesGross / merchandiseSalesGross) * 1000) / 10
          : 0,
    }))
    .sort((a, b) => b.totalSalesGross - a.totalSalesGross);

  const topProducts = Array.from(prodAcc.values())
    .map((acc) => ({
      productId: acc.productId,
      productKey: acc.productKey,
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
      merchandiseSalesGross,
      merchandiseCoveredGross,
      profitCoveragePercent,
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
      adHocWithoutCostGross,
      adHocWithoutCostCount,
      depositSalesGross,
      depositUnitsCount: Math.round(depositUnitsCount * 1000) / 1000,
      depositLinesCount,
      depositReturnsGross,
      depositReturnsUnitsCount,
      depositReturnsCount,
      depositNetBalanceGross,
      serviceSalesGross,
      serviceCommissionTotal,
      serviceLinesCount,
      totalItemsCount,
    },
    byDepartment,
    topProducts,
    byWeekday,
    byHour,
  };
}
