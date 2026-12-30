export const IVA_RATE = 0.19;
export const IVA_PERCENT = 19 as const;

export const CHILEAN_BILLS = [1000, 2000, 5000, 10000, 20000] as const;

export type PaymentMethod = "cash" | "card" | "mixed" | "credit";
export type CardType = "debit" | "credit";
export type PricingMode = "margin" | "fixed_suggested";

export const PRICING_MODE_LABELS: Record<PricingMode, string> = {
  margin: "Por Margen",
  fixed_suggested: "Precio Sugerido Fijo",
};

/**
 * Calcula un precio de venta bruto CLP (con IVA 19%) a partir de un costo neto
 * y un porcentaje de margen objetivo sobre costo, redondeado a múltiplos de $10 CLP
 * (estándar comercial chileno por Ley de Redondeo).
 */
export function calculateSuggestedGrossFromMarginCLP(
  costNet: number,
  marginPercent: number,
  roundToTen = true
): number {
  const safeCost = Number.isFinite(costNet)
    ? Math.max(0, Math.round(costNet))
    : 0;
  const safeMargin = Number.isFinite(marginPercent)
    ? Math.max(0, Math.min(500, marginPercent))
    : 0;
  if (safeCost <= 0) return 0;
  const rawGross = safeCost * (1 + safeMargin / 100) * (1 + IVA_RATE);
  if (!Number.isFinite(rawGross) || rawGross <= 0) return 0;
  if (!roundToTen) {
    return Math.max(1, Math.round(rawGross));
  }
  return Math.max(10, Math.round(rawGross / 10) * 10);
}

/**
 * Redondea un monto entero CLP al múltiplo de $10 más cercano (nunca negativo).
 */
export function roundToTenCLP(amount: number): number {
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  return Math.max(0, Math.round(amount / 10) * 10);
}

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: "Efectivo",
  card: "Tarjeta",
  mixed: "Pago Mixto",
  credit: "Fiado",
};

export const CARD_TYPE_LABELS: Record<CardType, string> = {
  debit: "Débito",
  credit: "Crédito",
};

/**
 * Normaliza medios de pago legados (debit/credit/transfer) al nuevo esquema
 * ('cash' | 'card' | 'mixed') + cardType ('debit' | 'credit' | null).
 */
export function normalizePaymentFields(sale: {
  paymentMethod: string;
  cardType?: CardType | null;
  cashAmount?: number | null;
  cardAmount?: number | null;
  creditAmount?: number | null;
  totalAmount: number;
}): {
  paymentMethod: PaymentMethod;
  cardType: CardType | null;
  cashAmount: number;
  cardAmount: number;
  creditAmount: number;
} {
  const total = Math.max(0, Math.round(sale.totalAmount));
  if (sale.paymentMethod === "credit") {
    return {
      paymentMethod: "credit",
      cardType: null,
      cashAmount: 0,
      cardAmount: 0,
      creditAmount: total,
    };
  }
  if (sale.paymentMethod === "cash") {
    return {
      paymentMethod: "cash",
      cardType: null,
      cashAmount: total,
      cardAmount: 0,
      creditAmount: 0,
    };
  }
  if (sale.paymentMethod === "mixed") {
    const cash = Math.max(0, Math.min(total, Math.round(sale.cashAmount ?? 0)));
    const card =
      typeof sale.cardAmount === "number" && sale.cardAmount >= 0
        ? Math.round(sale.cardAmount)
        : total - cash;
    return {
      paymentMethod: "mixed",
      cardType: sale.cardType === "credit" ? "credit" : "debit",
      cashAmount: cash,
      cardAmount: card,
      creditAmount: 0,
    };
  }
  // 'card' o legados ('debit', 'credit', 'transfer')
  const inferredCardType: CardType =
    sale.cardType === "credit" ? "credit" : "debit";
  return {
    paymentMethod: "card",
    cardType: inferredCardType,
    cashAmount: 0,
    cardAmount: total,
    creditAmount: 0,
  };
}

export function formatPaymentMethodDetail(
  paymentMethod: string,
  cardType?: CardType | null
): string {
  if (paymentMethod === "credit") return "Fiado (Cuenta Cliente)";
  if (paymentMethod === "cash") return "Efectivo";
  if (paymentMethod === "mixed") {
    const ct = cardType === "credit" ? "Crédito" : "Débito";
    return `Mixto (Efectivo + ${ct})`;
  }
  const ct = cardType === "credit" ? "Crédito" : "Débito";
  return `Tarjeta (${ct})`;
}

const clpFormatter = new Intl.NumberFormat("es-CL", {
  style: "currency",
  currency: "CLP",
  maximumFractionDigits: 0,
});

/**
 * Formatea un monto entero en Pesos Chilenos (CLP) sin decimales (ej. $1.990).
 */
