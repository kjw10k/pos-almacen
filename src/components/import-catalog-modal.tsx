"use client";

import {
  AlertTriangle,
  ArrowDownCircle,
  ArrowRight,
  ArrowUpCircle,
  CheckCircle2,
  FileSpreadsheet,
  FileUp,
  Layers,
  Loader2,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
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
  normalizeFamilyKey,
} from "@/lib/family-pricing";
import type { LocalProduct } from "@/lib/offline/db";
import { pullCatalogDelta } from "@/lib/offline/sync-engine";

interface ImportCatalogModalProps {
  open: boolean;
  existingProducts: LocalProduct[];
  onClose: () => void;
  onImported: (summary: {
    createdCount: number;
    updatedCount: number;
    skippedCount: number;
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
  mergedFromNames: string[];
  action: "update_existing" | "create_new";
  matchReason: "barcode" | "name_similarity" | "none";
  matchConfidence: number;
  matchedProduct: PreparedImportMatchResult["matchedProduct"];
}

interface FamilyPreviewItem {
  id: string;
  name: string;
  familyGroup: string;
  salePriceGross: number;
  source: "csv" | "catalog";
  catalogProductId?: number;
}

const PREPARE_BATCH_SIZE = 35;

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
  onClose,
  onImported,
}: ImportCatalogModalProps) {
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

  // Progreso obligatorio de IA + Cruce contra Neon
  const [analysisProgress, setAnalysisProgress] = useState({
    done: 0,
    total: 0,
    modelUsed: "gemini-4-hydrogen",
  });

  // Revisión
  const [rows, setRows] = useState<ParsedImportRow[]>([]);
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
    setAnalysisProgress({ done: 0, total: 0, modelUsed: "gemini-4-hydrogen" });
    setRows([]);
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
      setRawRecords(jsonRows.slice(0, 1000));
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

  /**
   * PASO OBLIGATORIO antes de la vista previa:
   * 1) Envía los nombres crudos en lotes a gemini-4-hydrogen (standardized_name + family_group)
   * 2) Cruza cada fila contra Neon (código de barras o similitud pg_trgm + tokens)
   */
  async function handleMandatoryPrepareAndMatch() {
    setError(null);
    if (!mapping.name) {
      setError(
        "Debes seleccionar la columna que corresponde al Nombre del producto."
      );
      return;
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
        rowId: `imp-${i}-${crypto.randomUUID().slice(0, 6)}`,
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
    const baseRows = cleanup.cleanedRows;

    if (baseRows.length === 0) {
      setError(
        cleanup.discardedJunkCount > 0
          ? `Se descartaron ${cleanup.discardedJunkCount} filas basura (ej. TRASLADO / 150250 / 150280) y no quedaron productos válidos.`
          : "No se encontraron productos con nombre válido en las filas."
      );
      return;
    }

    setStep("analyzing");
    setAnalysisProgress({
      done: 0,
      total: baseRows.length,
      modelUsed: "gemini-4-hydrogen",
    });

    try {
      const preparedByRowId = new Map<string, PreparedImportMatchResult>();
      let lastModelUsed = "gemini-4-hydrogen";

      for (let start = 0; start < baseRows.length; start += PREPARE_BATCH_SIZE) {
        const chunk = baseRows.slice(start, start + PREPARE_BATCH_SIZE);
        const res = await fetch("/api/products/prepare-import", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            items: chunk.map((r) => ({
              rowId: r.rowId,
              barcode: r.barcode,
              rawName: r.originalName,
            })),
          }),
        });

        const data = (await res.json().catch(() => null)) as
          | {
              results: PreparedImportMatchResult[];
              modelUsed: string;
            }
          | { error?: string }
          | null;

        if (!res.ok || !data || !("results" in data)) {
          throw new Error(
            (data && "error" in data && data.error) ||
              "No fue posible analizar el archivo con Gemini 4 Hydrogen."
          );
        }

        lastModelUsed = data.modelUsed;
        for (const item of data.results) {
          preparedByRowId.set(item.rowId, item);
        }

        setAnalysisProgress({
          done: Math.min(start + chunk.length, baseRows.length),
          total: baseRows.length,
          modelUsed: lastModelUsed,
        });
      }

      // Deduplicar posibles cruces repetidos entre lotes + segunda pasada por nombre estandarizado
      const globalClaimedIds = new Set<number>();
      let postAiMergedCount = 0;
      const mergedByCanonical = new Map<string, ParsedImportRow>();
      const orderedFinalKeys: string[] = [];

      for (const base of baseRows) {
        const prepared = preparedByRowId.get(base.rowId);
        const finalName = prepared?.standardizedName ?? base.originalName;
        const familyGroup = prepared?.familyGroup ?? "";
        const postClass = base.classification.unlimitedStock
          ? base.classification
          : classifyEleventaProduct(finalName);
        const unlimitedStock =
          prepared?.unlimitedStock ?? postClass.unlimitedStock;
        const isBulk = prepared?.isBulk ?? postClass.isBulk;

        let matchedProduct = prepared?.matchedProduct ?? null;
        let action: "update_existing" | "create_new" =
          prepared?.action ?? "create_new";
        let matchReason = prepared?.matchReason ?? "none";

        if (matchedProduct) {
          if (globalClaimedIds.has(matchedProduct.id)) {
            matchedProduct = null;
            action = "create_new";
            matchReason = "none";
          } else {
            globalClaimedIds.add(matchedProduct.id);
          }
        }

        const candidateRow: ParsedImportRow = {
          rowId: base.rowId,
          included: true,
          barcode: base.barcode || matchedProduct?.barcode || "",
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
          mergedFromNames: base.mergedFromNames,
          action,
          matchReason,
          matchConfidence: prepared?.matchConfidence ?? 0,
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
      setRows(preparedRows);
      setLeveledNotice(null);
      setStep("review");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Error analizando y cruzando el archivo con Gemini 4 Hydrogen."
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
      name: r.finalName,
      familyGroup: r.familyGroup,
      salePriceGross: r.salePriceGross,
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
          source: "catalog",
          catalogProductId: prod.id,
        });
      }
    }

    return detectFamilyPriceMismatches(combinedItems);
  }, [rows, existingProducts]);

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

    // 2. Si existen hermanos en catálogo con precio distinto, nivelarlos en Neon también
    if (catalogSiblingIds.length > 0) {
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

    // 2. Nivelar hermanos del catálogo que estuvieran desfasados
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

    setImporting(true);
    try {
      const res = await importCatalogProductsAction({
        duplicatePolicy,
        rows: included.map((r) => ({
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
          pricingMode: "margin",
          targetMarginPercent: 30,
        })),
      });

      if (!res.ok || !res.data) {
        setError(res.error ?? "No se pudo completar la importación.");
        return;
      }

      await pullCatalogDelta();
      setImportResult(res.data);
      setStep("done");
      onImported(res.data);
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
                1° Limpieza y Familias con Gemini 4 Hydrogen → 2° Cruce contra
                Neon → 3° Nivelación de Precios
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
          <div className="flex items-center gap-2 border-b border-red-200 bg-red-50 px-5 py-3 text-xs font-semibold text-red-800">
            <AlertTriangle className="h-4 w-4 shrink-0 text-red-600" />
            <span className="flex-1">{error}</span>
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
          <div className="p-6">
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
              className={`flex flex-col items-center justify-center rounded-2xl border-2 border-dashed p-10 text-center transition-colors ${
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
                Gemini 4 Hydrogen limpiará automáticamente los nombres, asignará
                familias de variantes, cruzará contra tu catálogo actual y
                detectará precios desfasados antes de guardar.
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
                Hasta 1.000 productos por archivo • Compatible con eleventa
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

            <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
              <button
                type="button"
                onClick={onClose}
                className="cursor-pointer rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-700 hover:bg-slate-100"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void handleMandatoryPrepareAndMatch()}
                className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-black text-white shadow-sm hover:bg-indigo-700"
              >
                <Sparkles className="h-4 w-4" />
                Analizar con Gemini 4 Hydrogen y Cruzar Catálogo
                <ArrowRight className="h-4 w-4" />
              </button>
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
                Preparando importación con Gemini 4 Hydrogen...
              </h3>
              <p className="mt-1 max-w-md text-sm text-slate-600">
                1° Estandarizando nombres y familias de variantes • 2° Cruzando
                contra tu catálogo en Neon para evitar duplicados a Granel.
              </p>
              <p className="mt-2 text-xs font-bold text-indigo-700 tabular-nums">
                Procesados {analysisProgress.done} de {analysisProgress.total}{" "}
                productos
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
                  <span className="inline-flex items-center gap-1 rounded-full bg-indigo-100 px-3 py-1 font-bold text-indigo-900">
                    <Sparkles className="h-3.5 w-3.5" />
                    Estandarizado con {analysisProgress.modelUsed}
                  </span>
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

              {/* ALERTA VISIBLE DE PRECIOS DESFASADOS POR FAMILIA (CSV + Catálogo) */}
              {importFamilyMismatches.length > 0 && (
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
                  {rows.map((row) => (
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
                    ? "Guardando en Neon..."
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
                ¡Importación Completada!
              </h3>
              <p className="mt-1 text-sm text-slate-600">
                Catálogo estandarizado en Neon Postgres y sincronizado con Caja
                (Dexie.js).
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
