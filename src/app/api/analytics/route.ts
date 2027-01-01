import { sql } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import {
  FeatureDisabledError,
  featureDisabledResponse,
  requireFeature,
  requireTenant,
  StoreAuthError,
} from "@/lib/tenant";

export const dynamic = "force-dynamic";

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

function getChileDayBounds(dateStr: string): { start: Date; end: Date } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const probeUtc = new Date(`${dateStr}T12:00:00Z`);
  if (Number.isNaN(probeUtc.getTime())) return null;

  const tzParts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Santiago",
    timeZoneName: "longOffset",
  }).formatToParts(probeUtc);

  const offsetText =
    tzParts.find((p) => p.type === "timeZoneName")?.value ?? "GMT-03:00";
  const match = offsetText.match(/GMT([+-]\d{2}:\d{2})/);
  const offset = match ? match[1] : "-03:00";

  const start = new Date(`${dateStr}T00:00:00${offset}`);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start, end };
}

type SummaryRow = {
  sales_count: string | number;
  total_sales_gross: string | number;
  total_sales_net: string | number;
  cash_sales_total: string | number;
  card_sales_total: string | number;
  credit_sales_total: string | number;
};

type ProfitSummaryRow = {
  merchandise_sales_gross: string | number;
  merchandise_covered_gross: string | number;
  total_cost_gross: string | number;
  catalog_without_cost_count: string | number;
  ad_hoc_without_cost_gross: string | number;
  ad_hoc_without_cost_count: string | number;
  deposit_sales_gross: string | number;
  deposit_units_count: string | number;
  deposit_lines_count: string | number;
  service_sales_gross: string | number;
  service_commission_total: string | number;
  service_lines_count: string | number;
  total_items_count: string | number;
};

type DepartmentRow = {
  department: string;
  total_sales_gross: string | number;
  total_cost_gross: string | number;
  units_sold: string | number;
  tickets_count: string | number;
};

type TopProductRow = {
  product_id: string | number | null;
  product_name: string;
  department: string;
  is_bulk: boolean;
  units_sold: string | number;
  total_sales_gross: string | number;
  total_cost_gross: string | number;
};

type WeekdayRow = {
  iso_dow: string | number;
  sales_count: string | number;
  total_sales_gross: string | number;
};

type HourRow = {
  hour_of_day: string | number;
  sales_count: string | number;
  total_sales_gross: string | number;
};

type CreditPaymentRow = {
  total_payments: string | number;
  cash_payments: string | number;
  card_payments: string | number;
};

type DepositReturnRow = {
  total_amount: string | number;
  total_units: string | number;
  returns_count: string | number;
};

const WEEKDAY_LABELS = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];