export function formatCLP(amount: number): string {
  const safeInt = Number.isFinite(amount) ? Math.round(amount) : 0;
  return clpFormatter.format(safeInt);
}

/**
 * Desglosa un monto bruto CLP (IVA 19% incluido) en Neto + IVA
 * garantizando cuadratura exacta peso a peso: netAmount + taxAmount === totalAmount.
 */
export function breakdownGrossCLP(totalGross: number): {
  netAmount: number;
  taxAmount: number;
  totalAmount: number;
  taxRate: 19;
} {
  const totalAmount = Number.isFinite(totalGross)
    ? Math.max(0, Math.round(totalGross))
    : 0;
  const netAmount = Math.round(totalAmount / (1 + IVA_RATE));
  const taxAmount = totalAmount - netAmount;

  return {
    netAmount,
    taxAmount,
    totalAmount,
    taxRate: IVA_PERCENT,
  };
}

/**
 * Calcula IVA 19% y precio bruto final a partir de un costo/precio neto CLP.
 */
export function calculateGrossFromNetCLP(netAmountInput: number): {
  netAmount: number;
  taxAmount: number;
  grossAmount: number;
} {
  const netAmount = Number.isFinite(netAmountInput)
    ? Math.max(0, Math.round(netAmountInput))
    : 0;
  const taxAmount = Math.round(netAmount * IVA_RATE);
  const grossAmount = netAmount + taxAmount;

  return {
    netAmount,
    taxAmount,
    grossAmount,
  };
}

/**
 * Calcula el margen comercial real en Chile comparando Precio de Venta Neto
 * (descontando IVA 19%) contra Costo Neto de factura proveedor.
 */
export function calculateCommercialMargin(
  costNet: number,
  salePriceGross: number
): {
  saleNet: number;
  saleIva: number;
  profitNet: number;
  marginPercent: number;
} {
  const { netAmount: saleNet, taxAmount: saleIva } =
    breakdownGrossCLP(salePriceGross);
  const safeCost = Math.max(0, Math.round(costNet));
  const profitNet = saleNet - safeCost;
  const marginPercent =
    saleNet > 0 ? Math.round((profitNet / saleNet) * 100) : 0;

  return {
    saleNet,
    saleIva,
    profitNet,
    marginPercent,
  };
}

/**
 * Recargo comercial sobre el COSTO CON IVA (mismo criterio que los botones
 * +25% / +30% / +40%, que aplican `costoNeto × (1 + recargo) × 1,19`).
 *
 *   costoConIva = costoNeto + IVA 19%
 *   ganancia    = precioVentaBruto − costoConIva
 *   recargo %   = ganancia / costoConIva
 */
export function calculateSurchargeOverGrossCost(
  costNet: number,
  salePriceGross: number
): {
  costGross: number;
  profit: number;
  surchargePercent: number;
  hasValidCost: boolean;
} {
  const { grossAmount: costGross } = calculateGrossFromNetCLP(costNet);
  const safeSale = Number.isFinite(salePriceGross)
    ? Math.max(0, Math.round(salePriceGross))
    : 0;
  const profit = safeSale - costGross;
  const hasValidCost = costGross > 0;
  const surchargePercent = hasValidCost
    ? Math.round((profit / costGross) * 100)
    : 0;

  return {
    costGross,
    profit,
    surchargePercent: Number.isFinite(surchargePercent) ? surchargePercent : 0,
    hasValidCost,
  };
}

/**
 * Etiqueta lista para mostrar: "Recargo +30% (Ganancia $357)".
 * Si el costo es $0: "Costo $0 — Ingresa precio manual" (nunca NaN ni Infinity).
 * Si el precio queda bajo el costo: "Recargo -5% (Pérdida $60)".
 */
export function formatSurchargeLabel(
  costNet: number,
  salePriceGross: number
): string {
  const { profit, surchargePercent, hasValidCost } =
    calculateSurchargeOverGrossCost(costNet, salePriceGross);
  if (!hasValidCost) {
    return salePriceGross > 0
      ? "Costo $0 — Precio manual"
      : "Costo $0 — Ingresa precio manual";
  }
  const sign = surchargePercent >= 0 ? "+" : "";
  const noun = profit >= 0 ? "Ganancia" : "Pérdida";
  return `Recargo ${sign}${surchargePercent}% (${noun} ${formatCLP(Math.abs(profit))})`;
}

/**
 * Formatea fecha/hora en zona horaria de Chile (America/Santiago).
 */
export function formatDateTimeCL(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;
  return new Intl.DateTimeFormat("es-CL", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "America/Santiago",
  }).format(date);
}

export function formatTimeCL(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;
  return new Intl.DateTimeFormat("es-CL", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    timeZone: "America/Santiago",
  }).format(date);
}
