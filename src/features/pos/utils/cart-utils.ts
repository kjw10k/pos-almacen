import { getDraftCartStorageKey } from "@/lib/offline/db";
import { normalizeSaleItemType } from "@/lib/sale-item-types";
import { generateUUID } from "@/lib/uuid";
import type { CartLine } from "../types";

export const SOUND_STORAGE_KEY = "pos_scan_sound";
export const MAX_SUGGESTIONS = 8;

export function getCartLineTotal(line: CartLine): number {
  if (
    line.isBulk &&
    typeof line.lineTotalGrossOverride === "number" &&
    line.lineTotalGrossOverride > 0
  ) {
    return line.lineTotalGrossOverride;
  }
  return Math.round(line.unitPriceGross * line.quantity);
}

export function readDraftCartFromStorage(storeId: string): CartLine[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(getDraftCartStorageKey(storeId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    const validLines: CartLine[] = [];
    const seenProductIds = new Set<number>();
    const seenLineKeys = new Set<string>();

    for (const entry of parsed) {
      if (typeof entry !== "object" || entry === null) continue;
      const item = entry as Record<string, unknown>;

      const productId = item.productId;
      const name = item.name;
      const unitPriceGross = item.unitPriceGross;
      const quantity = item.quantity;
      const isCommon = item.isCommon === true || productId === null;
      const isBulk =
        !isCommon && typeof item.isBulk === "boolean" ? item.isBulk : false;
      const unlimitedStock = isCommon
        ? true
        : typeof item.unlimitedStock === "boolean"
          ? item.unlimitedStock
          : false;

      if (typeof name !== "string" || name.trim().length === 0) continue;
      if (
        typeof unitPriceGross !== "number" ||
        !Number.isInteger(unitPriceGross) ||
        unitPriceGross <= 0
      ) {
        continue;
      }
      if (
        typeof quantity !== "number" ||
        !Number.isFinite(quantity) ||
        quantity <= 0
      ) {
        continue;
      }
      if (!isBulk && !Number.isInteger(quantity)) continue;

      const normalizedQty = isBulk
        ? Math.round(quantity * 1000) / 1000
        : quantity;
      if (normalizedQty <= 0) continue;

      if (isCommon) {
        const rawKey =
          typeof item.lineKey === "string" && item.lineKey.trim().length > 0
            ? item.lineKey.trim()
            : `common:${generateUUID()}`;
        if (seenLineKeys.has(rawKey)) continue;
        const itemType = normalizeSaleItemType(item.itemType, null);
        const unitCostNet =
          itemType === "AD_HOC" &&
          typeof item.unitCostNet === "number" &&
          Number.isInteger(item.unitCostNet) &&
          item.unitCostNet >= 0
            ? item.unitCostNet
            : null;
        const unitCommissionAmount =
          itemType === "SERVICE" &&
          typeof item.unitCommissionAmount === "number" &&
          Number.isInteger(item.unitCommissionAmount) &&
          item.unitCommissionAmount >= 0
            ? item.unitCommissionAmount
            : null;
        seenLineKeys.add(rawKey);
        validLines.push({
          lineKey: rawKey,
          productId: null,
          itemType,
          name: name.trim(),
          barcode: null,
          unitPriceGross,
          unitCostNet,
          unitCommissionAmount,
          quantity: normalizedQty,
          isBulk: false,
          unlimitedStock: true,
          isCommon: true,
        });
        continue;
      }

      if (
        typeof productId !== "number" ||
        !Number.isInteger(productId) ||
        productId === 0 ||
        seenProductIds.has(productId)
      ) {
        continue;
      }

      const lineKey = `prod:${productId}`;
      if (seenLineKeys.has(lineKey)) continue;

      const rawOverride = item.lineTotalGrossOverride;
      const lineTotalGrossOverride =
        isBulk &&
        typeof rawOverride === "number" &&
        Number.isInteger(rawOverride) &&
        rawOverride > 0
          ? rawOverride
          : undefined;

      seenProductIds.add(productId);
      seenLineKeys.add(lineKey);
      validLines.push({
        lineKey,
        productId,
        itemType: "CATALOG",
        name,
        barcode: typeof item.barcode === "string" ? item.barcode : null,
        unitPriceGross,
        quantity: normalizedQty,
        isBulk,
        unlimitedStock,
        isCommon: false,
        ...(lineTotalGrossOverride !== undefined
          ? { lineTotalGrossOverride }
          : {}),
      });
    }

    return validLines;
  } catch {
    return [];
  }
}

export function writeDraftCartToStorage(
  storeId: string,
  lines: CartLine[]
): void {
  if (typeof window === "undefined") return;
  try {
    const key = getDraftCartStorageKey(storeId);
    if (lines.length === 0) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, JSON.stringify(lines));
    }
  } catch {
    // Ignorar errores de cuota o almacenamiento no disponible
  }
}

export function formatWeightKg(kg: number): string {
  return kg.toLocaleString("es-CL", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 3,
  });
}

export function normalizeSearch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

let scanAudioCtx: AudioContext | null = null;

/** Pitido corto de confirmación (Web Audio API, sin archivos ni red: funciona offline). */
export function playScanTone(kind: "ok" | "error"): void {
  try {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!Ctor) return;
    scanAudioCtx ??= new Ctor();
    if (scanAudioCtx.state === "suspended") void scanAudioCtx.resume();

    const ctx = scanAudioCtx;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const now = ctx.currentTime;
    const duration = kind === "ok" ? 0.09 : 0.22;

    osc.type = kind === "ok" ? "sine" : "square";
    osc.frequency.value = kind === "ok" ? 1480 : 220;
    gain.gain.setValueAtTime(kind === "ok" ? 0.12 : 0.06, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration);
  } catch {
    // Sin audio disponible: la caja sigue funcionando normalmente
  }
}
