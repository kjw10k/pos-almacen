"use client";

import {
  AlertTriangle,
  ArrowDownCircle,
  ArrowRight,
  ArrowUpCircle,
  CheckCircle2,
  EyeOff,
  FileSpreadsheet,
  FileUp,
  Layers,
  Loader2,
  RefreshCw,
  Sparkles,
  Trash2,
  WifiOff,
  X,
  Zap,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from "react";
import {
  bulkUpdatePricesAction,
  importCatalogProductsAction,
  setFamilyPriceAlertIgnoredAction,
} from "@/actions/inventory";
import type { PreparedImportMatchResult } from "@/app/api/products/prepare-import/route";
import { breakdownGrossCLP, formatCLP } from "@/lib/currency";
import {
  buildEleventaDedupKey,
  cleanAndDeduplicateEleventaRows,
  classifyEleventaProduct,
  type RawEleventaRow,
} from "@/lib/eleventa-import-rules";
import {
  detectFamilyPriceMismatches,
  enforceStrictFamilyGroup,
  normalizeFamilyKey,
  normalizeLiquidBareSizeInName,
} from "@/lib/family-pricing";
import {
  importCatalogProductsOffline,
  type LocalProduct,
} from "@/lib/offline/db";
import { pullCatalogDelta } from "@/lib/offline/sync-engine";
import {
  areVariantsCompatible,
  computeTokenSimilarity,
  computeTrigramSimilarity,
} from "@/lib/product-matching";
import { generateUUID } from "@/lib/uuid";

interface ImportCatalogModalProps {
  open: boolean;
  existingProducts: LocalProduct[];
  isOnline: boolean;
  isEffectivelyOffline: boolean;
  aiEnabled: boolean;
  familyPriceAlertsEnabled: boolean;
  defaultTargetMarginPercent?: number;
  onClose: () => void;
  onImported: (summary: {
    createdCount: number;
    updatedCount: number;
    skippedCount: number;
    savedOffline?: boolean;
  }) => void;
}

type ImportStep = "upload" | "map" | "analyzing" | "review" | "done";
type DuplicatePolicy = "update_add_stock" | "update_info" | "skip";

interface ColumnMapping {
  barcode: string;
  name: string;
  department: string;
  costNet: string;
  salePriceGross: string;
  stock: string;
}

interface ParsedImportRow {
  rowId: string;
  included: boolean;
  barcode: string;
  originalName: string;
  finalName: string;
  department: string;
  familyGroup: string;
  aiChanged: boolean;
  costNet: number;
  salePriceGross: number;
  stock: number;
  unlimitedStock: boolean;
  isBulk: boolean;
  ignorePriceAlert: boolean;
  mergedFromNames: string[];
  action: "update_existing" | "create_new";
  matchReason: "barcode" | "name_similarity" | "none";
  matchConfidence: number;
  matchedProduct: PreparedImportMatchResult["matchedProduct"];
}

interface FamilyPreviewItem {
  id: string;
  rowId?: string;
  name: string;
  familyGroup: string;
  salePriceGross: number;
  ignorePriceAlert?: boolean;
  source: "csv" | "catalog";
  catalogProductId?: number;
}

const MAX_IMPORT_ROWS = 5000;
const AI_BATCH_SIZE = 300;
const AI_CONCURRENCY = 2;
const REVIEW_PAGE_STEP = 200;

function tokenizeForIndex(value: string): string[] {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter((t) => t.length >= 2);
}

function normalizeHeader(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Parsea números provenientes de Excel/CSV chilenos y exportaciones de eleventa:
 * soporta "$1.990", "1,990.50", "1.990,00", "1500", etc. y devuelve entero CLP >= 0.
 */
function parseSpreadsheetInteger(raw: unknown): number {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? Math.max(0, Math.round(raw)) : 0;
  }
  const str = String(raw ?? "")
    .replace(/[^\d.,-]/g, "")
    .trim();
  if (!str) return 0;

  const lastDot = str.lastIndexOf(".");
  const lastComma = str.lastIndexOf(",");

  let normalized = str;
  if (lastDot !== -1 && lastComma !== -1) {
    if (lastComma > lastDot) {
      normalized = str.replace(/\./g, "").replace(",", ".");
    } else {
      normalized = str.replace(/,/g, "");
    }
  } else if (lastComma !== -1) {
    const decimals = str.length - lastComma - 1;
    normalized = decimals === 3 ? str.replace(/,/g, "") : str.replace(",", ".");
  } else if (lastDot !== -1) {
    const decimals = str.length - lastDot - 1;
    normalized = decimals === 3 ? str.replace(/\./g, "") : str;
  }

  const parsed = Number.parseFloat(normalized);
  return Number.isFinite(parsed) ? Math.max(0, Math.round(parsed)) : 0;
}

function autoDetectMapping(headers: string[]): ColumnMapping {
  const findCol = (patterns: string[]): string => {
    for (const pattern of patterns) {
      const exact = headers.find((h) => normalizeHeader(h) === pattern);
      if (exact) return exact;
    }
    for (const pattern of patterns) {
      const partial = headers.find((h) => normalizeHeader(h).includes(pattern));
      if (partial) return partial;
    }
    return "";
  };

  return {
    barcode: findCol([
      "codigo de barras",
      "codigo barras",
      "codigo",
      "barcode",
      "ean",
      "sku",
      "clave",
    ]),
    name: findCol([
      "descripcion",
      "nombre",
      "producto",
      "articulo",
      "name",
      "description",
    ]),
    department: findCol([
      "departamento",
      "depto",
      "categoria",
      "rubro",
      "seccion",
      "department",
      "category",
    ]),
    costNet: findCol([
      "costo neto",
      "precio costo",
      "p costo",
      "costo",
      "compra",
      "cost",
    ]),
    salePriceGross: findCol([
      "precio venta",
      "p venta",
      "precio publico",
      "p publico",
      "precio",
      "venta",
      "price",
    ]),
    stock: findCol([
      "existencia",
      "existencias",
      "inventario",
      "stock",
      "cantidad",
      "qty",
    ]),
  };
}

export function ImportCatalogModal({
  open,
  existingProducts,
  isOnline,
  isEffectivelyOffline,
  aiEnabled,
  familyPriceAlertsEnabled,
  defaultTargetMarginPercent = 30,
  onClose,
  onImported,
}: ImportCatalogModalProps) {
  const offlineMode = isEffectivelyOffline || !isOnline;
  const canUseAi = aiEnabled && !offlineMode;

  const [step, setStep] = useState<ImportStep>("upload");
  const [error, setError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  // Archivo leído
  const [fileName, setFileName] = useState("");
  const [headers, setHeaders] = useState<string[]>([]);
  const [rawRecords, setRawRecords] = useState<Array<Record<string, unknown>>>(
    []
  );
  const [mapping, setMapping] = useState<ColumnMapping>({
    barcode: "",
    name: "",
    department: "",
    costNet: "",
    salePriceGross: "",
    stock: "",
  });
  const [costsIncludeIva, setCostsIncludeIva] = useState(false);

  // Progreso de IA en paralelo (2 workers x lotes de 300 = ~6 peticiones para 1.660 filas)
  const [analysisProgress, setAnalysisProgress] = useState({
    done: 0,
    total: 0,
    batchesDone: 0,
    batchesTotal: 0,
    modelUsed: "gemini-3.5-flash-lite",
  });
  const [usedAiInReview, setUsedAiInReview] = useState(true);

  // Revisión (con paginación y filtro para 1.600-5.000 filas fluidas)
  const [rows, setRows] = useState<ParsedImportRow[]>([]);
  const [reviewSearch, setReviewSearch] = useState("");
  const [reviewVisibleLimit, setReviewVisibleLimit] = useState(REVIEW_PAGE_STEP);
  const [cleanupStats, setCleanupStats] = useState<{
    discardedJunkCount: number;
    discardedJunkSamples: string[];
    mergedDuplicatesCount: number;
  }>({
    discardedJunkCount: 0,
    discardedJunkSamples: [],
    mergedDuplicatesCount: 0,
  });
  const [duplicatePolicy, setDuplicatePolicy] =
    useState<DuplicatePolicy>("update_add_stock");
  const [familyManualPrices, setFamilyManualPrices] = useState<
    Record<string, string>
  >({});
  const [levelingCatalogFamily, setLevelingCatalogFamily] = useState<
    string | null
  >(null);
  const [leveledNotice, setLeveledNotice] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<{
    createdCount: number;
    updatedCount: number;
    skippedCount: number;
    savedOffline?: boolean;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const resetAll = useCallback(() => {
    setStep("upload");
    setError(null);
    setIsDragging(false);
    setFileName("");
    setHeaders([]);
    setRawRecords([]);
    setMapping({
      barcode: "",
      name: "",
      department: "",
      costNet: "",
      salePriceGross: "",
      stock: "",
    });
    setCostsIncludeIva(false);
    setAnalysisProgress({
      done: 0,
      total: 0,
      batchesDone: 0,
      batchesTotal: 0,
      modelUsed: "gemini-3.5-flash-lite",
    });
    setUsedAiInReview(true);
    setRows([]);
    setReviewSearch("");
    setReviewVisibleLimit(REVIEW_PAGE_STEP);
    setCleanupStats({
      discardedJunkCount: 0,
      discardedJunkSamples: [],
      mergedDuplicatesCount: 0,
    });
    setDuplicatePolicy("update_add_stock");
    setFamilyManualPrices({});
    setLevelingCatalogFamily(null);
    setLeveledNotice(null);
    setImporting(false);
    setImportResult(null);
  }, []);

  useEffect(() => {
    if (!open) {
      resetAll();
    }
  }, [open, resetAll]);

  const parseFile = useCallback(async (file: File) => {
    setError(null);
    try {
      const XLSX = await import("xlsx");
      const buffer = await file.arrayBuffer();
      const workbook = XLSX.read(buffer, { type: "array" });
      const firstSheetName = workbook.SheetNames[0];
      if (!firstSheetName) {
        throw new Error("El archivo no contiene hojas válidas.");
      }

      const sheet = workbook.Sheets[firstSheetName];
      const jsonRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(
        sheet,
        { defval: "" }
      );

      if (jsonRows.length === 0) {
        throw new Error(
          "No se encontraron filas de datos en la primera hoja del archivo."
        );
      }

      const detectedHeaders = Object.keys(jsonRows[0]).filter(
        (k) => k.trim().length > 0
      );
      if (detectedHeaders.length === 0) {
        throw new Error(
          "No se detectaron encabezados de columnas. Asegúrate de que la fila 1 contenga los títulos."
        );
      }

      setFileName(file.name);
      setHeaders(detectedHeaders);
      setRawRecords(jsonRows.slice(0, MAX_IMPORT_ROWS));
      setMapping(autoDetectMapping(detectedHeaders));
      setStep("map");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "No fue posible leer el archivo Excel o CSV."
      );
    }
  }, []);

  function handleFileInput(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) void parseFile(file);
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void parseFile(file);
  }

  function extractAndCleanBaseRows() {
    if (!mapping.name) {
      setError(
        "Debes seleccionar la columna que corresponde al Nombre del producto."
      );
      return null;
    }

    const rawBaseRows: RawEleventaRow[] = [];

    for (let i = 0; i < rawRecords.length; i++) {
      const rec = rawRecords[i];
      const rawName = String(rec[mapping.name] ?? "").trim();
      if (!rawName) continue;

      const rawBarcode = mapping.barcode
        ? String(rec[mapping.barcode] ?? "").trim()
        : "";
      const rawDepartment = mapping.department
        ? String(rec[mapping.department] ?? "").trim().slice(0, 80)
        : "";
      const rawCost = mapping.costNet
        ? parseSpreadsheetInteger(rec[mapping.costNet])
        : 0;
      const costNet = costsIncludeIva
        ? breakdownGrossCLP(rawCost).netAmount
        : rawCost;
      const salePriceGross = mapping.salePriceGross
        ? parseSpreadsheetInteger(rec[mapping.salePriceGross])
        : 0;
      const stock = mapping.stock
        ? parseSpreadsheetInteger(rec[mapping.stock])
        : 0;

      rawBaseRows.push({
        rowId: `imp-${i}-${generateUUID().slice(0, 6)}`,
        barcode: rawBarcode,
        originalName: rawName.slice(0, 160),
        department: rawDepartment,
        costNet,
        salePriceGross,
        stock,
      });
    }

    // Limpieza automática eleventa: descarta basura (150250, 150280, TRASLADO),
    // unifica duplicados dejando el precio mayor y clasifica perecibles por kilo / unidad.
    const cleanup = cleanAndDeduplicateEleventaRows(rawBaseRows);
    if (cleanup.cleanedRows.length === 0) {
      setError(
        cleanup.discardedJunkCount > 0
          ? `Se descartaron ${cleanup.discardedJunkCount} filas basura (ej. TRASLADO / 150250 / 150280) y no quedaron productos válidos.`
          : "No se encontraron productos con nombre válido en las filas."
      );
      return null;
    }

    return cleanup;
  }

  function finalizeReviewFromBaseRows(
    cleanup: ReturnType<typeof cleanAndDeduplicateEleventaRows>,
    aiByIdx: Map<number, { cleanName: string; familyGroup: string | null }>,
    usedAi: boolean
  ) {
    const baseRows = cleanup.cleanedRows;

    // Cruce instantáneo en memoria contra el catálogo local de la tienda (O(1) barcode + índice de tokens)
    const activeExisting = existingProducts.filter((p) => p.isActive);
    const existingByBarcode = new Map<string, LocalProduct>();
    const tokenIndex = new Map<string, LocalProduct[]>();

    for (const prod of activeExisting) {
      if (prod.barcode && prod.barcode.trim()) {
        existingByBarcode.set(prod.barcode.trim(), prod);
      }
      const tokens = new Set(tokenizeForIndex(prod.name));
      for (const tok of tokens) {
        const list = tokenIndex.get(tok);
        if (list) list.push(prod);
        else tokenIndex.set(tok, [prod]);
      }
    }

    const globalClaimedIds = new Set<number>();
    let postAiMergedCount = 0;
    const mergedByCanonical = new Map<string, ParsedImportRow>();
    const orderedFinalKeys: string[] = [];

    for (let i = 0; i < baseRows.length; i += 1) {
      const base = baseRows[i];
      const ai = aiByIdx.get(i);
      const finalName = normalizeLiquidBareSizeInName(
        ai?.cleanName ?? base.originalName
      );
      const familyGroup =
        enforceStrictFamilyGroup(finalName, ai?.familyGroup) ?? "";
      const postClass = base.classification.unlimitedStock
        ? base.classification
        : classifyEleventaProduct(finalName);
      const unlimitedStock = postClass.unlimitedStock;
      const isBulk = postClass.isBulk;

      let matchedProduct: PreparedImportMatchResult["matchedProduct"] = null;
      let matchReason: "barcode" | "name_similarity" | "none" = "none";
      let matchConfidence = 0;

      // 1° Prioridad: código de barras exacto
      const cleanBarcode = base.barcode.trim();
      if (cleanBarcode.length > 0) {
        const exact = existingByBarcode.get(cleanBarcode);
        if (exact && !globalClaimedIds.has(exact.id)) {
          matchedProduct = {
            id: exact.id,
            name: exact.name,
            barcode: exact.barcode,
            familyGroup: exact.familyGroup ?? null,
            costNet: exact.costNet,
            salePriceGross: exact.salePriceGross,
            stock: exact.stock,
          };
          matchReason = "barcode";
          matchConfidence = 1;
          globalClaimedIds.add(exact.id);
        }
      }

      // 2° Prioridad: similitud difusa en memoria (trigramas + tokens + guardia de variante/tamaño)
      if (!matchedProduct && activeExisting.length > 0) {
        const queryTokens = new Set([
          ...tokenizeForIndex(finalName),
          ...tokenizeForIndex(base.originalName),
        ]);
        const candidates = new Map<number, LocalProduct>();
        for (const tok of queryTokens) {
          const hits = tokenIndex.get(tok);
          if (!hits) continue;
          for (const cand of hits) {
            if (!globalClaimedIds.has(cand.id)) {
              candidates.set(cand.id, cand);
            }
          }
        }

        let bestCand: LocalProduct | null = null;
        let bestScore = 0;
        for (const cand of candidates.values()) {
          if (!areVariantsCompatible(finalName, cand.name)) continue;
          const triScore = Math.max(
            computeTrigramSimilarity(finalName, cand.name),
            computeTrigramSimilarity(base.originalName, cand.name)
          );
          const tokScore = Math.max(
            computeTokenSimilarity(finalName, cand.name),
            computeTokenSimilarity(base.originalName, cand.name)
          );
          if (triScore >= 0.52 || tokScore >= 0.75) {
            const combined = Math.max(triScore, triScore * 0.5 + tokScore * 0.5);
            if (combined > bestScore) {
              bestScore = combined;
              bestCand = cand;
            }
          }
        }

        if (bestCand) {
          matchedProduct = {
            id: bestCand.id,
            name: bestCand.name,
            barcode: bestCand.barcode,
            familyGroup: bestCand.familyGroup ?? null,
            costNet: bestCand.costNet,
            salePriceGross: bestCand.salePriceGross,
            stock: bestCand.stock,
          };
          matchReason = "name_similarity";
          matchConfidence = Math.round(bestScore * 100) / 100;
          globalClaimedIds.add(bestCand.id);
        }
      }

      const candidateRow: ParsedImportRow = {
        rowId: base.rowId,
        included: true,
        barcode: cleanBarcode || matchedProduct?.barcode || "",
        originalName: base.originalName,
        finalName,
        department: base.department ?? "",
        familyGroup,
        aiChanged: finalName.trim() !== base.originalName.trim(),
        costNet: base.costNet,
        salePriceGross: base.salePriceGross,
        stock: unlimitedStock ? 0 : base.stock,
        unlimitedStock,
        isBulk,
        ignorePriceAlert: false,
        mergedFromNames: base.mergedFromNames,
        action: matchedProduct ? "update_existing" : "create_new",
        matchReason,
        matchConfidence,
        matchedProduct,
      };

      const postKey = buildEleventaDedupKey(finalName, candidateRow.barcode, {
        unlimitedStock,
        isBulk,
        categoryLabel: unlimitedStock
          ? isBulk
            ? "granel_kilo"
            : "perecible_unidad"
          : "regular",
      });

      const existing = mergedByCanonical.get(postKey);
      if (!existing) {
        mergedByCanonical.set(postKey, candidateRow);
        orderedFinalKeys.push(postKey);
      } else {
        postAiMergedCount += 1;
        const keepHigherPrice = Math.max(
          existing.salePriceGross,
          candidateRow.salePriceGross
        );
        mergedByCanonical.set(postKey, {
          ...existing,
          salePriceGross: keepHigherPrice,
          costNet: Math.max(existing.costNet, candidateRow.costNet),
          stock: existing.unlimitedStock
            ? 0
            : Math.max(existing.stock, candidateRow.stock),
          mergedFromNames: [
            ...existing.mergedFromNames,
            `${candidateRow.originalName} (${formatCLP(candidateRow.salePriceGross)})`,
            ...candidateRow.mergedFromNames,
          ],
        });
      }
    }

    const preparedRows = orderedFinalKeys.map((k) => mergedByCanonical.get(k)!);

    setCleanupStats({
      discardedJunkCount: cleanup.discardedJunkCount,
      discardedJunkSamples: cleanup.discardedJunkSamples,
      mergedDuplicatesCount: cleanup.mergedDuplicatesCount + postAiMergedCount,
    });
    setUsedAiInReview(usedAi);
    setRows(preparedRows);
    setReviewSearch("");
    setReviewVisibleLimit(REVIEW_PAGE_STEP);
    setLeveledNotice(null);
    setStep("review");
  }

  /**
   * Opción rápida de respaldo SIN IA: mantiene los nombres actuales del CSV,
   * aplica limpieza eleventa (descarte basura, duplicados por precio mayor,
   * clasificación perecibles) y cruza al instante contra tu catálogo local.
   */
  function handlePrepareWithoutAi() {
    setError(null);
    const cleanup = extractAndCleanBaseRows();
    if (!cleanup) return;
    finalizeReviewFromBaseRows(cleanup, new Map(), false);
  }

  /**
   * Paso con IA en lotes de 300 productos (concurrencia de 2 workers en paralelo =
   * solo ~6 peticiones para 1.660 filas) + cruce instantáneo en cliente.
   */
  async function handleMandatoryPrepareAndMatch() {
    setError(null);
    const cleanup = extractAndCleanBaseRows();
    if (!cleanup) return;
    const baseRows = cleanup.cleanedRows;

    const chunks: Array<{
      items: Array<{ idx: number; rawName: string }>;
    }> = [];
    for (let start = 0; start < baseRows.length; start += AI_BATCH_SIZE) {
      const slice = baseRows.slice(start, start + AI_BATCH_SIZE);
      chunks.push({
        items: slice.map((r, offset) => ({
          idx: start + offset,
          rawName: r.originalName,
        })),
      });
    }

    setStep("analyzing");
    setAnalysisProgress({
      done: 0,
      total: baseRows.length,
      batchesDone: 0,
      batchesTotal: chunks.length,
      modelUsed: "gemini-3.5-flash-lite",
    });

    try {
      const aiByIdx = new Map<
        number,
        { cleanName: string; familyGroup: string | null }
      >();
      let lastModelUsed = "gemini-3.5-flash-lite";
      let nextChunkCursor = 0;
      let doneItemsCount = 0;
      let doneBatchesCount = 0;

      // Pool de 2 workers en paralelo enviando lotes de 300 ítems (solo ~6 peticiones para 1.660 filas)
      async function runBatchWorker() {
        while (true) {
          const chunkIndex = nextChunkCursor;
          nextChunkCursor += 1;
          if (chunkIndex >= chunks.length) break;

          const chunk = chunks[chunkIndex];
          const res = await fetch("/api/inventory/import-ai", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ items: chunk.items }),
          });

          const data = (await res.json().catch(() => null)) as
            | {
                items: Array<{
                  idx: number;
                  cleanName: string;
                  familyGroup: string | null;
                }>;
                modelUsed: string;
              }
            | { error?: string }
            | null;

          if (!res.ok || !data || !("items" in data)) {
            throw new Error(
              (data && "error" in data && data.error) ||
                "No fue posible estandarizar el lote con Gemini."
            );
          }

          lastModelUsed = data.modelUsed;
          for (const item of data.items) {
            aiByIdx.set(item.idx, {
              cleanName: item.cleanName,
              familyGroup: item.familyGroup,
            });
          }

          doneItemsCount += chunk.items.length;
          doneBatchesCount += 1;
          setAnalysisProgress({
            done: Math.min(doneItemsCount, baseRows.length),
            total: baseRows.length,
            batchesDone: doneBatchesCount,
            batchesTotal: chunks.length,
            modelUsed: lastModelUsed,
          });
        }
      }

      const workerCount = Math.min(AI_CONCURRENCY, chunks.length);
      await Promise.all(
        Array.from({ length: workerCount }, () => runBatchWorker())
      );

      finalizeReviewFromBaseRows(cleanup, aiByIdx, true);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Error analizando y cruzando el archivo con Gemini."
      );
      setStep("map");
    }
  }

  // Detectar precios desfasados dentro de una misma family_group (CSV + hermanos existentes en catálogo)
  const importFamilyMismatches = useMemo(() => {
    const includedRows = rows.filter(
      (r) => r.included && r.familyGroup.trim().length > 0
    );
    const activeCsvFamilies = new Set(
      includedRows.map((r) => normalizeFamilyKey(r.familyGroup))
    );
    const updatedCatalogIds = new Set(
      includedRows
        .filter((r) => r.action === "update_existing" && r.matchedProduct)
        .map((r) => r.matchedProduct!.id)
    );

    const combinedItems: FamilyPreviewItem[] = includedRows.map((r) => ({
      id: `csv:${r.rowId}`,
      rowId: r.rowId,
      name: r.finalName,
      familyGroup: r.familyGroup,
      salePriceGross: r.salePriceGross,
      ignorePriceAlert: r.ignorePriceAlert,
      source: "csv",
    }));

    // Incluir variantes hermanas del catálogo actual que compartan family_group con el CSV
    for (const prod of existingProducts) {
      if (!prod.isActive || !prod.familyGroup) continue;
      if (updatedCatalogIds.has(prod.id)) continue;
      const key = normalizeFamilyKey(prod.familyGroup);
      if (activeCsvFamilies.has(key)) {
        combinedItems.push({
          id: `cat:${prod.id}`,
          name: prod.name,
          familyGroup: prod.familyGroup,
          salePriceGross: prod.salePriceGross,
          ignorePriceAlert: Boolean(prod.ignorePriceAlert),
          source: "catalog",
          catalogProductId: prod.id,
        });
      }
    }

    return detectFamilyPriceMismatches(combinedItems);
  }, [rows, existingProducts]);

  async function ignoreImportFamilyAlert(
    familyKey: string,
    familyName: string,
    csvRowIds: string[],
    catalogSiblingIds: number[]
  ) {
    const rowIdSet = new Set(csvRowIds);
    setRows((prev) =>
      prev.map((row) =>
        rowIdSet.has(row.rowId) ||
        normalizeFamilyKey(row.familyGroup) === familyKey
          ? { ...row, ignorePriceAlert: true }
          : row
      )
    );

    if (!offlineMode && catalogSiblingIds.length > 0) {
      setLevelingCatalogFamily(familyKey);
      try {
        const res = await setFamilyPriceAlertIgnoredAction({
          productIds: catalogSiblingIds,
          ignore: true,
        });
        if (res.ok) {
          await pullCatalogDelta();
        }
      } finally {
        setLevelingCatalogFamily(null);
      }
    }

    setLeveledNotice(
      `Alerta ignorada para "${familyName}" (no se volverá a avisar en Inventario).`
    );
  }

  async function levelFamilyPrice(
    familyKey: string,
    familyName: string,
    targetPrice: number,
    catalogSiblingIds: number[]
  ) {
    if (targetPrice <= 0) return;

    // 1. Nivelar filas del CSV en la vista previa
    setRows((prev) =>
      prev.map((row) =>
        row.included && normalizeFamilyKey(row.familyGroup) === familyKey
          ? { ...row, salePriceGross: targetPrice }
          : row
      )
    );

    // 2. Si existen hermanos en catálogo con precio distinto y hay conexión, nivelarlos en Neon también
    if (!offlineMode && catalogSiblingIds.length > 0) {
      setLevelingCatalogFamily(familyKey);
      try {
        const res = await bulkUpdatePricesAction({
          mode: "set_exact",
          productIds: catalogSiblingIds,
          exactPriceGross: targetPrice,
        });
        if (res.ok) {
          await pullCatalogDelta();
        }
      } finally {
        setLevelingCatalogFamily(null);
      }
    }

    setLeveledNotice(
      `Familia "${familyName}" nivelada a ${formatCLP(targetPrice)}.`
    );
  }

  async function levelAllFamiliesToHighest() {
    if (importFamilyMismatches.length === 0) return;

    const maxByKey = new Map(
      importFamilyMismatches.map((m) => [m.familyKey, m.maxPrice])
    );

    // 1. Nivelar todas las filas del CSV en vista previa
    setRows((prev) =>
      prev.map((row) => {
        if (!row.included) return row;
        const maxPrice = maxByKey.get(normalizeFamilyKey(row.familyGroup));
        return maxPrice !== undefined
          ? { ...row, salePriceGross: maxPrice }
          : row;
      })
    );

    // 2. Nivelar hermanos del catálogo que estuvieran desfasados (solo si hay internet)
    if (offlineMode) {
      setLeveledNotice(
        `Todas las familias del archivo (${importFamilyMismatches.length}) fueron niveladas al precio más alto.`
      );
      return;
    }

    setLevelingCatalogFamily("__all__");
    try {
      for (const m of importFamilyMismatches) {
        const siblingIds = m.items
          .filter(
            (it) =>
              it.source === "catalog" &&
              it.catalogProductId !== undefined &&
              it.salePriceGross !== m.maxPrice
          )
          .map((it) => it.catalogProductId!);

        if (siblingIds.length > 0) {
          await bulkUpdatePricesAction({
            mode: "set_exact",
            productIds: siblingIds,
            exactPriceGross: m.maxPrice,
          });
        }
      }
      await pullCatalogDelta();
      setLeveledNotice(
        `Todas las familias (${importFamilyMismatches.length}) fueron niveladas al precio más alto.`
      );
    } finally {
      setLevelingCatalogFamily(null);
    }
  }

  async function handleConfirmImport() {
    setError(null);
    const included = rows.filter((r) => r.included);
    if (included.length === 0) {
      setError("Selecciona al menos 1 producto para importar.");
      return;
    }

    const invalidPriceRow = included.find(
      (r) => !Number.isFinite(r.salePriceGross) || Math.round(r.salePriceGross) < 1
    );
    if (invalidPriceRow) {
      setError(
        `El producto "${invalidPriceRow.finalName || invalidPriceRow.originalName}" tiene precio $0. Ingresa un precio de venta válido (al menos $1 CLP) o desmárcalo antes de importar.`
      );
      return;
    }

    const mappedRows = included.map((r) => ({
      action: r.action,
      matchedProductId:
        r.action === "update_existing" && r.matchedProduct
          ? r.matchedProduct.id
          : null,
      barcode: r.barcode.trim() || null,
      name: r.finalName.trim() || r.originalName.trim(),
      department: r.department.trim() || null,
      familyGroup: r.familyGroup.trim() || null,
      costNet: r.costNet,
      salePriceGross: r.salePriceGross,
      stock: r.unlimitedStock ? 0 : r.stock,
      minStock: r.unlimitedStock ? 0 : 5,
      unlimitedStock: r.unlimitedStock,
      isBulk: r.isBulk,
      ignorePriceAlert: r.ignorePriceAlert,
      pricingMode: "margin" as const,
      targetMarginPercent: defaultTargetMarginPercent,
    }));

    setImporting(true);
    try {
      if (offlineMode) {
        const offlineRes = await importCatalogProductsOffline({
          duplicatePolicy,
          rows: mappedRows,
        });
        const summary = {
          createdCount: offlineRes.createdCount,
          updatedCount: offlineRes.updatedCount,
          skippedCount: offlineRes.skippedCount,
          savedOffline: true,
        };
        setImportResult(summary);
        setStep("done");
        onImported(summary);
        return;
      }

      const res = await importCatalogProductsAction({
        duplicatePolicy,
        rows: mappedRows,
      });

      if (!res.ok || !res.data) {
        setError(res.error ?? "No se pudo completar la importación.");
        return;
      }

      await pullCatalogDelta();
      const summary = { ...res.data, savedOffline: false };
      setImportResult(summary);
      setStep("done");
      onImported(summary);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "No se pudo completar la importación del catálogo."
      );
    } finally {
      setImporting(false);
    }
  }

  const summaryCounts = useMemo(() => {
    const included = rows.filter((r) => r.included);
    const updates = included.filter((r) => r.action === "update_existing").length;
    const creates = included.length - updates;
    const unlimitedBulk = included.filter(
      (r) => r.unlimitedStock && r.isBulk
    ).length;
    const unlimitedUnit = included.filter(
      (r) => r.unlimitedStock && !r.isBulk
    ).length;
    return { total: included.length, updates, creates, unlimitedBulk, unlimitedUnit };
  }, [rows]);

  const filteredReviewRows = useMemo(() => {
    const q = normalizeHeader(reviewSearch);
    if (!q) return rows;
    return rows.filter(
      (r) =>
        normalizeHeader(r.finalName).includes(q) ||
        normalizeHeader(r.originalName).includes(q) ||
        normalizeHeader(r.department).includes(q) ||
        normalizeHeader(r.familyGroup).includes(q) ||
        r.barcode.toLowerCase().includes(q)
    );
  }, [rows, reviewSearch]);

  const visibleReviewRows = useMemo(
    () => filteredReviewRows.slice(0, reviewVisibleLimit),
    [filteredReviewRows, reviewVisibleLimit]
  );

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-2 sm:p-4 backdrop-blur-[2px]">
      <div
        className={`flex max-h-[94vh] w-full flex-col overflow-hidden rounded-2xl bg-white shadow-2xl ${
          step === "review" ? "max-w-[1440px]" : "max-w-3xl"
        }`}
      >
        {/* Cabecera */}
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-900 px-5 py-4 text-white">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500 text-slate-950">
              <FileSpreadsheet className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-black sm:text-lg">
                Importar Catálogo desde Excel / CSV (eleventa)
              </h2>
              <p className="text-xs text-slate-300">
                {offlineMode
                  ? "Modo Offline (sin IA) → Limpieza local → Guardado en Dexie.js con sincronización diferida"
                  : !aiEnabled
                    ? "Modo Directo (sin IA) → Limpieza local → Cruce contra catálogo y guardado"
                    : "Modo Directo / Offline (sin IA) o Análisis Asistido con IA (Online)"}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-lg p-2 text-slate-300 hover:bg-slate-800 hover:text-white"
            aria-label="Cerrar importador"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {error && (
          <div className="flex flex-wrap items-center gap-2 border-b border-red-200 bg-red-50 px-5 py-3 text-xs font-semibold text-red-800">
            <AlertTriangle className="h-4 w-4 shrink-0 text-red-600" />
            <span className="flex-1">{error}</span>
            {step === "map" && (
              <button
                type="button"
                onClick={handlePrepareWithoutAi}
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-black text-white hover:bg-slate-800"
              >
                <Zap className="h-3.5 w-3.5 text-amber-400" />
                Importar sin IA ahora
              </button>
            )}
            <button
              type="button"
              onClick={() => setError(null)}
              className="cursor-pointer rounded p-1 hover:bg-red-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* PASO 1: Subir archivo Excel / CSV */}
        {step === "upload" && (
          <div className="space-y-4 overflow-y-auto p-6">
            {offlineMode && (
              <div className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-950">
                <WifiOff className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                <span>
                  Sin internet — puedes importar tu Excel o CSV ahora mismo{" "}
                  <strong>sin análisis IA</strong>. Los productos quedarán
                  activos al instante en Caja e Inventario y se subirán
                  automáticamente a Neon cuando vuelva la conexión.
                </span>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5 text-xs text-emerald-950">
                <div className="flex items-center gap-1.5 font-black text-emerald-900">
                  <Zap className="h-4 w-4 text-emerald-600" />
                  <span>Directo / Offline (Sin IA)</span>
                  <span className="ml-auto rounded-full bg-emerald-200 px-2 py-0.5 text-[10px] font-black text-emerald-900">
                    Siempre activo
                  </span>
                </div>
                <p className="mt-1 text-emerald-900/80">
                  Mantiene los nombres originales de tu CSV/Excel, descarta
                  basura y duplicados, y cruza contra tu catálogo local sin usar
                  IA ni requerir internet.
                </p>
              </div>

              <div
                className={`rounded-xl border p-3.5 text-xs ${
                  canUseAi
                    ? "border-indigo-200 bg-indigo-50/70 text-indigo-950"
                    : "border-slate-200 bg-slate-50 text-slate-600"
                }`}
              >
                <div className="flex items-center gap-1.5 font-black">
                  <Sparkles
                    className={`h-4 w-4 ${canUseAi ? "text-indigo-600" : "text-slate-400"}`}
                  />
                  <span>Asistido con IA (Online)</span>
                  <span
                    className={`ml-auto rounded-full px-2 py-0.5 text-[10px] font-black ${
                      canUseAi
                        ? "bg-indigo-200 text-indigo-900"
                        : "bg-slate-200 text-slate-600"
                    }`}
                  >
                    {!aiEnabled
                      ? "Desactivado"
                      : offlineMode
                        ? "Sin internet"
                        : "Disponible"}
                  </span>
                </div>
                <p className="mt-1 opacity-85">
                  {!aiEnabled
                    ? "El módulo Herramientas IA de Catálogo está desactivado para este local. Usa la importación directa sin IA."
                    : offlineMode
                      ? "Requiere conexión a internet para estandarizar nombres y familias con Gemini."
                      : "Opcional: estandariza nombres y agrupa familias automáticamente con Gemini antes de revisar."}
                </p>
              </div>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.xls,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
              onChange={handleFileInput}
              className="hidden"
            />
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              className={`flex flex-col items-center justify-center rounded-2xl border-2 border-dashed p-9 text-center transition-colors ${
                isDragging
                  ? "border-emerald-500 bg-emerald-50"
                  : "border-slate-300 bg-slate-50"
              }`}
            >
              <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-700">
                <FileUp className="h-8 w-8" />
              </div>
              <h3 className="mt-4 text-lg font-black text-slate-900">
                Sube tu archivo .xlsx o .csv de eleventa o Excel
              </h3>
              <p className="mt-1 max-w-md text-sm text-slate-600">
                {canUseAi
                  ? "En el siguiente paso podrás elegir entre importar directo sin IA o analizar y estandarizar con Gemini."
                  : "La lectura y limpieza del archivo se ejecuta 100% en tu navegador, sin necesidad de análisis por IA."}
              </p>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="mt-5 inline-flex cursor-pointer items-center gap-2 rounded-xl bg-emerald-600 px-6 py-3 text-sm font-black text-white shadow-sm hover:bg-emerald-700"
              >
                <FileSpreadsheet className="h-4 w-4" />
                Elegir Archivo Excel / CSV
              </button>
              <p className="mt-3 text-xs text-slate-400">
                Hasta 5.000 productos por archivo • Compatible con Excel, CSV y
                eleventa
              </p>
            </div>
          </div>
        )}

        {/* PASO 2: Mapear columnas */}
        {step === "map" && (
          <>
            <div className="flex-1 space-y-4 overflow-y-auto p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-950">
                <span>
                  Archivo cargado: <strong>{fileName}</strong> (
                  {rawRecords.length}{" "}
                  {rawRecords.length === 1 ? "fila" : "filas"} detectadas)
                </span>
                <button
                  type="button"
                  onClick={() => setStep("upload")}
                  className="cursor-pointer font-bold underline"
                >
                  Cambiar archivo
                </button>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {(
                  [
                    {
                      key: "barcode",
                      label: "Código de Barras (opcional)",
                    },
                    {
                      key: "name",
                      label: "Nombre / Descripción *",
                    },
                    {
                      key: "department",
                      label: "Departamento / Categoría (eleventa)",
                    },
                    {
                      key: "costNet",
                      label: "Costo Neto (CLP)",
                    },
                    {
                      key: "salePriceGross",
                      label: "Precio Venta c/IVA (CLP)",
                    },
                    {
                      key: "stock",
                      label: "Stock / Existencia",
                    },
                  ] as const
                ).map(({ key, label }) => (
                  <div key={key}>
                    <label className="mb-1 block text-xs font-bold text-slate-700">
                      {label}
                    </label>
                    <select
                      value={mapping[key]}
                      onChange={(e) =>
                        setMapping((prev) => ({
                          ...prev,
                          [key]: e.target.value,
                        }))
                      }
                      className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-900 focus:border-emerald-600 focus:outline-none"
                    >
                      <option value="">— No importar —</option>
                      {headers.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>

              <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs font-semibold text-slate-700">
                <input
                  type="checkbox"
                  checked={costsIncludeIva}
                  onChange={(e) => setCostsIncludeIva(e.target.checked)}
                  className="h-4 w-4 accent-emerald-600"
                />
                Los costos en mi archivo vienen con IVA 19% incluido (convertir
                automáticamente a Costo Neto)
              </label>

              {/* Muestra rápida de las primeras 5 filas */}
              <div>
                <div className="mb-1.5 text-xs font-bold uppercase tracking-wide text-slate-500">
                  Muestra cruda del archivo (primeras 5 filas)
                </div>
                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-slate-500">
                      <tr>
                        <th className="px-3 py-2">Código</th>
                        <th className="px-3 py-2">Nombre Crudo</th>
                        <th className="px-3 py-2 text-right">Costo Neto</th>
                        <th className="px-3 py-2 text-right">Venta c/IVA</th>
                        <th className="px-3 py-2 text-right">Stock</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {rawRecords.slice(0, 5).map((rec, idx) => {
                        const rawC = mapping.costNet
                          ? parseSpreadsheetInteger(rec[mapping.costNet])
                          : 0;
                        const netC = costsIncludeIva
                          ? breakdownGrossCLP(rawC).netAmount
                          : rawC;
                        return (
                          <tr key={idx}>
                            <td className="px-3 py-2 font-mono text-slate-600">
                              {mapping.barcode
                                ? String(rec[mapping.barcode] ?? "") || "—"
                                : "—"}
                            </td>
                            <td className="px-3 py-2 font-bold text-slate-900">
                              {mapping.name
                                ? String(rec[mapping.name] ?? "")
                                : "—"}
                            </td>
                            <td className="px-3 py-2 text-right tabular-nums">
                              {formatCLP(netC)}
                            </td>
                            <td className="px-3 py-2 text-right font-bold tabular-nums">
                              {formatCLP(
                                mapping.salePriceGross
                                  ? parseSpreadsheetInteger(
                                      rec[mapping.salePriceGross]
                                    )
                                  : 0
                              )}
                            </td>
                            <td className="px-3 py-2 text-right tabular-nums">
                              {mapping.stock
                                ? parseSpreadsheetInteger(rec[mapping.stock])
                                : 0}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
              <button
                type="button"
                onClick={onClose}
                className="cursor-pointer rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-700 hover:bg-slate-100"
              >
                Cancelar
              </button>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handlePrepareWithoutAi}
                  title="Sube tu catálogo de inmediato manteniendo los nombres actuales del archivo (con limpieza de basura, duplicados y perecibles)"
                  className={
                    !canUseAi
                      ? "inline-flex cursor-pointer items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-black text-white shadow-sm hover:bg-emerald-700"
                      : "inline-flex cursor-pointer items-center gap-1.5 rounded-xl border-2 border-amber-400 bg-amber-50 px-4 py-2.5 text-sm font-extrabold text-amber-950 hover:bg-amber-100"
                  }
                >
                  <Zap
                    className={`h-4 w-4 ${!canUseAi ? "text-emerald-100" : "text-amber-600"}`}
                  />
                  {!canUseAi
                    ? "Continuar sin IA (Modo Local)"
                    : "Importar sin IA (mantener nombres)"}
                  {!canUseAi && <ArrowRight className="h-4 w-4" />}
                </button>
                {aiEnabled && (
                  <button
                    type="button"
                    disabled={offlineMode}
                    title={
                      offlineMode
                        ? "Requiere conexión a internet para analizar con Gemini"
                        : "Estandarizar nombres y familias con Gemini antes de revisar"
                    }
                    onClick={() => void handleMandatoryPrepareAndMatch()}
                    className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-black text-white shadow-sm hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500"
                  >
                    {offlineMode ? (
                      <>
                        <WifiOff className="h-4 w-4" />
                        Analizar con IA (sin internet)
                      </>
                    ) : (
                      <>
                        <Sparkles className="h-4 w-4" />
                        Analizar con IA y Cruzar Catálogo
                        <ArrowRight className="h-4 w-4" />
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>
          </>
        )}

        {/* PASO 2B OBLIGATORIO: Analizando con Gemini 4 Hydrogen + Cruzando en Neon */}
        {step === "analyzing" && (
          <div className="flex flex-col items-center gap-5 p-10 text-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-indigo-100 text-indigo-600">
              <Loader2 className="h-9 w-9 animate-spin" />
            </div>
            <div>
              <h3 className="text-lg font-black text-slate-900">
                Procesando catálogo en lotes de 300 (2 en paralelo)...
              </h3>
              <p className="mt-1 max-w-md text-sm text-slate-600">
                Consumo ultra eficiente de peticiones IA + cruce instantáneo en
                memoria contra tu catálogo actual.
              </p>
              <p className="mt-2 text-xs font-bold text-indigo-700 tabular-nums">
                Procesados {analysisProgress.done.toLocaleString("es-CL")} de{" "}
                {analysisProgress.total.toLocaleString("es-CL")} productos
                {analysisProgress.batchesTotal > 0
                  ? ` • Lote ${analysisProgress.batchesDone}/${analysisProgress.batchesTotal}`
                  : ""}
              </p>
            </div>
            <div className="h-2.5 w-full max-w-md overflow-hidden rounded-full bg-indigo-100">
              <div
                className="h-full bg-indigo-600 transition-all"
                style={{
                  width: `${Math.max(10, Math.round((analysisProgress.done / Math.max(1, analysisProgress.total)) * 100))}%`,
                }}
              />
            </div>
          </div>
        )}

        {/* PASO 3: Vista Previa ya limpia, cruzada y con alerta de precios desfasados */}
        {step === "review" && (
          <>
            <div className="space-y-3 border-b border-slate-200 bg-slate-50 px-5 py-3.5">
              {/* Resumen de estandarización y cruce */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  {usedAiInReview ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-indigo-100 px-3 py-1 font-bold text-indigo-900">
                      <Sparkles className="h-3.5 w-3.5" />
                      Estandarizado con {analysisProgress.modelUsed}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-3 py-1 font-bold text-amber-950">
                      <Zap className="h-3.5 w-3.5 text-amber-700" />
                      Importación rápida sin IA (nombres originales)
                    </span>
                  )}
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-3 py-1 font-bold text-emerald-900">
                    <RefreshCw className="h-3.5 w-3.5" />
                    {summaryCounts.updates} actualizar existentes
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-sky-100 px-3 py-1 font-bold text-sky-900">
                    ✨ {summaryCounts.creates} productos nuevos
                  </span>
                  {(summaryCounts.unlimitedBulk > 0 ||
                    summaryCounts.unlimitedUnit > 0) && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-blue-100 px-3 py-1 font-bold text-blue-900">
                      ∞ {summaryCounts.unlimitedBulk + summaryCounts.unlimitedUnit}{" "}
                      perecibles ({summaryCounts.unlimitedBulk} por kg ·{" "}
                      {summaryCounts.unlimitedUnit} por un.)
                    </span>
                  )}
                  {cleanupStats.discardedJunkCount > 0 && (
                    <span
                      title={cleanupStats.discardedJunkSamples.join(", ")}
                      className="inline-flex items-center gap-1 rounded-full bg-slate-200 px-3 py-1 font-bold text-slate-800"
                    >
                      🗑️ {cleanupStats.discardedJunkCount} basura descartadas
                    </span>
                  )}
                  {cleanupStats.mergedDuplicatesCount > 0 && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-3 py-1 font-bold text-amber-950">
                      🔁 {cleanupStats.mergedDuplicatesCount} duplicados unificados
                      (precio mayor)
                    </span>
                  )}
                </div>

                {summaryCounts.updates > 0 && (
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-bold text-slate-700">
                      Al actualizar existentes:
                    </span>
                    <select
                      value={duplicatePolicy}
                      onChange={(e) =>
                        setDuplicatePolicy(e.target.value as DuplicatePolicy)
                      }
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-900 focus:outline-none"
                    >
                      <option value="update_add_stock">
                        Sumar stock + actualizar costo/precio
                      </option>
                      <option value="update_info">
                        Actualizar costo/precio (mantener stock)
                      </option>
                      <option value="skip">Omitir existentes</option>
                    </select>
                  </div>
                )}
              </div>

              {leveledNotice && (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 py-2 text-xs font-bold text-emerald-900">
                  <span>✓ {leveledNotice}</span>
                  <button
                    type="button"
                    onClick={() => setLeveledNotice(null)}
                    className="cursor-pointer rounded p-0.5 hover:bg-emerald-100"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              {offlineMode && (
                <div className="flex items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-bold text-amber-950">
                  <WifiOff className="h-4 w-4 shrink-0 text-amber-600" />
                  <span>
                    Modo Offline activo: al confirmar se guardará localmente en
                    este equipo (Dexie.js) y se sincronizará con Neon al
                    reconectar.
                  </span>
                </div>
              )}

              {/* ALERTA VISIBLE DE PRECIOS DESFASADOS POR FAMILIA (CSV + Catálogo) */}
              {familyPriceAlertsEnabled && importFamilyMismatches.length > 0 && (
                <div className="rounded-xl border-2 border-amber-400 bg-amber-50 p-3.5 text-xs text-amber-950 shadow-2xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-sm font-black">
                      <AlertTriangle className="h-5 w-5 shrink-0 text-amber-600" />
                      <span>
                        ⚠️ Precios desfasados en familias detectados (
                        {importFamilyMismatches.length}{" "}
                        {importFamilyMismatches.length === 1
                          ? "familia"
                          : "familias"}
                        )
                      </span>
                    </div>
                    {importFamilyMismatches.length > 1 && (
                      <button
                        type="button"
                        disabled={levelingCatalogFamily !== null}
                        onClick={() => void levelAllFamiliesToHighest()}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-black text-white hover:bg-slate-800 disabled:opacity-50"
                      >
                        <ArrowUpCircle className="h-3.5 w-3.5 text-emerald-400" />
                        Nivelar TODAS al precio más alto
                      </button>
                    )}
                  </div>

                  <div className="mt-2.5 max-h-52 space-y-2 overflow-y-auto">
                    {importFamilyMismatches.map((mismatch) => {
                      const manualVal =
                        familyManualPrices[mismatch.familyKey] ??
                        String(mismatch.maxPrice);
                      const catalogSiblingIds = mismatch.items
                        .filter(
                          (it) =>
                            it.source === "catalog" &&
                            it.catalogProductId !== undefined
                        )
                        .map((it) => it.catalogProductId!);
                      const csvRowIds = mismatch.items
                        .filter(
                          (it) => it.source === "csv" && it.rowId !== undefined
                        )
                        .map((it) => it.rowId!);

                      return (
                        <div
                          key={mismatch.familyKey}
                          className="rounded-xl border border-amber-300 bg-white p-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 font-extrabold text-slate-900">
                              <Layers className="h-4 w-4 text-amber-600" />
                              <span>{mismatch.familyName}</span>
                              <span className="rounded bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-900 tabular-nums">
                                {formatCLP(mismatch.minPrice)} vs{" "}
                                {formatCLP(mismatch.maxPrice)}
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5">
                              <button
                                type="button"
                                disabled={levelingCatalogFamily !== null}
                                onClick={() =>
                                  void levelFamilyPrice(
                                    mismatch.familyKey,
                                    mismatch.familyName,
                                    mismatch.maxPrice,
                                    catalogSiblingIds
                                  )
                                }
                                className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-black text-white hover:bg-emerald-700 disabled:opacity-50"
                              >
                                <ArrowUpCircle className="h-3.5 w-3.5" />
                                Nivelar al más alto ({formatCLP(mismatch.maxPrice)})
                              </button>

                              <button
                                type="button"
                                disabled={levelingCatalogFamily !== null}
                                onClick={() =>
                                  void levelFamilyPrice(
                                    mismatch.familyKey,
                                    mismatch.familyName,
                                    mismatch.minPrice,
                                    catalogSiblingIds
                                  )
                                }
                                className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-black text-white hover:bg-sky-700 disabled:opacity-50"
                              >
                                <ArrowDownCircle className="h-3.5 w-3.5" />
                                Nivelar al precio más bajo ({formatCLP(mismatch.minPrice)})
                              </button>

                              <input
                                type="text"
                                inputMode="numeric"
                                value={manualVal}
                                onChange={(e) =>
                                  setFamilyManualPrices((prev) => ({
                                    ...prev,
                                    [mismatch.familyKey]:
                                      e.target.value.replace(/[^\d]/g, ""),
                                  }))
                                }
                                className="h-7 w-20 rounded-lg border border-slate-300 px-2 text-right text-xs font-bold tabular-nums"
                              />
                              <button
                                type="button"
                                disabled={levelingCatalogFamily !== null}
                                onClick={() => {
                                  const n = Number.parseInt(manualVal, 10);
                                  if (Number.isFinite(n) && n > 0) {
                                    void levelFamilyPrice(
                                      mismatch.familyKey,
                                      mismatch.familyName,
                                      n,
                                      catalogSiblingIds
                                    );
                                  }
                                }}
                                className="cursor-pointer rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1 text-xs font-bold text-slate-800 hover:bg-slate-100"
                              >
                                Manual
                              </button>

                              <button
                                type="button"
                                disabled={levelingCatalogFamily !== null}
                                onClick={() =>
                                  void ignoreImportFamilyAlert(
                                    mismatch.familyKey,
                                    mismatch.familyName,
                                    csvRowIds,
                                    catalogSiblingIds
                                  )
                                }
                                title="Ignorar esta alerta de precios desfasados (la diferencia es intencional)"
                                className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-bold text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50"
                              >
                                <EyeOff className="h-3.5 w-3.5" />
                                Ignorar
                              </button>
                            </div>
                          </div>

                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {mismatch.items.map((it) => (
                              <span
                                key={it.id}
                                className={`rounded-lg px-2 py-0.5 text-[11px] tabular-nums ${
                                  it.salePriceGross < mismatch.maxPrice
                                    ? "bg-rose-50 font-bold text-rose-800"
                                    : "bg-emerald-50 font-semibold text-emerald-800"
                                }`}
                              >
                                {it.name}:{" "}
                                <strong>{formatCLP(it.salePriceGross)}</strong>{" "}
                                <span className="opacity-70">
                                  (
                                  {it.source === "catalog"
                                    ? "en catálogo"
                                    : "en CSV"}
                                  )
                                </span>
                              </span>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Filtro rápido de la vista previa (fluido hasta 5.000 filas) */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-5 py-2 text-xs">
              <input
                type="text"
                value={reviewSearch}
                onChange={(e) => {
                  setReviewSearch(e.target.value);
                  setReviewVisibleLimit(REVIEW_PAGE_STEP);
                }}
                placeholder="Filtrar vista previa por nombre, código, departamento o familia..."
                className="w-full max-w-md rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-900 focus:border-emerald-600 focus:bg-white focus:outline-none"
              />
              <span className="font-semibold text-slate-500 tabular-nums">
                Mostrando {visibleReviewRows.length.toLocaleString("es-CL")} de{" "}
                {filteredReviewRows.length.toLocaleString("es-CL")} filas (se
                importarán todas las{" "}
                <strong>{summaryCounts.total.toLocaleString("es-CL")}</strong>{" "}
                seleccionadas)
              </span>
            </div>

            {/* Tabla de revisión previa a guardar */}
            <div className="flex-1 overflow-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 z-10 border-b border-slate-200 bg-white text-[11px] font-bold uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="w-10 px-3 py-2.5 text-center">
                      <input
                        type="checkbox"
                        checked={
                          rows.length > 0 && rows.every((r) => r.included)
                        }
                        onChange={(e) =>
                          setRows((prev) =>
                            prev.map((r) => ({
                              ...r,
                              included: e.target.checked,
                            }))
                          )
                        }
                        className="h-4 w-4 cursor-pointer accent-emerald-600"
                      />
                    </th>
                    <th className="px-3 py-2.5">Acción / Cruce Neon</th>
                    <th className="px-3 py-2.5">Nombre Estandarizado (IA)</th>
                    <th className="px-3 py-2.5">Departamento</th>
                    <th className="px-3 py-2.5">Modo / Perecible</th>
                    <th className="px-3 py-2.5">Familia (family_group)</th>
                    <th className="px-3 py-2.5 text-right">Costo Neto</th>
                    <th className="px-3 py-2.5 text-right">Venta c/IVA</th>
                    <th className="px-3 py-2.5 text-right">Stock</th>
                    <th className="w-9 px-2 py-2.5" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {visibleReviewRows.map((row) => (
                    <tr
                      key={row.rowId}
                      className={`${
                        !row.included
                          ? "bg-slate-50 opacity-50"
                          : row.action === "update_existing"
                            ? "bg-emerald-50/40"
                            : "bg-white"
                      }`}
                    >
                      <td className="px-3 py-2.5 text-center">
                        <input
                          type="checkbox"
                          checked={row.included}
                          onChange={(e) =>
                            setRows((prev) =>
                              prev.map((r) =>
                                r.rowId === row.rowId
                                  ? { ...r, included: e.target.checked }
                                  : r
                              )
                            )
                          }
                          className="h-4 w-4 cursor-pointer accent-emerald-600"
                        />
                      </td>

                      <td className="min-w-[210px] px-3 py-2.5">
                        {row.action === "update_existing" &&
                        row.matchedProduct ? (
                          <div className="space-y-1">
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-black text-emerald-900">
                              🔄 Actualizar Existente
                            </span>
                            <div className="text-[11px] font-semibold text-slate-700">
                              {row.matchedProduct.name}
                            </div>
                            <div className="text-[10px] text-slate-500 tabular-nums">
                              Stock: {row.matchedProduct.stock} →{" "}
                              <strong className="text-emerald-700">
                                {duplicatePolicy === "update_add_stock"
                                  ? row.matchedProduct.stock + row.stock
                                  : row.matchedProduct.stock}
                              </strong>
                              {row.matchedProduct.barcode
                                ? ` • Cód: ${row.matchedProduct.barcode}`
                                : ""}
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                setRows((prev) =>
                                  prev.map((r) =>
                                    r.rowId === row.rowId
                                      ? { ...r, action: "create_new" }
                                      : r
                                  )
                                )
                              }
                              className="cursor-pointer text-[10px] font-bold text-slate-500 underline hover:text-slate-900"
                            >
                              Crear como producto separado
                            </button>
                          </div>
                        ) : (
                          <div className="space-y-1">
                            <span className="inline-flex items-center gap-1 rounded-full bg-sky-100 px-2.5 py-0.5 text-[11px] font-black text-sky-900">
                              ✨ Producto Nuevo
                            </span>
                            <div className="font-mono text-[10px] text-slate-500">
                              {row.barcode || "Sin código (Granel)"}
                            </div>
                            {row.matchedProduct && (
                              <button
                                type="button"
                                onClick={() =>
                                  setRows((prev) =>
                                    prev.map((r) =>
                                      r.rowId === row.rowId
                                        ? { ...r, action: "update_existing" }
                                        : r
                                    )
                                  )
                                }
                                className="cursor-pointer text-[10px] font-bold text-emerald-700 underline"
                              >
                                Volver a asociar con {row.matchedProduct.name}
                              </button>
                            )}
                          </div>
                        )}
                      </td>

                      <td className="min-w-[240px] px-3 py-2.5">
                        <input
                          type="text"
                          value={row.finalName}
                          onChange={(e) =>
                            setRows((prev) =>
                              prev.map((r) =>
                                r.rowId === row.rowId
                                  ? { ...r, finalName: e.target.value }
                                  : r
                              )
                            )
                          }
                          className="w-full rounded-lg border border-indigo-300 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-900 focus:border-emerald-600 focus:outline-none"
                        />
                        {row.aiChanged && (
                          <div className="mt-0.5 text-[10px] text-slate-400">
                            CSV original: &ldquo;{row.originalName}&rdquo;
                          </div>
                        )}
                        {row.mergedFromNames.length > 0 && (
                          <div className="mt-0.5 text-[10px] font-bold text-amber-800">
                            🔁 Unificado con: {row.mergedFromNames.join(" · ")}
                          </div>
                        )}
                      </td>

                      <td className="min-w-[140px] px-3 py-2.5">
                        <input
                          type="text"
                          value={row.department}
                          placeholder="Sin depto."
                          onChange={(e) =>
                            setRows((prev) =>
                              prev.map((r) =>
                                r.rowId === row.rowId
                                  ? { ...r, department: e.target.value }
                                  : r
                              )
                            )
                          }
                          className="w-full rounded-lg border border-sky-200 bg-sky-50/40 px-2 py-1.5 text-xs font-bold text-sky-950 focus:border-sky-500 focus:bg-white focus:outline-none"
                        />
                      </td>

                      <td className="min-w-[165px] px-3 py-2.5">
                        <div className="flex flex-col gap-1">
                          <button
                            type="button"
                            onClick={() =>
                              setRows((prev) =>
                                prev.map((r) =>
                                  r.rowId === row.rowId
                                    ? {
                                        ...r,
                                        unlimitedStock: !r.unlimitedStock,
                                        stock: !r.unlimitedStock ? 0 : r.stock,
                                      }
                                    : r
                                )
                              )
                            }
                            className={`inline-flex w-fit cursor-pointer items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-black transition-colors ${
                              row.unlimitedStock
                                ? "bg-blue-100 text-blue-900 hover:bg-blue-200"
                                : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                            }`}
                          >
                            {row.unlimitedStock ? "∞ Ilimitado" : "Stock normal"}
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              setRows((prev) =>
                                prev.map((r) =>
                                  r.rowId === row.rowId
                                    ? { ...r, isBulk: !r.isBulk }
                                    : r
                                )
                              )
                            }
                            className={`inline-flex w-fit cursor-pointer items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-extrabold transition-colors ${
                              row.isBulk
                                ? "bg-emerald-100 text-emerald-900 hover:bg-emerald-200"
                                : "bg-slate-100 text-slate-500 hover:bg-slate-200"
                            }`}
                          >
                            {row.isBulk ? "⚖️ Por Kilo (kg)" : "1u Unidad entera"}
                          </button>
                        </div>
                      </td>

                      <td className="min-w-[175px] px-3 py-2.5">
                        <input
                          type="text"
                          value={row.familyGroup}
                          placeholder="Sin familia"
                          onChange={(e) =>
                            setRows((prev) =>
                              prev.map((r) =>
                                r.rowId === row.rowId
                                  ? { ...r, familyGroup: e.target.value }
                                  : r
                              )
                            )
                          }
                          className="w-full rounded-lg border border-purple-200 bg-purple-50/40 px-2.5 py-1.5 text-xs font-bold text-purple-950 focus:border-purple-500 focus:bg-white focus:outline-none"
                        />
                      </td>

                      <td className="px-3 py-2.5 text-right font-semibold tabular-nums">
                        {formatCLP(row.costNet)}
                      </td>

                      <td className="w-28 px-3 py-2.5 text-right">
                        <input
                          type="text"
                          inputMode="numeric"
                          value={String(row.salePriceGross)}
                          onChange={(e) => {
                            const cleaned = e.target.value.replace(/[^\d]/g, "");
                            const num = cleaned
                              ? Number.parseInt(cleaned, 10)
                              : 0;
                            setRows((prev) =>
                              prev.map((r) =>
                                r.rowId === row.rowId
                                  ? { ...r, salePriceGross: num }
                                  : r
                              )
                            );
                          }}
                          className="w-24 rounded-lg border border-slate-300 bg-white px-2 py-1 text-right text-xs font-extrabold text-slate-950 tabular-nums focus:border-emerald-600 focus:outline-none"
                        />
                      </td>

                      <td className="px-3 py-2.5 text-right font-bold tabular-nums">
                        {row.unlimitedStock ? (
                          <span className="inline-flex rounded-full bg-blue-100 px-2 py-0.5 text-[11px] font-black text-blue-900">
                            ∞ Ilimitado
                          </span>
                        ) : row.action === "update_existing" &&
                          duplicatePolicy === "update_add_stock" ? (
                          `+${row.stock}`
                        ) : (
                          row.stock
                        )}
                      </td>

                      <td className="px-2 py-2.5 text-center">
                        <button
                          type="button"
                          onClick={() =>
                            setRows((prev) =>
                              prev.filter((r) => r.rowId !== row.rowId)
                            )
                          }
                          className="cursor-pointer rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {visibleReviewRows.length < filteredReviewRows.length && (
                <div className="flex items-center justify-center gap-3 border-t border-slate-200 bg-slate-50 py-3">
                  <button
                    type="button"
                    onClick={() =>
                      setReviewVisibleLimit((n) => n + REVIEW_PAGE_STEP)
                    }
                    className="cursor-pointer rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-extrabold text-slate-800 hover:bg-slate-100"
                  >
                    Mostrar {REVIEW_PAGE_STEP} filas más (quedan{" "}
                    {(
                      filteredReviewRows.length - visibleReviewRows.length
                    ).toLocaleString("es-CL")}
                    )
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setReviewVisibleLimit(filteredReviewRows.length)
                    }
                    className="cursor-pointer rounded-xl bg-slate-900 px-4 py-2 text-xs font-extrabold text-white hover:bg-slate-800"
                  >
                    Ver todas ({filteredReviewRows.length.toLocaleString("es-CL")})
                  </button>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
              <button
                type="button"
                onClick={() => setStep("map")}
                className="cursor-pointer rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-100"
              >
                Volver a columnas
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="cursor-pointer rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-700 hover:bg-slate-100"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={importing || summaryCounts.total === 0}
                  onClick={() => void handleConfirmImport()}
                  className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-black text-white shadow-sm hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-500"
                >
                  {importing && <Loader2 className="h-4 w-4 animate-spin" />}
                  {importing
                    ? offlineMode
                      ? "Guardando offline..."
                      : "Guardando en Neon..."
                    : offlineMode
                      ? `Guardar Offline (${summaryCounts.total})`
                      : `Confirmar e Importar (${summaryCounts.total})`}
                </button>
              </div>
            </div>
          </>
        )}

        {/* PASO 4: Resumen */}
        {step === "done" && importResult && (
          <div className="flex flex-col items-center gap-4 p-8 text-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
              <CheckCircle2 className="h-10 w-10" />
            </div>
            <div>
              <h3 className="text-xl font-black text-slate-900">
                {importResult.savedOffline
                  ? "¡Importación Offline Guardada!"
                  : "¡Importación Completada!"}
              </h3>
              <p className="mt-1 text-sm text-slate-600">
                {importResult.savedOffline
                  ? "Productos guardados localmente en Dexie.js y disponibles al instante en Caja e Inventario. Se sincronizarán automáticamente con Neon cuando vuelva internet."
                  : "Catálogo guardado en Neon Postgres y sincronizado con Caja (Dexie.js)."}
              </p>
            </div>
            <div className="grid w-full max-w-md grid-cols-3 gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4">
              <div>
                <div className="text-xs font-semibold text-slate-500">
                  Creados
                </div>
                <div className="text-2xl font-black text-emerald-700 tabular-nums">
                  {importResult.createdCount}
                </div>
              </div>
              <div>
                <div className="text-xs font-semibold text-slate-500">
                  Actualizados
                </div>
                <div className="text-2xl font-black text-sky-700 tabular-nums">
                  {importResult.updatedCount}
                </div>
              </div>
              <div>
                <div className="text-xs font-semibold text-slate-500">
                  Omitidos
                </div>
                <div className="text-2xl font-black text-slate-600 tabular-nums">
                  {importResult.skippedCount}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="mt-2 cursor-pointer rounded-xl bg-slate-900 px-6 py-3 text-sm font-extrabold text-white hover:bg-slate-800"
            >
              Volver a Inventario
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