export async function GET(request: NextRequest) {
  try {
    const tenant = await requireTenant();
    requireFeature(tenant, "analyticsAdvanced");
    const { store } = tenant;
    const todayChile = getTodayChileDateString();

    const fromParam = request.nextUrl.searchParams.get("from");
    const toParam = request.nextUrl.searchParams.get("to");

    let safeFrom =
      fromParam && /^\d{4}-\d{2}-\d{2}$/.test(fromParam)
        ? fromParam
        : todayChile;
    let safeTo =
      toParam && /^\d{4}-\d{2}-\d{2}$/.test(toParam) ? toParam : safeFrom;

    if (safeFrom > todayChile) safeFrom = todayChile;
    if (safeTo > todayChile) safeTo = todayChile;
    if (safeFrom > safeTo) {
      const tmp = safeFrom;
      safeFrom = safeTo;
      safeTo = tmp;
    }

    const startBounds = getChileDayBounds(safeFrom);
    const endBounds = getChileDayBounds(safeTo);
    if (!startBounds || !endBounds) {
      return NextResponse.json(
        { error: "Rango de fechas inválido." },
        { status: 400 }
      );
    }

    const rangeStart = startBounds.start;
    const rangeEnd = endBounds.end;

    const [
      summaryRes,
      profitRes,
      departmentRes,
      topProductsRes,
      weekdayRes,
      hourRes,
      creditPayRes,
      depositReturnsRes,
    ] = await Promise.all([
      db.execute<SummaryRow>(sql`
        SELECT
          COUNT(*)::int AS sales_count,
          COALESCE(SUM(total_amount), 0)::bigint AS total_sales_gross,
          COALESCE(SUM(net_amount), 0)::bigint AS total_sales_net,
          COALESCE(SUM(cash_amount), 0)::bigint AS cash_sales_total,
          COALESCE(SUM(card_amount), 0)::bigint AS card_sales_total,
          COALESCE(SUM(credit_amount), 0)::bigint AS credit_sales_total
        FROM sales
        WHERE store_id = ${store.id}::uuid
          AND status = 'completed'
          AND sold_at >= ${rangeStart}
          AND sold_at < ${rangeEnd}
      `),

      db.execute<ProfitSummaryRow>(sql`
        SELECT
          COALESCE(SUM(CASE WHEN si.item_type IN ('CATALOG', 'AD_HOC') THEN si.line_total_gross ELSE 0 END), 0)::bigint AS merchandise_sales_gross,
          COALESCE(SUM(CASE WHEN si.item_type = 'CATALOG' OR (si.item_type = 'AD_HOC' AND si.unit_cost_net_snapshot IS NOT NULL) THEN si.line_total_gross ELSE 0 END), 0)::bigint AS merchandise_covered_gross,
          COALESCE(SUM(CASE WHEN si.item_type = 'CATALOG' OR (si.item_type = 'AD_HOC' AND si.unit_cost_net_snapshot IS NOT NULL) THEN ROUND(COALESCE(si.unit_cost_net_snapshot, 0) * 1.19 * si.quantity) ELSE 0 END), 0)::bigint AS total_cost_gross,
          COUNT(*) FILTER (WHERE si.item_type = 'CATALOG' AND (si.unit_cost_net_snapshot IS NULL OR si.unit_cost_net_snapshot <= 0))::int AS catalog_without_cost_count,
          COALESCE(SUM(CASE WHEN si.item_type = 'AD_HOC' AND si.unit_cost_net_snapshot IS NULL THEN si.line_total_gross ELSE 0 END), 0)::bigint AS ad_hoc_without_cost_gross,
          COUNT(*) FILTER (WHERE si.item_type = 'AD_HOC' AND si.unit_cost_net_snapshot IS NULL)::int AS ad_hoc_without_cost_count,
          COALESCE(SUM(CASE WHEN si.item_type = 'DEPOSIT' THEN si.line_total_gross ELSE 0 END), 0)::bigint AS deposit_sales_gross,
          COALESCE(SUM(CASE WHEN si.item_type = 'DEPOSIT' THEN si.quantity ELSE 0 END), 0)::numeric(12, 3) AS deposit_units_count,
          COUNT(*) FILTER (WHERE si.item_type = 'DEPOSIT')::int AS deposit_lines_count,
          COALESCE(SUM(CASE WHEN si.item_type = 'SERVICE' THEN si.line_total_gross ELSE 0 END), 0)::bigint AS service_sales_gross,
          COALESCE(SUM(CASE WHEN si.item_type = 'SERVICE' THEN COALESCE(si.commission_amount, 0) ELSE 0 END), 0)::bigint AS service_commission_total,
          COUNT(*) FILTER (WHERE si.item_type = 'SERVICE')::int AS service_lines_count,
          COUNT(*) FILTER (WHERE si.item_type IN ('CATALOG', 'AD_HOC'))::int AS total_items_count
        FROM sale_items si
        INNER JOIN sales s ON s.id = si.sale_id
        WHERE s.store_id = ${store.id}::uuid
          AND s.status = 'completed'
          AND s.sold_at >= ${rangeStart}
          AND s.sold_at < ${rangeEnd}
      `),

      db.execute<DepartmentRow>(sql`
        SELECT
          COALESCE(
            NULLIF(TRIM(si.department_snapshot), ''),
            NULLIF(TRIM(p.department), ''),
            CASE WHEN si.product_id IS NULL THEN 'Productos Varios' ELSE 'Sin Departamento' END
          ) AS department,
          COALESCE(SUM(si.line_total_gross), 0)::bigint AS total_sales_gross,
          COALESCE(SUM(
            CASE
              WHEN si.item_type = 'AD_HOC' AND si.unit_cost_net_snapshot IS NULL THEN si.line_total_gross
              ELSE ROUND(COALESCE(si.unit_cost_net_snapshot, 0) * 1.19 * si.quantity)
            END
          ), 0)::bigint AS total_cost_gross,
          COALESCE(SUM(si.quantity), 0)::numeric(12, 3) AS units_sold,
          COUNT(DISTINCT s.id)::int AS tickets_count
        FROM sale_items si
        INNER JOIN sales s ON s.id = si.sale_id
        LEFT JOIN products p ON p.id = si.product_id
        WHERE s.store_id = ${store.id}::uuid
          AND s.status = 'completed'
          AND si.item_type IN ('CATALOG', 'AD_HOC')
          AND s.sold_at >= ${rangeStart}
          AND s.sold_at < ${rangeEnd}
        GROUP BY 1
        ORDER BY total_sales_gross DESC
      `),

      db.execute<TopProductRow>(sql`
        SELECT
          si.product_id,
          CASE
            WHEN si.product_id IS NULL THEN MAX(si.product_name_snapshot)
            ELSE COALESCE(MAX(p.name), MAX(si.product_name_snapshot))
          END AS product_name,
          COALESCE(
            NULLIF(TRIM(MAX(p.department)), ''),
            NULLIF(TRIM(MAX(si.department_snapshot)), ''),
            CASE WHEN si.product_id IS NULL THEN 'Productos Varios' ELSE 'Sin Departamento' END
          ) AS department,
          COALESCE(BOOL_OR(p.is_bulk), false) AS is_bulk,
          COALESCE(SUM(si.quantity), 0)::numeric(12, 3) AS units_sold,
          COALESCE(SUM(si.line_total_gross), 0)::bigint AS total_sales_gross,
          COALESCE(SUM(
            CASE
              WHEN si.item_type = 'AD_HOC' AND si.unit_cost_net_snapshot IS NULL THEN si.line_total_gross
              ELSE ROUND(COALESCE(si.unit_cost_net_snapshot, 0) * 1.19 * si.quantity)
            END
          ), 0)::bigint AS total_cost_gross
        FROM sale_items si
        INNER JOIN sales s ON s.id = si.sale_id
        LEFT JOIN products p ON p.id = si.product_id
        WHERE s.store_id = ${store.id}::uuid
          AND s.status = 'completed'
          AND si.item_type IN ('CATALOG', 'AD_HOC')
          AND s.sold_at >= ${rangeStart}
          AND s.sold_at < ${rangeEnd}
        GROUP BY si.product_id, CASE WHEN si.product_id IS NULL THEN LOWER(TRIM(si.product_name_snapshot)) ELSE '' END
        ORDER BY total_sales_gross DESC
        LIMIT 20
      `),

      db.execute<WeekdayRow>(sql`
        SELECT
          EXTRACT(ISODOW FROM (sold_at AT TIME ZONE 'America/Santiago'))::int AS iso_dow,
          COUNT(*)::int AS sales_count,
          COALESCE(SUM(total_amount), 0)::bigint AS total_sales_gross
        FROM sales
        WHERE store_id = ${store.id}::uuid
          AND status = 'completed'
          AND sold_at >= ${rangeStart}
          AND sold_at < ${rangeEnd}
        GROUP BY 1
        ORDER BY 1 ASC
      `),

      db.execute<HourRow>(sql`
        SELECT
          EXTRACT(HOUR FROM (sold_at AT TIME ZONE 'America/Santiago'))::int AS hour_of_day,
          COUNT(*)::int AS sales_count,
          COALESCE(SUM(total_amount), 0)::bigint AS total_sales_gross
        FROM sales
        WHERE store_id = ${store.id}::uuid
          AND status = 'completed'
          AND sold_at >= ${rangeStart}
          AND sold_at < ${rangeEnd}
        GROUP BY 1
        ORDER BY 1 ASC
      `),

      db.execute<CreditPaymentRow>(sql`
        SELECT
          COALESCE(SUM(amount), 0)::bigint AS total_payments,
          COALESCE(SUM(CASE WHEN payment_method = 'cash' THEN amount ELSE 0 END), 0)::bigint AS cash_payments,
          COALESCE(SUM(CASE WHEN payment_method = 'card' THEN amount ELSE 0 END), 0)::bigint AS card_payments
        FROM credit_transactions
        WHERE store_id = ${store.id}::uuid
          AND type = 'payment'
          AND created_at >= ${rangeStart}
          AND created_at < ${rangeEnd}
      `),

      db.execute<DepositReturnRow>(sql`
        SELECT
          COALESCE(SUM(amount), 0)::bigint AS total_amount,
          COALESCE(SUM(quantity), 0)::bigint AS total_units,
          COUNT(*)::int AS returns_count
        FROM cash_movements
        WHERE store_id = ${store.id}::uuid
          AND movement_type = 'deposit_return'
          AND occurred_at >= ${rangeStart}
          AND occurred_at < ${rangeEnd}
      `),
    ]);

    const summary = summaryRes.rows[0];
    const profitRow = profitRes.rows[0];
    const creditPay = creditPayRes.rows[0];
    const depositReturnRow = depositReturnsRes.rows[0];

    const salesCount = Number(summary?.sales_count ?? 0);
    const totalSalesGross = Number(summary?.total_sales_gross ?? 0);
    const totalSalesNet = Number(summary?.total_sales_net ?? 0);
    const merchandiseSalesGross = Number(
      profitRow?.merchandise_sales_gross ?? 0
    );
    const merchandiseCoveredGross = Number(
      profitRow?.merchandise_covered_gross ?? 0
    );
    const totalCostGross = Number(profitRow?.total_cost_gross ?? 0);
    const serviceCommissionTotal = Number(
      profitRow?.service_commission_total ?? 0
    );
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

    const byDepartment = departmentRes.rows.map((r) => {
      const salesGross = Number(r.total_sales_gross);
      const costGross = Number(r.total_cost_gross);
      return {
        department: r.department,
        totalSalesGross: salesGross,
        estimatedProfit: salesGross - costGross,
        unitsSold: Math.round(Number(r.units_sold) * 1000) / 1000,
        ticketsCount: Number(r.tickets_count),
        percentage:
          merchandiseSalesGross > 0
            ? Math.round((salesGross / merchandiseSalesGross) * 1000) / 10
            : 0,
      };
    });

    const topProducts = topProductsRes.rows.map((r) => {
      const salesGross = Number(r.total_sales_gross);
      const costGross = Number(r.total_cost_gross);
      const parsedId = r.product_id === null ? null : Number(r.product_id);
      return {
        productId: parsedId,
        productKey:
          parsedId === null
            ? `common:${r.product_name.trim().toLowerCase()}`
            : `prod:${parsedId}`,
        name: r.product_name,
        department: r.department,
        isBulk: Boolean(r.is_bulk),
        unitsSold: Math.round(Number(r.units_sold) * 1000) / 1000,
        totalSalesGross: salesGross,
        estimatedProfit: salesGross - costGross,
      };
    });

    const weekdayMap = new Map(
      weekdayRes.rows.map((r) => [
        Number(r.iso_dow),
        {
          salesCount: Number(r.sales_count),
          totalSalesGross: Number(r.total_sales_gross),
        },
      ])
    );

    const byWeekday = WEEKDAY_LABELS.map((dayLabel, idx) => {
      const isoDow = idx + 1;
      const entry = weekdayMap.get(isoDow);
      return {
        isoDow,
        dayLabel,
        salesCount: entry?.salesCount ?? 0,
        totalSalesGross: entry?.totalSalesGross ?? 0,
      };
    });

    const hourMap = new Map(
      hourRes.rows.map((r) => [
        Number(r.hour_of_day),
        {
          salesCount: Number(r.sales_count),
          totalSalesGross: Number(r.total_sales_gross),
        },
      ])
    );

    // Mostrar siempre al menos horario comercial 08:00 a 22:00 + cualquier hora adicional con ventas
    const activeHours = Array.from(hourMap.keys());
    const minHour = Math.min(8, ...(activeHours.length > 0 ? activeHours : [8]));
    const maxHour = Math.max(22, ...(activeHours.length > 0 ? activeHours : [22]));

    const byHour: Array<{
      hour: number;
      hourLabel: string;
      salesCount: number;
      totalSalesGross: number;
    }> = [];
    for (let h = minHour; h <= maxHour; h += 1) {
      const entry = hourMap.get(h);
      byHour.push({
        hour: h,
        hourLabel: `${String(h).padStart(2, "0")}:00`,
        salesCount: entry?.salesCount ?? 0,
        totalSalesGross: entry?.totalSalesGross ?? 0,
      });
    }

    return NextResponse.json(
      {
        range: { from: safeFrom, to: safeTo },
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
          cashSalesTotal: Number(summary?.cash_sales_total ?? 0),
          cardSalesTotal: Number(summary?.card_sales_total ?? 0),
          creditSalesTotal: Number(summary?.credit_sales_total ?? 0),
          creditPaymentsTotal: Number(creditPay?.total_payments ?? 0),
          itemsWithoutCost: Number(profitRow?.catalog_without_cost_count ?? 0),
          adHocWithoutCostGross: Number(
            profitRow?.ad_hoc_without_cost_gross ?? 0
          ),
          adHocWithoutCostCount: Number(
            profitRow?.ad_hoc_without_cost_count ?? 0
          ),
          depositSalesGross: Number(profitRow?.deposit_sales_gross ?? 0),
          depositUnitsCount:
            Math.round(Number(profitRow?.deposit_units_count ?? 0) * 1000) /
            1000,
          depositLinesCount: Number(profitRow?.deposit_lines_count ?? 0),
          depositReturnsGross: Number(depositReturnRow?.total_amount ?? 0),
          depositReturnsUnitsCount: Number(depositReturnRow?.total_units ?? 0),
          depositReturnsCount: Number(depositReturnRow?.returns_count ?? 0),
          depositNetBalanceGross:
            Number(profitRow?.deposit_sales_gross ?? 0) -
            Number(depositReturnRow?.total_amount ?? 0),
          serviceSalesGross: Number(profitRow?.service_sales_gross ?? 0),
          serviceCommissionTotal,
          serviceLinesCount: Number(profitRow?.service_lines_count ?? 0),
          totalItemsCount: Number(profitRow?.total_items_count ?? 0),
        },
        byDepartment,
        topProducts,
        byWeekday,
        byHour,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    if (err instanceof StoreAuthError) {
      return NextResponse.json(
        { error: err.message },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (err instanceof FeatureDisabledError) {
      return featureDisabledResponse(err);
    }
    console.error("[GET /api/analytics] Error:", err);
    return NextResponse.json(
      { error: "No fue posible cargar las estadísticas desde Neon." },
      { status: 500 }
    );
  }
}
