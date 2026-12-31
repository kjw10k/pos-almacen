"use client";

import {
  CARD_TYPE_LABELS,
  formatCLP,
  formatDateTimeCL,
  formatPaymentMethodDetail,
  normalizePaymentFields,
  type CardType,
  type PaymentMethod,
} from "./currency";
import type { LocalStoreInfo } from "./offline/db";
import { validateSafeLogoDataUrl } from "./sanitize";

export interface PrintableTicketItem {
  productNameSnapshot: string;
  quantity: number;
  unitPriceGross: number;
  lineTotalGross: number;
  isBulk?: boolean;
}

export interface PrintableTicketSale {
  ticketNumber: string;
  soldAt: string;
  paymentMethod: PaymentMethod;
  cardType?: CardType | null;
  cashAmount?: number;
  cardAmount?: number;
  creditAmount?: number;
  creditCustomerName?: string | null;
  cashReceived: number | null;
  changeGiven: number | null;
  netAmount: number;
  taxAmount: number;
  totalAmount: number;
  mpReceiptIssued?: boolean;
  items: PrintableTicketItem[];
}

export const DEFAULT_STORE_INFO: LocalStoreInfo = {
  id: "default",
  name: process.env.NEXT_PUBLIC_STORE_NAME?.trim() || "Mi Almacén",
  rut: null,
  address: null,
  logoUrl: null,
  primaryColor: "#10b981",
  ticketFooter: "¡Gracias por su compra!",
  ticketWidthMm: 80,
  taxRate: 19,
};

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Construye el HTML autocontenido para impresora térmica de 58mm u 80mm.
 * Siempre incluye la leyenda legal obligatoria:
 * "Comprobante interno - No válido como boleta SII".
 */
export function buildThermalTicketHtml(params: {
  sale: PrintableTicketSale;
  store: LocalStoreInfo;
  widthMm?: 58 | 80;
}): string {
  const { sale, store } = params;
  const widthMm = params.widthMm ?? store.ticketWidthMm ?? 80;
  const contentWidthMm = widthMm === 58 ? 50 : 72;
  const baseFontPx = widthMm === 58 ? 11 : 12;

  const itemsHtml = sale.items
    .map((item) => {
      const name = escapeHtml(item.productNameSnapshot);
      const lineTotal = escapeHtml(formatCLP(item.lineTotalGross));
      const isBulkItem = item.isBulk ?? !Number.isInteger(item.quantity);
      const qtyLabel = isBulkItem
        ? `${item.quantity.toLocaleString("es-CL", { maximumFractionDigits: 3 })} kg`
        : `${item.quantity}x`;
      const unitDetail = isBulkItem
        ? `<div class="item-sub">${item.quantity.toLocaleString("es-CL", { maximumFractionDigits: 3 })} kg × ${escapeHtml(formatCLP(item.unitPriceGross))}/kg</div>`
        : item.quantity > 1
          ? `<div class="item-sub">${item.quantity} x ${escapeHtml(formatCLP(item.unitPriceGross))}</div>`
          : "";

      return `
        <div class="item-row">
          <div class="item-top">
            <span class="item-name">${escapeHtml(qtyLabel)} ${name}</span>
            <span class="item-total">${lineTotal}</span>
          </div>
          ${unitDetail}
        </div>
      `;
    })
    .join("");

  const normPay = normalizePaymentFields(sale);
  const paymentDetailLabel = formatPaymentMethodDetail(
    normPay.paymentMethod,
    normPay.cardType
  );

  const paymentBreakdownHtml =
    normPay.paymentMethod === "cash" && sale.cashReceived !== null
      ? `
        <div class="kv">
          <span>Efectivo recibido</span>
          <span>${escapeHtml(formatCLP(sale.cashReceived))}</span>
        </div>
        <div class="kv bold">
          <span>Vuelto</span>
          <span>${escapeHtml(formatCLP(sale.changeGiven ?? 0))}</span>
        </div>
      `
      : normPay.paymentMethod === "mixed"
        ? `
        <div class="kv">
          <span>Efectivo</span>
          <span>${escapeHtml(formatCLP(normPay.cashAmount))}</span>
        </div>
        <div class="kv bold">
          <span>Tarjeta (${escapeHtml(CARD_TYPE_LABELS[normPay.cardType ?? "debit"])})</span>
          <span>${escapeHtml(formatCLP(normPay.cardAmount))}</span>
        </div>
      `
        : normPay.paymentMethod === "credit"
          ? `
        ${
          sale.creditCustomerName
            ? `<div class="kv"><span>Cliente</span><span class="bold">${escapeHtml(sale.creditCustomerName)}</span></div>`
            : ""
        }
        <div class="kv bold">
          <span>Cargo a Cuenta Fiada</span>
          <span>${escapeHtml(formatCLP(normPay.creditAmount))}</span>
        </div>
      `
          : "";

  const footerText = store.ticketFooter?.trim() || "¡Gracias por su compra!";

  return `<!DOCTYPE html>
<html lang="es-CL">
<head>
  <meta charset="utf-8" />
  <title>Ticket ${escapeHtml(sale.ticketNumber)}</title>
  <style>
    @page {
      size: ${widthMm}mm auto;
      margin: 0;
    }
    * {
      box-sizing: border-box;
    }
    html, body {
      margin: 0;
      padding: 0;
      width: ${widthMm}mm;
      background: #ffffff;
      color: #000000;
      font-family: "Courier New", Courier, ui-monospace, monospace;
      font-size: ${baseFontPx}px;
      line-height: 1.3;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .ticket {
      width: ${contentWidthMm}mm;
      margin: 0 auto;
      padding: 4mm 0 6mm;
    }
    .center { text-align: center; }
    .store-logo {
      display: block;
      margin: 0 auto 5px;
      max-width: ${widthMm === 58 ? "30mm" : "38mm"};
      max-height: 20mm;
      object-fit: contain;
      filter: grayscale(100%) contrast(130%);
    }
    .store-name {
      font-size: ${widthMm === 58 ? 14 : 16}px;
      font-weight: 800;
      text-transform: uppercase;
      margin-bottom: 2px;
      word-break: break-word;
    }
    .meta {
      font-size: ${baseFontPx - 1}px;
      margin-bottom: 1px;
      word-break: break-word;
    }
    .divider {
      border-top: 1px dashed #000000;
      margin: 6px 0;
    }
    .kv {
      display: flex;
      justify-content: space-between;
      gap: 6px;
      font-variant-numeric: tabular-nums;
    }
    .bold { font-weight: 700; }
    .total-row {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      font-size: ${widthMm === 58 ? 14 : 16}px;
      font-weight: 800;
      margin-top: 3px;
      font-variant-numeric: tabular-nums;
    }
    .item-row { margin-bottom: 4px; }
    .item-top {
      display: flex;
      justify-content: space-between;
      gap: 6px;
      align-items: flex-start;
    }
    .item-name {
      flex: 1;
      font-weight: 700;
      word-break: break-word;
    }
    .item-total {
      white-space: nowrap;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
    }
    .item-sub {
      font-size: ${baseFontPx - 1}px;
      padding-left: 10px;
      color: #222222;
    }
    .mp-sii-box {
      border: 1px dashed #000000;
      padding: 4px 5px;
      text-align: center;
      font-weight: 700;
      font-size: ${widthMm === 58 ? 10 : 11}px;
      margin: 8px 0 4px;
    }
    .notice-box {
      border: 1px solid #000000;
      padding: 4px 5px;
      text-align: center;
      font-weight: 800;
      font-size: ${widthMm === 58 ? 10 : 11}px;
      margin: 8px 0 6px;
      text-transform: uppercase;
    }
    .footer-msg {
      text-align: center;
      font-size: ${baseFontPx}px;
      margin-top: 4px;
      white-space: pre-wrap;
      word-break: break-word;
    }
  </style>
</head>
<body>
  <div class="ticket">
    <div class="center">
      ${store.logoUrl && validateSafeLogoDataUrl(store.logoUrl).ok ? `<img src="${escapeHtml(store.logoUrl)}" alt="" class="store-logo" />` : ""}
      <div class="store-name">${escapeHtml(store.name)}</div>
      ${store.rut ? `<div class="meta">RUT: ${escapeHtml(store.rut)}</div>` : ""}
      ${store.address ? `<div class="meta">${escapeHtml(store.address)}</div>` : ""}
    </div>

    <div class="divider"></div>

    <div class="kv">
      <span>Comprobante</span>
      <span class="bold">${escapeHtml(sale.ticketNumber)}</span>
    </div>
    <div class="kv">
      <span>Fecha</span>
      <span>${escapeHtml(formatDateTimeCL(sale.soldAt))}</span>
    </div>
    <div class="kv">
      <span>Pago</span>
      <span>${escapeHtml(paymentDetailLabel)}</span>
    </div>

    <div class="divider"></div>

    ${itemsHtml}

    <div class="divider"></div>

    <div class="kv">
      <span>Monto Neto</span>
      <span>${escapeHtml(formatCLP(sale.netAmount))}</span>
    </div>
    <div class="kv">
      <span>IVA (19%)</span>
      <span>${escapeHtml(formatCLP(sale.taxAmount))}</span>
    </div>
    <div class="total-row">
      <span>TOTAL</span>
      <span>${escapeHtml(formatCLP(sale.totalAmount))}</span>
    </div>

    ${paymentBreakdownHtml ? `<div class="divider"></div>${paymentBreakdownHtml}` : ""}

    ${
      sale.mpReceiptIssued
        ? `<div class="mp-sii-box">Boleta SII emitida en terminal Mercado Pago</div>`
        : ""
    }

    <div class="notice-box">
      Comprobante interno - No válido como boleta SII
    </div>

    <div class="footer-msg">${escapeHtml(footerText)}</div>
  </div>
</body>
</html>`;
}

/**
 * Imprime el ticket térmico sin abrir ventanas emergentes bloqueables,
 * usando un iframe oculto dedicado (funciona 100% offline y en PWA).
 */
export function printThermalTicket(params: {
  sale: PrintableTicketSale;
  store: LocalStoreInfo;
  widthMm?: 58 | 80;
}): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;

  const html = buildThermalTicketHtml(params);
  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  iframe.setAttribute("aria-hidden", "true");

  document.body.appendChild(iframe);

  const cleanup = () => {
    setTimeout(() => {
      if (iframe.parentNode) {
        iframe.parentNode.removeChild(iframe);
      }
    }, 1000);
  };

  const doc = iframe.contentDocument ?? iframe.contentWindow?.document;
  if (!doc || !iframe.contentWindow) {
    cleanup();
    return;
  }

  doc.open();
  doc.write(html);
  doc.close();

  const triggerPrint = () => {
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } finally {
      cleanup();
    }
  };

  // Pequeño respiro para que el layout de impresión termine de calcular estilos
  setTimeout(triggerPrint, 120);
}
