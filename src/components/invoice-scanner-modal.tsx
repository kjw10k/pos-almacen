"use client";

import { useLiveQuery } from "dexie-react-hooks";
import {
  AlertTriangle,
  Barcode,
  Box,
  Camera,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  FileText,
  FileUp,
  Layers,
  Loader2,
  Lock,
  Minus,
  PackagePlus,
  Percent,
  Plus,
  QrCode,
  RefreshCw,
  Scale,
  Search,
  Smartphone,
  Sparkles,
  Tag,
  Trash2,
  TrendingDown,
  TrendingUp,
  WifiOff,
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
import { BarcodeCameraScanner } from "@/components/barcode-camera-scanner";
import { BulkPriceModal } from "@/components/bulk-price-modal";
import { lookupBarcodeProductName } from "@/lib/barcode-lookup";
import {
  calculateGrossFromNetCLP,
  calculateSuggestedGrossFromMarginCLP,
  calculateSurchargeOverGrossCost,
  formatCLP,
  formatDateTimeCL,
  formatSurchargeLabel,
  type PricingMode,
} from "@/lib/currency";
import { prepareInvoiceFile } from "@/lib/image-compress";
import type {
  ConfirmInvoiceItemInput,
  ConfirmInvoiceResult,
  ExtractedInvoiceDraft,
  InvoiceMatchReason,
  ProductMatchCandidate,
} from "@/lib/invoice-types";
import {
  enqueueOfflineInvoice,
  posDb,
  removeQueuedInvoice,
  type LocalProduct,
  type LocalQueuedInvoice,
} from "@/lib/offline/db";
import {
  getSyncEngineState,
  pullCatalogDelta,
  subscribeSyncEngine,
  type SyncEngineState,
} from "@/lib/offline/sync-engine";
import { shouldShowPackUnpackAlert } from "@/lib/pack-heuristics";
import { formatChileanRutLive } from "@/lib/sanitize";
import { generateUUID } from "@/lib/uuid";

interface InvoiceScannerModalProps {
  open: boolean;
  products: LocalProduct[];
  initialQueuedInvoice?: LocalQueuedInvoice | null;
  onClose: () => void;
  onConfirmed: (result: ConfirmInvoiceResult) => void;
}

type ScannerStep = "choose" | "qr_waiting" | "analyzing" | "review" | "success";
type InvoiceEntryMode = "unit" | "unpack" | "bulk_kg";

interface EditableReviewRow {
  tempId: string;
  included: boolean;
  rawCode: string | null;
  rawDescription: string;
  cleanUnitName: string;
  /** Modo de ingreso elegido por el usuario: Unidad, Desglosar Pack/Caja o Por Kilo (Granel) */
  entryMode: InvoiceEntryMode;
  /** Kilos facturados (decimal, ej. 11.2) cuando entryMode === 'bulk_kg' */
  weightKg: number;
  weightKgInput: string;
  /** Total neto de la línea en CLP cuando entryMode === 'bulk_kg' */
  bulkLineTotalNet: number;
  /** Valores base de la factura (por caja/display cerrado) para desglose reversible */
  packQuantity: number;
  packUnitCostNet: number;
  unitsPerPack: number;
  unpackToUnits: boolean;
  unpackFromMemory: boolean;
  hasSupplierAlias: boolean;
  mode: "match_existing" | "create_new";
  productId: number | null;
  scanBarcodeInput: string;
  scanStatus: "idle" | "matched" | "not_found";
  costAlertDismissed: boolean;
  existingBarcode: string;
  newProductName: string;
  newBarcode: string;
  newSalePriceGross: number;
  newPricingMode: PricingMode;
  newTargetMarginPercent: number;
  newMinStock: number;
  updateExistingSalePrice: boolean;
  existingSalePriceGross: number;
  quantity: number;
  unitCostNet: number;
  discountNet: number;
  matchConfidence: number;
  matchReason: InvoiceMatchReason | "none";
  candidates: ProductMatchCandidate[];
  offLoading: boolean;
  offSuggestedName: string | null;
  offCheckedBarcode: string | null;
}

interface QrSessionInfo {
  token: string;
  uploadUrl: string;
  qrDataUrl: string;
  expiresAt: string;
  usedLanFallback: boolean;
}

function parseIntField(val: string): number {
  const digits = val.replace(/[^\d]/g, "");
  return digits ? Number.parseInt(digits, 10) : 0;
}

function parseDecimalKg(val: string): number {
  const normalized = val.replace(",", ".").replace(/[^0-9.]/g, "");
  const parts = normalized.split(".");
  const clean =
    parts.length > 2 ? `${parts[0]}.${parts.slice(1).join("")}` : normalized;
  const num = Number.parseFloat(clean);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.round(num * 1000) / 1000;
}

function getRowFinancials(row: EditableReviewRow): {
  lineTotalNet: number;
  effectiveUnitCost: number;
} {
  if (row.entryMode === "bulk_kg") {
    const lineTotalNet = Math.max(0, row.bulkLineTotalNet);
    const effectiveUnitCost =
      row.weightKg > 0 ? Math.max(0, Math.round(lineTotalNet / row.weightKg)) : 0;
    return { lineTotalNet, effectiveUnitCost };
  }
  const lineTotalNet = Math.max(0, row.quantity * row.unitCostNet - row.discountNet);
  const effectiveUnitCost =
    row.quantity > 0 ? Math.round(lineTotalNet / row.quantity) : row.unitCostNet;
  return { lineTotalNet, effectiveUnitCost };
}

function applyBulkKgToRow(
  row: EditableReviewRow,
  nextWeightKg: number,
  nextWeightKgInput: string,
  nextBulkLineTotalNet: number,
  matchedProd: LocalProduct | null
): EditableReviewRow {
  const safeTotalNet = Math.max(0, nextBulkLineTotalNet);
  const costPerKg =
    nextWeightKg > 0 ? Math.max(0, Math.round(safeTotalNet / nextWeightKg)) : 0;

  const nextNewSalePrice =
    row.newPricingMode === "margin" && costPerKg > 0
      ? calculateSuggestedGrossFromMarginCLP(costPerKg, row.newTargetMarginPercent)
      : row.newSalePriceGross;

  return {
    ...row,
    entryMode: "bulk_kg",
    unpackToUnits: false,
    weightKg: nextWeightKg,
    weightKgInput: nextWeightKgInput,
    bulkLineTotalNet: safeTotalNet,
    unitCostNet: costPerKg,
    newSalePriceGross: nextNewSalePrice,
    costAlertDismissed:
      matchedProd && costPerKg !== matchedProd.costNet
        ? false
        : row.costAlertDismissed,
  };
}

const MARGIN_PRESETS = [
  { label: "+25%", ratio: 0.25 },
  { label: "+30%", ratio: 0.3 },
  { label: "+40%", ratio: 0.4 },
] as const;

function suggestGrossWithMargin(effectiveCostNet: number, marginRatio: number): number {
  return calculateSuggestedGrossFromMarginCLP(
    effectiveCostNet,
    Math.round(marginRatio * 100),
    true
  );
}

function applyPackUnpackToRow(
  row: EditableReviewRow,
  nextUnpack: boolean,
  nextUnitsPerPack: number,
  matchedProd: LocalProduct | null
): EditableReviewRow {
  const safeUnits = Math.max(1, nextUnitsPerPack);
  const nextQuantity = nextUnpack
    ? row.packQuantity * safeUnits
    : row.packQuantity;
  const nextUnitCostNet = nextUnpack
    ? Math.round(row.packUnitCostNet / safeUnits)
    : row.packUnitCostNet;

  const lineNet = Math.max(0, nextQuantity * nextUnitCostNet - row.discountNet);
  const effectiveUnitCost =
    nextQuantity > 0 ? Math.round(lineNet / nextQuantity) : nextUnitCostNet;

  const nextNewSalePrice =
    row.newPricingMode === "margin" && effectiveUnitCost > 0
      ? calculateSuggestedGrossFromMarginCLP(
          effectiveUnitCost,
          row.newTargetMarginPercent
        )
      : row.newSalePriceGross;

  let nextNewProductName = row.newProductName;
  if (
    nextUnpack &&
    row.cleanUnitName &&
    row.newProductName.trim() === row.rawDescription.trim()
  ) {
    nextNewProductName = row.cleanUnitName;
  } else if (
    !nextUnpack &&
    row.cleanUnitName &&
    row.newProductName.trim() === row.cleanUnitName.trim()
  ) {
    nextNewProductName = row.rawDescription;
  }

  return {
    ...row,
    entryMode: nextUnpack ? "unpack" : "unit",
    unitsPerPack: safeUnits,
    unpackToUnits: nextUnpack,
    quantity: nextQuantity,
    unitCostNet: nextUnitCostNet,
    bulkLineTotalNet: lineNet,
    newSalePriceGross: nextNewSalePrice,
    newProductName: nextNewProductName,
    costAlertDismissed:
      matchedProd && effectiveUnitCost !== matchedProd.costNet
        ? false
        : row.costAlertDismissed,
  };
}

export function InvoiceScannerModal({
  open,
  products,
  initialQueuedInvoice = null,
  onClose,
  onConfirmed,
}: InvoiceScannerModalProps) {
  const [syncState, setSyncState] = useState<SyncEngineState>(getSyncEngineState);
  const [step, setStep] = useState<ScannerStep>("choose");
  const [error, setError] = useState<string | null>(null);
  const [queueSavedNotice, setQueueSavedNotice] = useState<string | null>(null);
  const [queueingOffline, setQueueingOffline] = useState(false);
  const [processingQueuedId, setProcessingQueuedId] = useState<string | null>(
    null
  );
  const [isDragging, setIsDragging] = useState(false);

  const isOfflineNow =
    !syncState.isOnline ||
    (typeof navigator !== "undefined" && !navigator.onLine);

  const queuedInvoices = useLiveQuery(async () => {
    return posDb.queuedInvoices.orderBy("createdAt").reverse().toArray();
  }, []);

  useEffect(() => {
    return subscribeSyncEngine(setSyncState);
  }, []);

  // Estado de archivo / análisis
  const [previewDataUrl, setPreviewDataUrl] = useState<string | null>(null);
  const [uploadedFileName, setUploadedFileName] = useState<string>("");
  const [compressionLabel, setCompressionLabel] = useState<string | null>(null);

  // Estado QR móvil
  const [qrLoading, setQrLoading] = useState(false);
  const [qrSession, setQrSession] = useState<QrSessionInfo | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  // Estado Revisión Humana Obligatoria
  const [supplierName, setSupplierName] = useState("");
  const [supplierRut, setSupplierRut] = useState("");
  const [folioNumber, setFolioNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState("");
  const [rows, setRows] = useState<EditableReviewRow[]>([]);
  const [modelUsed, setModelUsed] = useState("gemini-4-hydrogen");
  const [submittingConfirm, setSubmittingConfirm] = useState(false);
  const [confirmResult, setConfirmResult] =
    useState<ConfirmInvoiceResult | null>(null);

  // Selector de producto existente por fila
  const [pickerRowId, setPickerRowId] = useState<string | null>(null);
  const [pickerQuery, setPickerQuery] = useState("");

  // Escáner de código de barras con cámara trasera
  const [barcodeScanTarget, setBarcodeScanTarget] = useState<{
    tempId: string;
    field: "scan" | "existing" | "new";
  } | null>(null);
  // Cambio de precios en lote desde revisión de factura (ej. variantes con precio sugerido fijo)
  const [invoiceBulkProducts, setInvoiceBulkProducts] = useState<
    LocalProduct[] | null
  >(null);
  const [batchNotice, setBatchNotice] = useState<string | null>(null);
  const offTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map()
  );

  const cameraInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const lastAnalyzeParamsRef = useRef<{
    base64Data: string;
    mimeType: string;
    fileName: string;
    previewUrl: string | null;
    compressionInfo?: string | null;
  } | null>(null);
  const activeAbortRef = useRef<AbortController | null>(null);

  const activeProducts = useMemo(
    () =>
      products
        .filter((p) => p.isActive)
        .sort((a, b) => a.name.localeCompare(b.name, "es-CL")),
    [products]
  );

  const productsById = useMemo(() => {
    const map = new Map<number, LocalProduct>();
    for (const p of products) {
      map.set(p.id, p);
    }
    return map;
  }, [products]);

  const productsByBarcode = useMemo(() => {
    const map = new Map<string, LocalProduct>();
    for (const p of products) {
      if (p.barcode && p.isActive) {
        map.set(p.barcode.trim().toLowerCase(), p);
      }
    }
    return map;
  }, [products]);

  const resetAll = useCallback(() => {
    setStep("choose");
    setError(null);
    setQueueSavedNotice(null);
    setQueueingOffline(false);
    setProcessingQueuedId(null);
    setIsDragging(false);
    setPreviewDataUrl(null);
    setUploadedFileName("");
    setCompressionLabel(null);
    setQrLoading(false);
    setQrSession(null);
    setCopiedUrl(false);
    setSupplierName("");
    setSupplierRut("");
    setFolioNumber("");
    setInvoiceDate("");
    setRows([]);
    setSubmittingConfirm(false);
    setConfirmResult(null);
    setPickerRowId(null);
    setPickerQuery("");
    setBarcodeScanTarget(null);
    setInvoiceBulkProducts(null);
    setBatchNotice(null);
    lastAnalyzeParamsRef.current = null;
    if (activeAbortRef.current) {
      activeAbortRef.current.abort();
      activeAbortRef.current = null;
    }
    for (const t of offTimersRef.current.values()) {
      clearTimeout(t);
    }
    offTimersRef.current.clear();
  }, []);

  useEffect(() => {
    if (!open) {
      resetAll();
    }
  }, [open, resetAll]);

  const analyzeBase64Invoice = useCallback(
    async (params: {
      base64Data: string;
      mimeType: string;
      fileName: string;
      previewUrl: string | null;
      compressionInfo?: string | null;
    }) => {
      if (activeAbortRef.current) {
        activeAbortRef.current.abort();
      }
      const controller = new AbortController();
      activeAbortRef.current = controller;
      lastAnalyzeParamsRef.current = params;

      setError(null);
      setUploadedFileName(params.fileName);
      setPreviewDataUrl(params.previewUrl);
      setCompressionLabel(params.compressionInfo ?? null);
      setStep("analyzing");

      const timeoutId = setTimeout(() => {
        controller.abort();
      }, 60_000);

      try {
        const res = await fetch("/api/invoices/extract", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            base64Data: params.base64Data,
            mimeType: params.mimeType,
          }),
        });

        const data = (await res.json().catch(() => null)) as
          | ExtractedInvoiceDraft
          | { error?: string }
          | null;

        if (!res.ok || !data || !("items" in data)) {
          const serverErr =
            data && "error" in data && data.error
              ? data.error
              : `Error HTTP ${res.status} al analizar la factura con Gemini.`;
          throw new Error(serverErr);
        }

        setSupplierName(data.supplierName || "Proveedor");
        setSupplierRut(
          data.supplierRut ? formatChileanRutLive(data.supplierRut) : ""
        );
        setFolioNumber(data.folioNumber ?? "");
        setInvoiceDate(data.invoiceDate ?? "");
        setModelUsed(data.modelUsed);

        const mappedRows: EditableReviewRow[] = data.items.map((item) => {
          const matchedProd =
            item.suggestedProductId !== null
              ? productsById.get(item.suggestedProductId) ?? null
              : null;

          const isBulkKg = Boolean(
            item.isBulkKg && item.weightKg && item.weightKg > 0
          );
          const unitsPerPack = isBulkKg ? 1 : Math.max(1, item.unitsPerPack ?? 1);
          const unpackToUnits = Boolean(
            !isBulkKg && item.suggestedUnpackToUnits && unitsPerPack > 1
          );
          const entryMode: InvoiceEntryMode = isBulkKg
            ? "bulk_kg"
            : unpackToUnits
              ? "unpack"
              : "unit";
          const weightKg = isBulkKg && item.weightKg ? item.weightKg : 1;
          const finalQty = unpackToUnits
            ? item.quantity * unitsPerPack
            : item.quantity;
          const finalUnitCostNet = unpackToUnits
            ? Math.round(item.unitCostNet / unitsPerPack)
            : item.unitCostNet;

          const bulkLineTotalNet =
            item.lineTotalNet > 0
              ? item.lineTotalNet
              : Math.max(0, finalQty * finalUnitCostNet - item.discountNet);

          const lineNet = isBulkKg
            ? bulkLineTotalNet
            : Math.max(0, finalQty * finalUnitCostNet - item.discountNet);
          const effectiveUnitCost =
            isBulkKg && weightKg > 0
              ? Math.max(0, Math.round(lineNet / weightKg))
              : finalQty > 0
                ? Math.round(lineNet / finalQty)
                : finalUnitCostNet;

          const isDeterministicMatch =
            (item.matchReason === "supplier_alias" ||
              item.matchReason === "barcode") &&
            matchedProd !== null;

          const cleanUnitName = item.cleanUnitName || item.rawDescription;

          return {
            tempId: item.tempId,
            included: true,
            rawCode: item.rawCode,
            rawDescription: item.rawDescription,
            cleanUnitName,
            entryMode,
            weightKg,
            weightKgInput: String(weightKg),
            bulkLineTotalNet,
            packQuantity: item.quantity,
            packUnitCostNet: item.unitCostNet,
            unitsPerPack,
            unpackToUnits,
            unpackFromMemory: !isBulkKg && Boolean(item.unpackFromMemory),
            hasSupplierAlias: Boolean(item.hasSupplierAlias),
            mode: isDeterministicMatch ? "match_existing" : "create_new",
            productId: isDeterministicMatch && matchedProd ? matchedProd.id : null,
            scanBarcodeInput:
              isDeterministicMatch && matchedProd?.barcode
                ? matchedProd.barcode
                : "",
            scanStatus: isDeterministicMatch ? "matched" : "idle",
            costAlertDismissed: false,
            existingBarcode:
              isDeterministicMatch && matchedProd?.barcode
                ? matchedProd.barcode
                : "",
            newProductName:
              unpackToUnits || isBulkKg ? cleanUnitName : item.rawDescription,
            newBarcode: "",
            newSalePriceGross: calculateSuggestedGrossFromMarginCLP(
              effectiveUnitCost,
              30
            ),
            newPricingMode: "margin",
            newTargetMarginPercent: 30,
            newMinStock: isBulkKg ? 0 : 5,
            updateExistingSalePrice: false,
            existingSalePriceGross:
              isDeterministicMatch && matchedProd
                ? matchedProd.salePriceGross
                : item.suggestedSalePriceGross,
            quantity: finalQty,
            unitCostNet: isBulkKg ? effectiveUnitCost : finalUnitCostNet,
            discountNet: isBulkKg ? 0 : item.discountNet,
            matchConfidence: isDeterministicMatch ? item.matchConfidence : 0,
            matchReason: isDeterministicMatch ? item.matchReason : "none",
            candidates: [],
            offLoading: false,
            offSuggestedName: null,
            offCheckedBarcode: null,
          };
        });

        setRows(mappedRows);
        setStep("review");
      } catch (err) {
        const isAbort =
          err instanceof Error &&
          (err.name === "AbortError" ||
            err.message.toLowerCase().includes("aborted"));
        setError(
          isAbort
            ? "La lectura de la factura tardó más de 60 segundos (timeout). Presiona Reintentar o toma una foto más nítida."
            : err instanceof Error
              ? err.message
              : "Error desconocido al analizar la factura con Gemini."
        );
        setStep("choose");
      } finally {
        clearTimeout(timeoutId);
        if (activeAbortRef.current === controller) {
          activeAbortRef.current = null;
        }
      }
    },
    [productsById]
  );

  // Manejo de archivo directo (cámara / file picker / drag&drop)
  // Si el navegador está sin internet, comprime y guarda la factura en Dexie.js (Facturas en cola).
  const handleDirectFile = useCallback(
    async (file: File) => {
      setError(null);
      setQueueSavedNotice(null);
      const offlineAtUpload =
        (typeof navigator !== "undefined" && !navigator.onLine) ||
        !syncState.isOnline;

      try {
        if (offlineAtUpload) {
          setQueueingOffline(true);
        }
        const prepared = await prepareInvoiceFile(file);
        const compressionInfo =
          prepared.compressedSizeKB < prepared.originalSizeKB
            ? `Imagen optimizada: ${prepared.originalSizeKB} KB → ${prepared.compressedSizeKB} KB`
            : `${prepared.compressedSizeKB} KB`;

        if (offlineAtUpload) {
          await enqueueOfflineInvoice({
            fileName: prepared.fileName,
            mimeType: prepared.mimeType,
            base64Data: prepared.base64Data,
            previewDataUrl: prepared.previewDataUrl,
            compressionLabel: compressionInfo,
          });
          setQueueSavedNotice(
            `"${prepared.fileName}" guardada en Facturas en cola (${compressionInfo}). Podrás procesarla con Gemini en 1 clic apenas vuelva internet.`
          );
          return;
        }

        setProcessingQueuedId(null);
        await analyzeBase64Invoice({
          base64Data: prepared.base64Data,
          mimeType: prepared.mimeType,
          fileName: prepared.fileName,
          previewUrl: prepared.previewDataUrl,
          compressionInfo,
        });
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : "No se pudo procesar el archivo seleccionado."
        );
      } finally {
        setQueueingOffline(false);
      }
    },
    [analyzeBase64Invoice, syncState.isOnline]
  );

  const handleProcessQueuedInvoice = useCallback(
    (qi: LocalQueuedInvoice) => {
      setQueueSavedNotice(null);
      setProcessingQueuedId(qi.id);
      void analyzeBase64Invoice({
        base64Data: qi.base64Data,
        mimeType: qi.mimeType,
        fileName: qi.fileName,
        previewUrl: qi.previewDataUrl,
        compressionInfo: qi.compressionLabel,
      });
    },
    [analyzeBase64Invoice]
  );

  const autoStartedQueueRef = useRef<string | null>(null);
  useEffect(() => {
    if (!open) {
      autoStartedQueueRef.current = null;
      return;
    }
    if (
      initialQueuedInvoice &&
      autoStartedQueueRef.current !== initialQueuedInvoice.id &&
      !isOfflineNow
    ) {
      autoStartedQueueRef.current = initialQueuedInvoice.id;
      handleProcessQueuedInvoice(initialQueuedInvoice);
    }
  }, [open, initialQueuedInvoice, isOfflineNow, handleProcessQueuedInvoice]);

  function handleFileInputChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) {
      void handleDirectFile(file);
    }
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void handleDirectFile(file);
    }
  }

  // Generar Código QR temporal para subir desde el celular
  const handleStartQrSession = useCallback(async () => {
    setError(null);
    setQrLoading(true);
    try {
      const res = await fetch("/api/invoices/qr-session", {
        method: "POST",
        cache: "no-store",
      });
      const data = (await res.json().catch(() => null)) as
        | QrSessionInfo
        | { error?: string }
        | null;

      if (!res.ok || !data || !("token" in data)) {
        throw new Error(
          (data && "error" in data && data.error) ||
            "No fue posible generar el código QR."
        );
      }

      setQrSession(data);
      setStep("qr_waiting");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "No se pudo iniciar la sesión QR."
      );
    } finally {
      setQrLoading(false);
    }
  }, []);

  // Polling automático mientras el PC espera la foto desde el celular
  useEffect(() => {
    if (!open || step !== "qr_waiting" || !qrSession) return;

    let cancelled = false;
    const poll = async () => {
      try {
        const res = await fetch(
          `/api/invoices/qr-session/${qrSession.token}`,
          { cache: "no-store" }
        );
        if (!res.ok || cancelled) return;

        const state = (await res.json()) as { status: string };
        if (state.status === "uploaded") {
          const consumeRes = await fetch(
            `/api/invoices/qr-session/${qrSession.token}?consume=1`,
            { cache: "no-store" }
          );
          if (!consumeRes.ok || cancelled) return;

          const payload = (await consumeRes.json()) as {
            status: string;
            fileName?: string;
            mimeType?: string;
            base64Data?: string | null;
          };

          if (payload.base64Data && payload.mimeType) {
            const previewUrl =
              payload.mimeType === "application/pdf"
                ? null
                : `data:${payload.mimeType};base64,${payload.base64Data}`;

            await analyzeBase64Invoice({
              base64Data: payload.base64Data,
              mimeType: payload.mimeType,
              fileName: payload.fileName ?? "factura-celular.jpg",
              previewUrl,
              compressionInfo: "Recibida automáticamente desde tu celular",
            });
          }
        } else if (state.status === "expired") {
          setError("El código QR expiró. Genera uno nuevo para continuar.");
          setStep("choose");
        }
      } catch {
        // Ignorar errores transitorios de polling
      }
    };

    const intervalId = setInterval(() => {
      void poll();
    }, 2000);

    return () => {
      cancelled = true;
      clearInterval(intervalId);
    };
  }, [open, step, qrSession, analyzeBase64Invoice]);

  // Helpers de edición de filas en Revisión Humana
  const updateRow = useCallback(
    (tempId: string, updater: (row: EditableReviewRow) => EditableReviewRow) => {
      setRows((prev) =>
        prev.map((row) => (row.tempId === tempId ? updater(row) : row))
      );
    },
    []
  );

  // Consulta Open Food Facts por código de barras para sugerir el nombre oficial
  const triggerOpenFoodFactsLookup = useCallback(
    (tempId: string, rawBarcode: string, immediate = false) => {
      const clean = rawBarcode.trim();
      const existingTimer = offTimersRef.current.get(tempId);
      if (existingTimer) {
        clearTimeout(existingTimer);
        offTimersRef.current.delete(tempId);
      }

      if (clean.length < 8) {
        updateRow(tempId, (r) => ({
          ...r,
          offLoading: false,
          offSuggestedName: null,
          offCheckedBarcode: null,
        }));
        return;
      }

      const runLookup = async () => {
        updateRow(tempId, (r) => ({
          ...r,
          offLoading: true,
          offSuggestedName: null,
        }));
        const res = await lookupBarcodeProductName(clean);
        updateRow(tempId, (r) => {
          // Solo aplicar si el código actual de la fila sigue siendo el consultado
          if (r.newBarcode.trim() !== clean) {
            return { ...r, offLoading: false };
          }
          return {
            ...r,
            offLoading: false,
            offSuggestedName: res.found ? (res.suggestedName ?? null) : null,
            offCheckedBarcode: clean,
          };
        });
      };

      if (immediate) {
        void runLookup();
      } else {
        const t = setTimeout(() => {
          offTimersRef.current.delete(tempId);
          void runLookup();
        }, 550);
        offTimersRef.current.set(tempId, t);
      }
    },
    [updateRow]
  );

  function addManualRow() {
    setRows((prev) => [
      ...prev,
      {
        tempId: `manual-${generateUUID().slice(0, 8)}`,
        included: true,
        rawCode: null,
        rawDescription: "Producto ingresado manualmente",
        cleanUnitName: "",
        entryMode: "unit",
        weightKg: 1,
        weightKgInput: "1",
        bulkLineTotalNet: 0,
        packQuantity: 1,
        packUnitCostNet: 0,
        unitsPerPack: 1,
        unpackToUnits: false,
        unpackFromMemory: false,
        hasSupplierAlias: false,
        mode: "create_new",
        productId: null,
        scanBarcodeInput: "",
        scanStatus: "idle",
        costAlertDismissed: false,
        existingBarcode: "",
        newProductName: "",
        newBarcode: "",
        newSalePriceGross: 0,
        newPricingMode: "margin",
        newTargetMarginPercent: 30,
        newMinStock: 5,
        updateExistingSalePrice: false,
        existingSalePriceGross: 0,
        quantity: 1,
        unitCostNet: 0,
        discountNet: 0,
        matchConfidence: 0,
        matchReason: "none",
        candidates: [],
        offLoading: false,
        offSuggestedName: null,
        offCheckedBarcode: null,
      },
    ]);
  }

  function selectExistingProductForRow(tempId: string, product: LocalProduct) {
    updateRow(tempId, (row) => {
      return {
        ...row,
        mode: "match_existing",
        productId: product.id,
        scanBarcodeInput: product.barcode ?? row.scanBarcodeInput,
        scanStatus: "matched",
        existingBarcode: product.barcode ?? "",
        existingSalePriceGross: product.salePriceGross,
        updateExistingSalePrice: false,
        costAlertDismissed: false,
      };
    });
    setPickerRowId(null);
    setPickerQuery("");
  }

  /**
   * Asociación directa por pistola láser USB o cámara:
   * - Si el código existe en el catálogo local, vincula automáticamente al producto existente
   *   (conservando su nombre, precio actual y guardando el alias del proveedor al confirmar).
   * - Si no existe y el escaneo se confirmó (Enter / cámara / blur), lo marca automáticamente
   *   como "Producto Nuevo" con el código ya asignado y consulta Open Food Facts.
   */
  function handlePhysicalBarcodeScan(
    tempId: string,
    rawCode: string,
    commitNotFound: boolean
  ) {
    const clean = rawCode.trim();
    if (!clean) {
      updateRow(tempId, (r) => ({
        ...r,
        scanBarcodeInput: rawCode,
        scanStatus: r.mode === "match_existing" && r.productId ? "matched" : "idle",
      }));
      return;
    }

    const found = productsByBarcode.get(clean.toLowerCase()) ?? null;
    if (found) {
      updateRow(tempId, (r) => ({
        ...r,
        mode: "match_existing",
        productId: found.id,
        scanBarcodeInput: clean,
        scanStatus: "matched",
        matchReason: "barcode",
        existingBarcode: found.barcode ?? clean,
        existingSalePriceGross: found.salePriceGross,
        updateExistingSalePrice: false,
        costAlertDismissed: false,
      }));
      return;
    }

    if (commitNotFound) {
      updateRow(tempId, (r) => {
        const { effectiveUnitCost } = getRowFinancials(r);
        return {
          ...r,
          mode: "create_new",
          productId: null,
          scanBarcodeInput: clean,
          scanStatus: "not_found",
          matchReason: "none",
          newBarcode: clean,
          newProductName:
            r.newProductName.trim() || r.cleanUnitName || r.rawDescription,
          newSalePriceGross:
            r.newSalePriceGross > 0
              ? r.newSalePriceGross
              : suggestGrossWithMargin(effectiveUnitCost, 0.3),
        };
      });
      triggerOpenFoodFactsLookup(tempId, clean, true);
    } else {
      updateRow(tempId, (r) => ({
        ...r,
        scanBarcodeInput: rawCode,
        scanStatus: "idle",
      }));
    }
  }

  // Productos existentes en la factura cuyo costo neto varió respecto al catálogo
  const costChangedExistingProducts = useMemo(() => {
    const map = new Map<number, LocalProduct>();
    for (const row of rows) {
      if (!row.included || row.mode !== "match_existing" || !row.productId) {
        continue;
      }
      const prod = productsById.get(row.productId);
      if (!prod) continue;
      const { effectiveUnitCost } = getRowFinancials(row);
      if (effectiveUnitCost !== prod.costNet) {
        map.set(prod.id, prod);
      }
    }
    return Array.from(map.values());
  }, [rows, productsById]);

  // Totales en vivo de los ítems incluidos
  const reviewTotals = useMemo(() => {
    const includedRows = rows.filter((r) => r.included);
    let netTotal = 0;
    let totalUnits = 0;
    let existingCount = 0;
    let newCount = 0;

    for (const row of includedRows) {
      const { lineTotalNet } = getRowFinancials(row);
      netTotal += lineTotalNet;
      totalUnits +=
        row.entryMode === "bulk_kg"
          ? Math.max(1, Math.round(row.weightKg))
          : row.quantity;
      if (row.mode === "match_existing") existingCount += 1;
      else newCount += 1;
    }

    const { taxAmount, grossAmount } = calculateGrossFromNetCLP(netTotal);
    return {
      includedCount: includedRows.length,
      existingCount,
      newCount,
      totalUnits,
      netTotal,
      taxTotal: taxAmount,
      grossTotal: grossAmount,
    };
  }, [rows]);

  // Confirmación atómica Etapa 2 (Human-in-the-Loop)
  async function handleConfirmInvoice() {
    setError(null);
    const trimmedSupplier = supplierName.trim();
    if (!trimmedSupplier) {
      setError("Ingresa el nombre del proveedor antes de confirmar.");
      return;
    }

    const includedRows = rows.filter((r) => r.included);
    if (includedRows.length === 0) {
      setError("Debes dejar al menos 1 producto seleccionado para ingresar.");
      return;
    }

    const payloadItems: ConfirmInvoiceItemInput[] = [];

    for (let i = 0; i < includedRows.length; i++) {
      const row = includedRows[i];
      const isBulkKg = row.entryMode === "bulk_kg";
      const { lineTotalNet, effectiveUnitCost } = getRowFinancials(row);

      if (isBulkKg) {
        if (row.weightKg <= 0) {
          setError(
            `La fila #${i + 1} ("${row.rawDescription}") está en modo Por Kilo: ingresa los kilos facturados mayores a 0.`
          );
          return;
        }
      } else if (row.quantity <= 0) {
        setError(`La fila #${i + 1} debe tener cantidad mayor a 0.`);
        return;
      }

      const sendQuantity = isBulkKg
        ? Math.max(1, Math.round(row.weightKg))
        : row.quantity;
      const sendUnitCostNet = isBulkKg ? effectiveUnitCost : row.unitCostNet;
      const sendDiscountNet = isBulkKg ? 0 : row.discountNet;

      if (row.mode === "match_existing") {
        if (!row.productId) {
          setError(
            `La fila #${i + 1} ("${row.rawDescription}") está en modo Asociar Existente pero no tiene producto seleccionado.`
          );
          return;
        }
        const currentProd = productsById.get(row.productId);
        const trimmedExistingBarcode = row.existingBarcode.trim();
        const barcodeChanged =
          trimmedExistingBarcode.length > 0 &&
          trimmedExistingBarcode !== (currentProd?.barcode ?? "");

        payloadItems.push({
          mode: "match_existing",
          productId: row.productId,
          rawCode: row.rawCode,
          rawDescription: row.rawDescription,
          quantity: sendQuantity,
          unitCostNet: sendUnitCostNet,
          discountNet: sendDiscountNet,
          unitsPerPack: isBulkKg ? 1 : row.unitsPerPack,
          unpackToUnits: isBulkKg ? false : row.unpackToUnits,
          ...(isBulkKg
            ? {
                isBulkKg: true,
                weightKg: row.weightKg,
                lineTotalNetOverride: lineTotalNet,
              }
            : {}),
          ...(barcodeChanged ? { newBarcode: trimmedExistingBarcode } : {}),
          ...(row.updateExistingSalePrice
            ? { newSalePriceGross: row.existingSalePriceGross }
            : {}),
        });
      } else {
        const cleanName = row.newProductName.trim();
        if (!cleanName) {
          setError(
            `La fila #${i + 1} es un Producto Nuevo: escribe su nombre para crearlo.`
          );
          return;
        }
        if (row.newSalePriceGross <= 0) {
          setError(
            `Define un precio de venta con IVA mayor a $0 para el producto nuevo "${cleanName}".`
          );
          return;
        }
        payloadItems.push({
          mode: "create_new",
          rawCode: row.rawCode,
          rawDescription: row.rawDescription || cleanName,
          newProductName: cleanName,
          newBarcode: row.newBarcode.trim() || null,
          newSalePriceGross: row.newSalePriceGross,
          newPricingMode: row.newPricingMode,
          newTargetMarginPercent: row.newTargetMarginPercent,
          newMinStock: isBulkKg ? 0 : row.newMinStock,
          quantity: sendQuantity,
          unitCostNet: sendUnitCostNet,
          discountNet: sendDiscountNet,
          unitsPerPack: isBulkKg ? 1 : row.unitsPerPack,
          unpackToUnits: isBulkKg ? false : row.unpackToUnits,
          ...(isBulkKg
            ? {
                isBulkKg: true,
                weightKg: row.weightKg,
                lineTotalNetOverride: lineTotalNet,
              }
            : {}),
        });
      }
    }

    setSubmittingConfirm(true);
    try {
      const res = await fetch("/api/invoices/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          supplierName: trimmedSupplier,
          supplierRut: supplierRut.trim() || null,
          folioNumber: folioNumber.trim() || null,
          invoiceDate: invoiceDate.trim() || null,
          items: payloadItems,
        }),
      });

      const data = (await res.json().catch(() => null)) as
        | ConfirmInvoiceResult
        | { error?: string }
        | null;

      if (!res.ok || !data || !("invoiceId" in data)) {
        throw new Error(
          (data && "error" in data && data.error) ||
            "No fue posible ingresar la factura al inventario."
        );
      }

      // Si esta factura provenía de la cola offline, eliminarla de Dexie.js tras confirmarse en Neon
      if (processingQueuedId) {
        await removeQueuedInvoice(processingQueuedId);
        setProcessingQueuedId(null);
      }

      // Refrescar espejo local Dexie.js inmediatamente para /inventario y /caja
      await pullCatalogDelta();

      setConfirmResult(data);
      setStep("success");
      onConfirmed(data);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Error guardando la factura en Neon."
      );
    } finally {
      setSubmittingConfirm(false);
    }
  }

  const pickerRow = pickerRowId
    ? rows.find((r) => r.tempId === pickerRowId) ?? null
    : null;

  const filteredPickerProducts = useMemo(() => {
    const q = pickerQuery
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .trim();

    if (!q) return activeProducts;
    return activeProducts.filter((p) => {
      const nameNorm = p.name
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase();
      return (
        nameNorm.includes(q) ||
        (p.barcode !== null && p.barcode.toLowerCase().includes(q))
      );
    });
  }, [activeProducts, pickerQuery]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-2 sm:p-4 backdrop-blur-[2px]">
      <div
        className={`flex max-h-[95vh] w-full flex-col overflow-hidden rounded-2xl bg-white shadow-2xl ${
          step === "review" ? "max-w-[1440px]" : "max-w-3xl"
        }`}
      >
        {/* Cabecera del Modal */}
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-900 px-5 py-4 text-white">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500 text-slate-950">
              <Sparkles className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-black sm:text-lg">
                {step === "choose" && "Escanear Factura de Proveedor con IA"}
                {step === "qr_waiting" && "Subir Factura desde tu Celular"}
                {step === "analyzing" && "Analizando Factura con Gemini IA"}
                {step === "review" && "Revisión Humana Obligatoria — Ingreso a Stock"}
                {step === "success" && "¡Factura Ingresada al Inventario!"}
              </h2>
              <p className="text-xs text-slate-300">
                {step === "review"
                  ? `Extraído con ${modelUsed} • Nada modifica el stock hasta que presiones Confirmar`
                  : "Extracción automática de proveedor, productos, cantidades y costos netos CLP"}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-lg p-2 text-slate-300 hover:bg-slate-800 hover:text-white"
            aria-label="Cerrar escáner de factura"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Inputs ocultos de captura directa */}
        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          onChange={handleFileInputChange}
          className="hidden"
        />
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*,application/pdf"
          onChange={handleFileInputChange}
          className="hidden"
        />

        {/* Banner de error global con botón Reintentar */}
        {error && (
          <div className="flex flex-wrap items-center gap-3 border-b-2 border-red-300 bg-red-50 px-5 py-3.5 text-sm font-semibold text-red-900">
            <AlertTriangle className="h-5 w-5 shrink-0 text-red-600" />
            <span className="min-w-[200px] flex-1">{error}</span>
            <div className="flex items-center gap-2">
              {step === "choose" && lastAnalyzeParamsRef.current && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      if (lastAnalyzeParamsRef.current) {
                        void analyzeBase64Invoice(lastAnalyzeParamsRef.current);
                      }
                    }}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-black text-white shadow-xs hover:bg-red-700"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Reintentar
                  </button>
                  {!processingQueuedId && (
                    <button
                      type="button"
                      onClick={() => {
                        const params = lastAnalyzeParamsRef.current;
                        if (!params) return;
                        void (async () => {
                          await enqueueOfflineInvoice({
                            fileName: params.fileName,
                            mimeType: params.mimeType,
                            base64Data: params.base64Data,
                            previewDataUrl: params.previewUrl,
                            compressionLabel: params.compressionInfo ?? null,
                          });
                          setError(null);
                          setQueueSavedNotice(
                            `"${params.fileName}" guardada en Facturas en cola para procesarla luego.`
                          );
                        })();
                      }}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-red-300 bg-white px-3 py-1.5 text-xs font-extrabold text-red-800 hover:bg-red-100"
                    >
                      <Clock className="h-3.5 w-3.5" />
                      Guardar en cola
                    </button>
                  )}
                </>
              )}
              <button
                type="button"
                onClick={() => setError(null)}
                className="cursor-pointer rounded p-1 text-red-700 hover:bg-red-100"
                aria-label="Cerrar error"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {/* PASO 1: Elegir método (Foto/Archivo directo, Código QR móvil o Cola Offline) */}
        {step === "choose" && (
          <div className="space-y-4 overflow-y-auto p-5">
            {isOfflineNow && (
              <div className="flex items-start gap-3 rounded-2xl border-2 border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
                <WifiOff className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
                <div>
                  <div className="font-black">
                    Sin internet — Modo Cola Offline activado
                  </div>
                  <p className="mt-0.5 text-xs text-amber-900">
                    Toma o sube las fotos de tus facturas igual. Se comprimirán
                    y guardarán en este equipo en{" "}
                    <strong>Facturas en cola</strong> para procesarlas con
                    Gemini en 1 clic apenas vuelva la conexión.
                  </p>
                </div>
              </div>
            )}

            {queueSavedNotice && (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-xs font-bold text-emerald-900">
                <span className="flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                  <span>{queueSavedNotice}</span>
                </span>
                <button
                  type="button"
                  onClick={() => setQueueSavedNotice(null)}
                  className="cursor-pointer rounded p-1 text-emerald-700 hover:bg-emerald-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {/* Opción A: Tomar foto / subir archivo directo */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={handleDrop}
                className={`flex flex-col justify-between rounded-2xl border-2 p-5 transition-colors ${
                  isDragging
                    ? "border-emerald-500 bg-emerald-50"
                    : "border-slate-200 bg-slate-50/70"
                }`}
              >
                <div>
                  <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
                    <Camera className="h-6 w-6" />
                  </div>
                  <h3 className="mt-3 text-lg font-black text-slate-900">
                    {isOfflineNow
                      ? "1. Tomar Foto o Guardar en Cola Offline"
                      : "1. Tomar Foto o Subir Archivo"}
                  </h3>
                  <p className="mt-1 text-sm text-slate-600">
                    {isOfflineNow
                      ? "Las fotos se comprimen y quedan guardadas en este equipo sin perderlas."
                      : "Ideal si estás en celular/tablet o si ya tienes la foto o PDF de la factura en este computador."}
                  </p>
                </div>

                <div className="mt-5 space-y-2.5">
                  <button
                    type="button"
                    disabled={queueingOffline}
                    onClick={() => cameraInputRef.current?.click()}
                    className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-3.5 text-sm font-extrabold text-white shadow-xs hover:bg-emerald-700 disabled:opacity-60"
                  >
                    {queueingOffline ? (
                      <Loader2 className="h-5 w-5 animate-spin" />
                    ) : (
                      <Camera className="h-5 w-5" />
                    )}
                    {queueingOffline
                      ? "Comprimiendo y guardando..."
                      : isOfflineNow
                        ? "Tomar Foto y Encolar Offline"
                        : "Tomar Foto con Cámara"}
                  </button>

                  <button
                    type="button"
                    disabled={queueingOffline}
                    onClick={() => fileInputRef.current?.click()}
                    className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl border-2 border-dashed border-slate-300 bg-white px-4 py-3.5 text-sm font-bold text-slate-700 hover:border-emerald-500 hover:text-emerald-800 disabled:opacity-60"
                  >
                    <FileUp className="h-5 w-5" />
                    {isOfflineNow
                      ? "Elegir Foto o PDF para Encolar"
                      : "Elegir Foto o PDF (o arrastra aquí)"}
                  </button>
                </div>
              </div>

              {/* Opción B: Subir desde mi celular con Código QR */}
              <div className="flex flex-col justify-between rounded-2xl border-2 border-sky-200 bg-sky-50/60 p-5">
                <div>
                  <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-sky-100 text-sky-700">
                    <Smartphone className="h-6 w-6" />
                  </div>
                  <h3 className="mt-3 text-lg font-black text-slate-900">
                    2. Usar mi Celular con Código QR
                  </h3>
                  <p className="mt-1 text-sm text-slate-600">
                    ¿Estás en el computador del almacén? Escanea el QR con tu
                    celular, toma la foto a la factura y llegará aquí sola, sin
                    WhatsApp ni correos.
                  </p>
                </div>

                <div className="mt-5 space-y-2.5">
                  <button
                    type="button"
                    disabled={qrLoading || isOfflineNow}
                    onClick={() => void handleStartQrSession()}
                    className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-3.5 text-sm font-extrabold text-white shadow-xs hover:bg-slate-800 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-500"
                  >
                    {qrLoading ? (
                      <Loader2 className="h-5 w-5 animate-spin" />
                    ) : (
                      <QrCode className="h-5 w-5" />
                    )}
                    {isOfflineNow
                      ? "Código QR requiere internet"
                      : qrLoading
                        ? "Generando código QR..."
                        : "Generar Código QR para mi Celular"}
                  </button>

                  <div className="rounded-xl bg-white/80 px-3 py-2 text-center text-xs font-medium text-sky-900">
                    {isOfflineNow
                      ? "Usa la opción 1 para guardar fotos offline en este equipo"
                      : "Código temporal válido por 15 minutos • Sin iniciar sesión"}
                  </div>
                </div>
              </div>
            </div>

            {/* Sección: Facturas en cola (esperando internet) */}
            {queuedInvoices && queuedInvoices.length > 0 && (
              <div className="rounded-2xl border-2 border-sky-200 bg-sky-50/70 p-4">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="flex items-center gap-2 text-sm font-black text-sky-950">
                    <Clock className="h-4 w-4 text-sky-700" />
                    Facturas en cola ({queuedInvoices.length}){" "}
                    {isOfflineNow ? "(esperando internet)" : "(listas para IA)"}
                  </h4>
                  <span className="text-[11px] font-semibold text-sky-800">
                    Guardadas en Dexie.js
                  </span>
                </div>

                <div className="mt-3 space-y-2">
                  {queuedInvoices.map((qi) => (
                    <div
                      key={qi.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-200 bg-white p-2.5"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        {qi.previewDataUrl ? (
                          /* eslint-disable-next-line @next/next/no-img-element */
                          <img
                            src={qi.previewDataUrl}
                            alt={qi.fileName}
                            className="h-11 w-11 shrink-0 rounded-lg border border-slate-200 object-cover"
                          />
                        ) : (
                          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
                            <FileText className="h-5 w-5" />
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="truncate text-xs font-extrabold text-slate-900">
                            {qi.fileName}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {formatDateTimeCL(qi.createdAt)}
                            {qi.compressionLabel
                              ? ` • ${qi.compressionLabel}`
                              : ""}
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isOfflineNow}
                          onClick={() => handleProcessQueuedInvoice(qi)}
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-black text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500"
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                          {isOfflineNow
                            ? "Esperando internet"
                            : "Procesar con Gemini"}
                        </button>
                        <button
                          type="button"
                          onClick={() => void removeQueuedInvoice(qi.id)}
                          title="Eliminar factura en cola"
                          className="cursor-pointer rounded-lg border border-slate-200 p-1.5 text-slate-400 hover:border-red-200 hover:bg-red-50 hover:text-red-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* PASO 1B: Esperando foto desde celular con Código QR */}
        {step === "qr_waiting" && qrSession && (
          <div className="flex flex-col items-center gap-5 overflow-y-auto p-6 text-center">
            <div className="rounded-2xl border-4 border-slate-900 bg-white p-3 shadow-lg">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={qrSession.qrDataUrl}
                alt="Código QR para subir factura desde celular"
                className="h-60 w-60 sm:h-64 sm:w-64"
              />
            </div>

            <div className="inline-flex items-center gap-2 rounded-full bg-emerald-100 px-4 py-1.5 text-sm font-extrabold text-emerald-800">
              <span className="h-2.5 w-2.5 animate-ping rounded-full bg-emerald-600" />
              Esperando la foto desde tu celular...
            </div>

            <ol className="max-w-md space-y-2 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-left text-sm text-slate-700">
              <li>
                <strong className="text-slate-950">1.</strong> Abre la{" "}
                <strong>cámara de tu celular</strong> y apunta a este código QR.
              </li>
              <li>
                <strong className="text-slate-950">2.</strong> Toca el enlace y
                presiona el botón gigante{" "}
                <strong>&ldquo;Tomar Foto a la Factura&rdquo;</strong>.
              </li>
              <li>
                <strong className="text-slate-950">3.</strong> ¡Listo! Esta
                pantalla analizará la factura automáticamente en segundos.
              </li>
            </ol>

            {qrSession.usedLanFallback && (
              <p className="max-w-md rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs font-medium text-amber-900">
                Conecta tu celular al <strong>mismo Wi-Fi</strong> que este
                computador para abrir el enlace local.
              </p>
            )}

            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard.writeText(qrSession.uploadUrl);
                  setCopiedUrl(true);
                  setTimeout(() => setCopiedUrl(false), 2500);
                }}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
              >
                {copiedUrl ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-600" />
                    Enlace copiado
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    Copiar enlace móvil
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => void handleStartQrSession()}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Nuevo QR
              </button>

              <button
                type="button"
                onClick={() => setStep("choose")}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-slate-100 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-200"
              >
                Volver
              </button>
            </div>
          </div>
        )}

        {/* PASO 2: Analizando con Gemini 4 Hydrogen */}
        {step === "analyzing" && (
          <div className="flex flex-col items-center gap-5 p-8 text-center">
            {previewDataUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={previewDataUrl}
                alt="Factura capturada"
                className="max-h-56 rounded-xl border border-slate-200 object-contain shadow-sm"
              />
            ) : (
              <div className="flex h-24 w-24 items-center justify-center rounded-2xl bg-slate-100 text-slate-600">
                <FileText className="h-12 w-12" />
              </div>
            )}

            <div className="flex items-center gap-3">
              <Loader2 className="h-7 w-7 animate-spin text-emerald-600" />
              <div className="text-left">
                <div className="text-base font-black text-slate-900">
                  Leyendo factura con Gemini IA (máx. 60 s)...
                </div>
                <div className="text-xs text-slate-500">
                  Extrayendo proveedor, productos, cantidades y costos netos CLP
                  y buscando coincidencias en tu catálogo...
                </div>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <span className="text-xs font-medium text-slate-400">
                {uploadedFileName}
                {compressionLabel ? ` • ${compressionLabel}` : ""}
              </span>
              <button
                type="button"
                onClick={() => {
                  activeAbortRef.current?.abort();
                  setStep("choose");
                }}
                className="cursor-pointer rounded-lg border border-slate-300 bg-white px-3 py-1 text-xs font-bold text-slate-600 hover:bg-slate-100"
              >
                Cancelar
              </button>
            </div>
          </div>
        )}

        {/* PASO 3: PANTALLA DE REVISIÓN HUMANA OBLIGATORIA */}
        {step === "review" && (
          <>
            <div className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-5">
              {/* Banner Human-in-the-Loop */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
                <div className="flex items-center gap-2.5">
                  <AlertTriangle className="h-5 w-5 shrink-0 text-amber-600" />
                  <span>
                    <strong>Revisión Humana Obligatoria:</strong> Revisa las
                    cantidades, costos netos y asociación de productos antes de
                    ingresar al inventario.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setStep("choose")}
                  className="cursor-pointer rounded-lg border border-amber-400 bg-white px-3 py-1.5 text-xs font-bold text-amber-950 hover:bg-amber-100"
                >
                  Escanear otra foto
                </button>
              </div>

              {/* Cabecera editable de la Factura */}
              <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:grid-cols-2 lg:grid-cols-5">
                <div className="lg:col-span-2">
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Proveedor *
                  </label>
                  <input
                    type="text"
                    value={supplierName}
                    onChange={(e) => setSupplierName(e.target.value)}
                    placeholder="Ej. Distribuidora Central SpA"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-bold text-slate-900 focus:border-emerald-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    RUT Proveedor
                  </label>
                  <input
                    type="text"
                    maxLength={12}
                    value={supplierRut}
                    onChange={(e) =>
                      setSupplierRut(formatChileanRutLive(e.target.value))
                    }
                    placeholder="Ej. 76.543.210-K"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    N° Folio / Factura
                  </label>
                  <input
                    type="text"
                    value={folioNumber}
                    onChange={(e) => setFolioNumber(e.target.value)}
                    placeholder="Ej. 145820"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Fecha Factura
                  </label>
                  <input
                    type="date"
                    value={invoiceDate}
                    onChange={(e) => setInvoiceDate(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                  />
                </div>
              </div>

              {/* Lista / Tabla editable de ítems */}
              <div className="space-y-3">
                {batchNotice && (
                  <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 py-2.5 text-xs font-bold text-emerald-900">
                    <span>{batchNotice}</span>
                    <button
                      type="button"
                      onClick={() => setBatchNotice(null)}
                      className="cursor-pointer rounded p-1 hover:bg-emerald-100"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}

                {costChangedExistingProducts.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-950">
                    <div className="flex items-center gap-2">
                      <TrendingUp className="h-4 w-4 shrink-0 text-rose-600" />
                      <span>
                        <strong>
                          {costChangedExistingProducts.length}{" "}
                          {costChangedExistingProducts.length === 1
                            ? "producto existente cambió"
                            : "productos existentes cambiaron"}{" "}
                          de costo neto
                        </strong>{" "}
                        en esta factura. Revisa los precios sugeridos o ajusta
                        variantes en lote.
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setInvoiceBulkProducts(costChangedExistingProducts)
                      }
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-extrabold text-white hover:bg-slate-800"
                    >
                      <Tag className="h-3.5 w-3.5" />
                      Cambiar Precios en Lote
                    </button>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-black text-slate-900">
                    Productos Detectados ({rows.length})
                  </h3>
                  <button
                    type="button"
                    onClick={addManualRow}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Agregar línea manual
                  </button>
                </div>

                {rows.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-8 text-center text-sm text-slate-600">
                    No se detectaron líneas de productos. Puedes agregar líneas
                    manualmente o escanear una foto más clara.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {rows.map((row, idx) => {
                      const { lineTotalNet, effectiveUnitCost } =
                        getRowFinancials(row);
                      const isBulkKg = row.entryMode === "bulk_kg";
                      const linkedProduct =
                        row.productId !== null
                          ? productsById.get(row.productId) ?? null
                          : null;
                      const newProdMargin = calculateSurchargeOverGrossCost(
                        effectiveUnitCost,
                        row.newSalePriceGross
                      );

                      return (
                        <div
                          key={row.tempId}
                          className={`rounded-2xl border-2 p-4 transition-colors ${
                            !row.included
                              ? "border-slate-200 bg-slate-100/70 opacity-60"
                              : row.mode === "match_existing"
                                ? "border-emerald-200 bg-white shadow-2xs"
                                : "border-sky-200 bg-sky-50/30 shadow-2xs"
                          }`}
                        >
                          {/* Fila superior: Checkbox + texto detectado + selector modo + borrar */}
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="flex items-start gap-3">
                              <input
                                type="checkbox"
                                checked={row.included}
                                onChange={(e) =>
                                  updateRow(row.tempId, (r) => ({
                                    ...r,
                                    included: e.target.checked,
                                  }))
                                }
                                className="mt-1 h-5 w-5 cursor-pointer rounded accent-emerald-600"
                                aria-label="Incluir línea"
                              />
                              <div>
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[11px] font-black text-slate-700">
                                    #{idx + 1}
                                  </span>
                                  <span className="text-sm font-extrabold text-slate-900">
                                    {row.rawDescription}
                                  </span>
                                  {row.rawCode && (
                                    <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-600">
                                      Cód: {row.rawCode}
                                    </span>
                                  )}
                                  {row.matchReason === "supplier_alias" && (
                                    <span className="rounded-full bg-purple-100 px-2.5 py-0.5 text-[11px] font-bold text-purple-800">
                                      Alias del proveedor
                                    </span>
                                  )}
                                  {row.matchReason === "barcode" &&
                                    row.mode === "match_existing" && (
                                      <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800">
                                        Vinculado por código
                                      </span>
                                    )}
                                  {row.mode === "create_new" && (
                                    <span className="rounded-full bg-sky-100 px-2.5 py-0.5 text-[11px] font-bold text-sky-800">
                                      🆕 Producto Nuevo
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>

                            <div className="flex items-center gap-2">
                              {/* Botones grandes de modo */}
                              <div className="inline-flex rounded-xl border border-slate-300 bg-slate-100 p-0.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateRow(row.tempId, (r) => ({
                                      ...r,
                                      mode: "match_existing",
                                      productId:
                                        r.productId ??
                                        r.candidates[0]?.id ??
                                        null,
                                    }))
                                  }
                                  className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-extrabold transition-colors ${
                                    row.mode === "match_existing"
                                      ? "bg-emerald-600 text-white shadow-2xs"
                                      : "text-slate-600 hover:text-slate-900"
                                  }`}
                                >
                                  Asociar Existente
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateRow(row.tempId, (r) => ({
                                      ...r,
                                      mode: "create_new",
                                      newProductName:
                                        r.newProductName || r.rawDescription,
                                      newSalePriceGross:
                                        r.newSalePriceGross > 0
                                          ? r.newSalePriceGross
                                          : suggestGrossWithMargin(
                                              effectiveUnitCost,
                                              0.3
                                            ),
                                    }))
                                  }
                                  className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-extrabold transition-colors ${
                                    row.mode === "create_new"
                                      ? "bg-sky-600 text-white shadow-2xs"
                                      : "text-slate-600 hover:text-slate-900"
                                  }`}
                                >
                                  Producto Nuevo
                                </button>
                              </div>

                              <button
                                type="button"
                                onClick={() =>
                                  setRows((prev) =>
                                    prev.filter((r) => r.tempId !== row.tempId)
                                  )
                                }
                                title="Eliminar fila"
                                className="cursor-pointer rounded-lg p-2 text-slate-400 hover:bg-red-50 hover:text-red-600"
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            </div>
                          </div>

                          {/* Conmutador de 3 modos: 📦 Unidad | 🎁 Desglosar Pack/Caja | ⚖️ Por Kilo (Granel) */}
                          {(() => {
                            const showYellowPackAlert =
                              !isBulkKg &&
                              shouldShowPackUnpackAlert({
                                unitsPerPack: row.unitsPerPack,
                                unpackToUnits: row.unpackToUnits,
                                hasSupplierAlias: row.hasSupplierAlias,
                                packUnitCostNet: row.packUnitCostNet,
                                rawDescription: row.rawDescription,
                                cleanUnitName: row.cleanUnitName,
                                linkedProductCostNet:
                                  row.mode === "match_existing" && linkedProduct
                                    ? linkedProduct.costNet
                                    : null,
                              });

                            return (
                              <div
                                className={`mt-3 flex flex-wrap items-center justify-between gap-2.5 rounded-xl border px-3 py-2 text-xs ${
                                  isBulkKg
                                    ? "border-teal-300 bg-teal-50/80"
                                    : row.unpackToUnits
                                      ? "border-indigo-300 bg-indigo-50/70"
                                      : showYellowPackAlert
                                        ? "border-amber-300 bg-amber-50/80"
                                        : "border-slate-200 bg-slate-50/70"
                                }`}
                              >
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-extrabold text-slate-700">
                                    Modo ingreso:
                                  </span>
                                  <div className="inline-flex flex-wrap rounded-lg border border-slate-300 bg-white p-0.5">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        updateRow(row.tempId, (r) =>
                                          applyPackUnpackToRow(
                                            r,
                                            false,
                                            r.unitsPerPack,
                                            linkedProduct
                                          )
                                        )
                                      }
                                      className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 text-xs font-extrabold transition-colors ${
                                        row.entryMode === "unit"
                                          ? "bg-slate-900 text-white"
                                          : "text-slate-600 hover:text-slate-900"
                                      }`}
                                    >
                                      <Box className="h-3.5 w-3.5" />
                                      📦 Unidad
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        updateRow(row.tempId, (r) =>
                                          applyPackUnpackToRow(
                                            r,
                                            true,
                                            r.unitsPerPack > 1
                                              ? r.unitsPerPack
                                              : 6,
                                            linkedProduct
                                          )
                                        )
                                      }
                                      className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 text-xs font-extrabold transition-colors ${
                                        row.entryMode === "unpack"
                                          ? "bg-indigo-600 text-white"
                                          : "text-slate-600 hover:text-slate-900"
                                      }`}
                                    >
                                      <Layers className="h-3.5 w-3.5" />
                                      🎁 Desglosar Pack/Caja
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        updateRow(row.tempId, (r) => {
                                          const initKg =
                                            r.weightKg > 0
                                              ? r.weightKg
                                              : r.packQuantity > 0
                                                ? r.packQuantity
                                                : 1;
                                          const currentLineNet =
                                            r.bulkLineTotalNet > 0
                                              ? r.bulkLineTotalNet
                                              : Math.max(
                                                  0,
                                                  r.packQuantity *
                                                    r.packUnitCostNet -
                                                    r.discountNet
                                                );
                                          return applyBulkKgToRow(
                                            r,
                                            initKg,
                                            String(initKg),
                                            currentLineNet,
                                            linkedProduct
                                          );
                                        })
                                      }
                                      className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 text-xs font-extrabold transition-colors ${
                                        row.entryMode === "bulk_kg"
                                          ? "bg-teal-600 text-white"
                                          : "text-slate-600 hover:text-slate-900"
                                      }`}
                                    >
                                      <Scale className="h-3.5 w-3.5" />
                                      ⚖️ Por Kilo (Granel)
                                    </button>
                                  </div>

                                  {!isBulkKg && (
                                    <div className="flex items-center gap-1.5">
                                      <label className="text-[11px] font-bold text-slate-600">
                                        Unid. por caja/pack:
                                      </label>
                                      <input
                                        type="text"
                                        inputMode="numeric"
                                        value={String(row.unitsPerPack)}
                                        onChange={(e) => {
                                          const nextUnits = Math.max(
                                            1,
                                            parseIntField(e.target.value) || 1
                                          );
                                          updateRow(row.tempId, (r) =>
                                            r.unpackToUnits
                                              ? applyPackUnpackToRow(
                                                  r,
                                                  true,
                                                  nextUnits,
                                                  linkedProduct
                                                )
                                              : { ...r, unitsPerPack: nextUnits }
                                          );
                                        }}
                                        className="h-7 w-16 rounded-lg border border-slate-300 bg-white text-center text-xs font-black text-slate-900 tabular-nums focus:border-indigo-600 focus:outline-none"
                                      />
                                    </div>
                                  )}
                                </div>

                                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                                  {row.unpackFromMemory && row.unpackToUnits && (
                                    <span className="rounded-full bg-purple-100 px-2 py-0.5 font-bold text-purple-900">
                                      Recordado del proveedor
                                    </span>
                                  )}
                                  {isBulkKg ? (
                                    <span className="font-bold text-teal-900 tabular-nums">
                                      {row.weightKg} kg por{" "}
                                      {formatCLP(row.bulkLineTotalNet)} ={" "}
                                      <strong>
                                        {formatCLP(effectiveUnitCost)} / kg neto
                                      </strong>{" "}
                                      • Se marcará Por Kilo + ∞ Ilimitado
                                    </span>
                                  ) : row.unpackToUnits ? (
                                    <span className="font-bold text-indigo-900 tabular-nums">
                                      {row.packQuantity} caja
                                      {row.packQuantity > 1 ? "s" : ""} ×{" "}
                                      {row.unitsPerPack} un. ={" "}
                                      <strong>{row.quantity} un.</strong> •{" "}
                                      {formatCLP(row.packUnitCostNet)} ÷{" "}
                                      {row.unitsPerPack} ={" "}
                                      <strong>
                                        {formatCLP(row.unitCostNet)} c/u neto
                                      </strong>
                                    </span>
                                  ) : showYellowPackAlert ? (
                                    <span className="font-bold text-amber-900">
                                      Pack ×{row.unitsPerPack} detectado (
                                      {formatCLP(
                                        Math.round(
                                          row.packUnitCostNet / row.unitsPerPack
                                        )
                                      )}{" "}
                                      c/u aprox.) — activa &ldquo;Desglosar
                                      Pack/Caja&rdquo; si vendes suelto
                                    </span>
                                  ) : (
                                    <span className="text-slate-500">
                                      Ingresa por unidad tal cual viene en factura
                                    </span>
                                  )}
                                </div>
                              </div>
                            );
                          })()}

                          {/* Fila media: Por Kilo (Granel) vs Cantidad/Costo Unitario */}
                          {isBulkKg ? (
                            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-12">
                              {/* Kilos facturados */}
                              <div className="lg:col-span-3">
                                <label className="mb-1 block text-[11px] font-bold uppercase text-teal-800">
                                  Kilos Facturados (kg) *
                                </label>
                                <div className="relative">
                                  <input
                                    type="text"
                                    inputMode="decimal"
                                    value={row.weightKgInput}
                                    onChange={(e) => {
                                      const raw = e.target.value;
                                      const parsedKg = parseDecimalKg(raw);
                                      updateRow(row.tempId, (r) =>
                                        applyBulkKgToRow(
                                          r,
                                          parsedKg,
                                          raw,
                                          r.bulkLineTotalNet,
                                          linkedProduct
                                        )
                                      );
                                    }}
                                    placeholder="Ej. 11.2"
                                    className="h-10 w-full rounded-lg border-2 border-teal-400 bg-white pr-10 pl-3 text-right text-base font-black text-slate-900 tabular-nums focus:border-teal-600 focus:outline-none"
                                  />
                                  <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs font-extrabold text-teal-700">
                                    kg
                                  </span>
                                </div>
                              </div>

                              {/* Total Neto de la Línea */}
                              <div className="lg:col-span-3">
                                <label className="mb-1 block text-[11px] font-bold uppercase text-teal-800">
                                  Total Neto Línea (CLP) *
                                </label>
                                <div className="relative">
                                  <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm font-bold text-slate-400">
                                    $
                                  </span>
                                  <input
                                    type="text"
                                    inputMode="numeric"
                                    value={String(row.bulkLineTotalNet)}
                                    onChange={(e) => {
                                      const nextTotal = parseIntField(
                                        e.target.value
                                      );
                                      updateRow(row.tempId, (r) =>
                                        applyBulkKgToRow(
                                          r,
                                          r.weightKg,
                                          r.weightKgInput,
                                          nextTotal,
                                          linkedProduct
                                        )
                                      );
                                    }}
                                    className="h-10 w-full rounded-lg border-2 border-teal-400 bg-white pr-3 pl-7 text-right text-sm font-black text-slate-900 tabular-nums focus:border-teal-600 focus:outline-none"
                                  />
                                </div>
                              </div>

                              {/* Costo Neto por Kilo calculado automáticamente */}
                              <div className="lg:col-span-3">
                                <label className="mb-1 block text-[11px] font-bold uppercase text-teal-800">
                                  Costo Neto por Kilo (auto)
                                </label>
                                <div className="flex h-10 items-center justify-between rounded-lg border border-teal-300 bg-teal-50 px-3">
                                  <span className="text-[11px] font-bold text-teal-700">
                                    ÷ {row.weightKg || 0} kg
                                  </span>
                                  <span className="text-sm font-black text-teal-950 tabular-nums">
                                    {formatCLP(effectiveUnitCost)} / kg
                                  </span>
                                </div>
                              </div>

                              {/* Estado Granel + Ilimitado */}
                              <div className="lg:col-span-3">
                                <label className="mb-1 block text-[11px] font-bold uppercase text-slate-500">
                                  Configuración en Catálogo
                                </label>
                                <div className="flex h-10 items-center justify-center rounded-lg border border-sky-200 bg-sky-50 px-2.5 text-center text-[11px] font-extrabold text-sky-900">
                                  ⚖️ Por Kilo + ∞ Stock Ilimitado
                                </div>
                              </div>
                            </div>
                          ) : (
                          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-12">
                            {/* Cantidad */}
                            <div className="lg:col-span-3">
                              <label className="mb-1 block text-[11px] font-bold uppercase text-slate-500">
                                {row.unpackToUnits
                                  ? "Unidades Sueltas a Ingresar"
                                  : "Cantidad a Ingresar"}
                              </label>
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateRow(row.tempId, (r) => {
                                      const nextQty = Math.max(
                                        1,
                                        r.quantity - 1
                                      );
                                      return {
                                        ...r,
                                        quantity: nextQty,
                                        bulkLineTotalNet: Math.max(
                                          0,
                                          nextQty * r.unitCostNet - r.discountNet
                                        ),
                                        ...(!r.unpackToUnits
                                          ? { packQuantity: nextQty }
                                          : {}),
                                      };
                                    })
                                  }
                                  className="flex h-10 w-10 cursor-pointer items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                                >
                                  <Minus className="h-4 w-4" />
                                </button>
                                <input
                                  type="text"
                                  inputMode="numeric"
                                  value={String(row.quantity)}
                                  onChange={(e) => {
                                    const nextQty = Math.max(
                                      1,
                                      parseIntField(e.target.value) || 1
                                    );
                                    updateRow(row.tempId, (r) => ({
                                      ...r,
                                      quantity: nextQty,
                                      bulkLineTotalNet: Math.max(
                                        0,
                                        nextQty * r.unitCostNet - r.discountNet
                                      ),
                                      ...(!r.unpackToUnits
                                        ? { packQuantity: nextQty }
                                        : {}),
                                    }));
                                  }}
                                  className="h-10 w-20 rounded-lg border border-slate-300 bg-white text-center text-base font-black text-slate-900 tabular-nums focus:border-emerald-600 focus:outline-none"
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateRow(row.tempId, (r) => {
                                      const nextQty = r.quantity + 1;
                                      return {
                                        ...r,
                                        quantity: nextQty,
                                        bulkLineTotalNet: Math.max(
                                          0,
                                          nextQty * r.unitCostNet - r.discountNet
                                        ),
                                        ...(!r.unpackToUnits
                                          ? { packQuantity: nextQty }
                                          : {}),
                                      };
                                    })
                                  }
                                  className="flex h-10 w-10 cursor-pointer items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                                >
                                  <Plus className="h-4 w-4" />
                                </button>
                              </div>
                            </div>

                            {/* Costo Unitario Neto */}
                            <div className="lg:col-span-3">
                              <label className="mb-1 block text-[11px] font-bold uppercase text-slate-500">
                                {row.unpackToUnits
                                  ? "Costo Unit. Neto Suelto (CLP)"
                                  : "Costo Unit. Neto (CLP)"}
                              </label>
                              <div className="relative">
                                <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm font-bold text-slate-400">
                                  $
                                </span>
                                <input
                                  type="text"
                                  inputMode="numeric"
                                  value={String(row.unitCostNet)}
                                  onChange={(e) => {
                                    const nextCost = parseIntField(
                                      e.target.value
                                    );
                                    updateRow(row.tempId, (r) => {
                                      const nextSale =
                                        r.mode === "create_new" &&
                                        r.newPricingMode === "margin" &&
                                        nextCost > 0
                                          ? calculateSuggestedGrossFromMarginCLP(
                                              nextCost,
                                              r.newTargetMarginPercent
                                            )
                                          : r.newSalePriceGross;
                                      return {
                                        ...r,
                                        unitCostNet: nextCost,
                                        bulkLineTotalNet: Math.max(
                                          0,
                                          r.quantity * nextCost - r.discountNet
                                        ),
                                        ...(!r.unpackToUnits
                                          ? { packUnitCostNet: nextCost }
                                          : {}),
                                        newSalePriceGross: nextSale,
                                      };
                                    });
                                  }}
                                  className="h-10 w-full rounded-lg border border-slate-300 bg-white pr-3 pl-7 text-right text-sm font-extrabold text-slate-900 tabular-nums focus:border-emerald-600 focus:outline-none"
                                />
                              </div>
                            </div>

                            {/* Descuento Neto */}
                            <div className="lg:col-span-3">
                              <label className="mb-1 block text-[11px] font-bold uppercase text-slate-500">
                                Descuento Línea Neto
                              </label>
                              <div className="relative">
                                <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm font-bold text-slate-400">
                                  $
                                </span>
                                <input
                                  type="text"
                                  inputMode="numeric"
                                  value={String(row.discountNet)}
                                  onChange={(e) => {
                                    const nextDisc = parseIntField(
                                      e.target.value
                                    );
                                    updateRow(row.tempId, (r) => ({
                                      ...r,
                                      discountNet: nextDisc,
                                      bulkLineTotalNet: Math.max(
                                        0,
                                        r.quantity * r.unitCostNet - nextDisc
                                      ),
                                    }));
                                  }}
                                  className="h-10 w-full rounded-lg border border-slate-300 bg-white pr-3 pl-7 text-right text-sm font-bold text-slate-800 tabular-nums focus:border-emerald-600 focus:outline-none"
                                />
                              </div>
                            </div>

                            {/* Subtotal Neto */}
                            <div className="lg:col-span-3">
                              <label className="mb-1 block text-[11px] font-bold uppercase text-slate-500">
                                Subtotal Neto Línea
                              </label>
                              <div className="flex h-10 items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3">
                                <span className="text-[11px] text-slate-500 tabular-nums">
                                  {formatCLP(effectiveUnitCost)} c/u
                                </span>
                                <span className="text-sm font-black text-slate-950 tabular-nums">
                                  {formatCLP(lineTotalNet)}
                                </span>
                              </div>
                            </div>
                          </div>
                          )}

                          {/* Fila inferior: Pistoleo físico + Destino en el catálogo (Existente vs Nuevo) */}
                          <div className="mt-3 space-y-3 border-t border-slate-200/80 pt-3">
                            {/* Barra principal de asociación por Pistola Láser o Cámara */}
                            <div className="flex flex-wrap items-center gap-2 rounded-xl border-2 border-slate-300 bg-slate-50 px-3 py-2">
                              <label className="flex items-center gap-1.5 text-xs font-black text-slate-800 whitespace-nowrap">
                                <span aria-hidden="true">🔫</span>
                                <span>Pistolear código del producto físico:</span>
                              </label>
                              <div className="flex min-w-[220px] flex-1 items-center gap-1.5">
                                <input
                                  type="text"
                                  value={row.scanBarcodeInput}
                                  onChange={(e) =>
                                    handlePhysicalBarcodeScan(
                                      row.tempId,
                                      e.target.value,
                                      false
                                    )
                                  }
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                      e.preventDefault();
                                      handlePhysicalBarcodeScan(
                                        row.tempId,
                                        row.scanBarcodeInput,
                                        true
                                      );
                                    }
                                  }}
                                  onBlur={() => {
                                    if (row.scanBarcodeInput.trim()) {
                                      handlePhysicalBarcodeScan(
                                        row.tempId,
                                        row.scanBarcodeInput,
                                        true
                                      );
                                    }
                                  }}
                                  placeholder="Escanea el envase físico con pistola USB o escribe el código + Enter..."
                                  className="h-9 min-w-0 flex-1 rounded-lg border-2 border-slate-300 bg-white px-3 font-mono text-xs font-bold text-slate-950 focus:border-emerald-600 focus:outline-none"
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    setBarcodeScanTarget({
                                      tempId: row.tempId,
                                      field: "scan",
                                    })
                                  }
                                  title="Escanear código del producto físico con la cámara"
                                  className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-extrabold text-slate-800 hover:border-emerald-600 hover:bg-emerald-50"
                                >
                                  <span aria-hidden="true">📷</span>
                                  <span>Cámara</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setPickerRowId(row.tempId);
                                    setPickerQuery("");
                                  }}
                                  className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-extrabold text-slate-700 hover:border-slate-900 hover:text-slate-950"
                                >
                                  <Search className="h-3.5 w-3.5" />
                                  <span>Buscar</span>
                                </button>
                              </div>
                            </div>

                            {row.scanStatus === "not_found" &&
                              row.mode === "create_new" &&
                              row.newBarcode && (
                                <div className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-bold text-sky-900">
                                  🆕 Código{" "}
                                  <span className="font-mono">
                                    {row.newBarcode}
                                  </span>{" "}
                                  no existe en tu inventario — marcado como{" "}
                                  <strong>Producto Nuevo</strong> listo para
                                  crear al confirmar.
                                </div>
                              )}

                            {row.mode === "match_existing" ? (
                              <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                                <div className="flex-1">
                                  {linkedProduct ? (
                                    <div className="flex flex-wrap items-center gap-2 text-xs">
                                      <span className="font-bold text-emerald-800">
                                        Vinculado a:
                                      </span>
                                      <span className="rounded-lg bg-emerald-100 px-2.5 py-1 text-sm font-black text-emerald-950">
                                        {linkedProduct.name}
                                      </span>
                                      {isBulkKg ? (
                                        <span className="rounded-full bg-teal-100 px-2 py-0.5 font-extrabold text-teal-900">
                                          ⚖️ Por Kilo (∞ Ilimitado)
                                        </span>
                                      ) : (
                                        <span className="text-slate-600 tabular-nums">
                                          Stock: {linkedProduct.stock} →{" "}
                                          <strong className="text-emerald-700">
                                            {linkedProduct.stock + row.quantity}{" "}
                                            un.
                                          </strong>
                                        </span>
                                      )}
                                      <span className="text-slate-500 tabular-nums">
                                        Costo: {formatCLP(linkedProduct.costNet)}{" "}
                                        →{" "}
                                        <strong className="text-slate-900">
                                          {formatCLP(effectiveUnitCost)}
                                          {isBulkKg ? "/kg" : ""}
                                        </strong>
                                      </span>
                                      <span className="text-slate-500 tabular-nums">
                                        Venta actual:{" "}
                                        <strong>
                                          {formatCLP(
                                            linkedProduct.salePriceGross
                                          )}
                                        </strong>
                                      </span>
                                    </div>
                                  ) : (
                                    <div className="text-xs font-bold text-amber-800">
                                      Pistolea el código de barras del producto
                                      físico o búscalo manualmente en tu
                                      catálogo.
                                    </div>
                                  )}
                                </div>

                                {linkedProduct && (
                                  <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
                                    <span className="font-extrabold text-slate-700">
                                      Precio Venta c/IVA:
                                    </span>
                                    <div className="relative">
                                      <span className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-xs font-bold text-slate-400">
                                        $
                                      </span>
                                      <input
                                        type="text"
                                        inputMode="numeric"
                                        value={String(
                                          row.existingSalePriceGross
                                        )}
                                        onChange={(e) => {
                                          const nextPrice = parseIntField(
                                            e.target.value
                                          );
                                          updateRow(row.tempId, (r) => ({
                                            ...r,
                                            existingSalePriceGross: nextPrice,
                                            updateExistingSalePrice:
                                              nextPrice !==
                                              linkedProduct.salePriceGross,
                                          }));
                                        }}
                                        aria-label="Precio de venta con IVA"
                                        className={`h-8 w-24 rounded-lg border bg-white pr-2 pl-5 text-right text-sm font-black tabular-nums focus:outline-none ${
                                          row.updateExistingSalePrice &&
                                          row.existingSalePriceGross !==
                                            linkedProduct.salePriceGross
                                            ? "border-emerald-600 text-emerald-900 ring-1 ring-emerald-500"
                                            : "border-slate-300 text-slate-900 focus:border-emerald-600"
                                        }`}
                                      />
                                    </div>
                                    {row.updateExistingSalePrice &&
                                      row.existingSalePriceGross !==
                                        linkedProduct.salePriceGross && (
                                        <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-black text-emerald-800">
                                          Nuevo precio
                                        </span>
                                      )}
                                    {effectiveUnitCost <= 0 ? (
                                      <span className="rounded bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-900">
                                        Costo $0
                                      </span>
                                    ) : (
                                      MARGIN_PRESETS.map((preset) => (
                                        <button
                                          key={preset.label}
                                          type="button"
                                          onClick={() => {
                                            const nextPrice =
                                              suggestGrossWithMargin(
                                                effectiveUnitCost,
                                                preset.ratio
                                              );
                                            updateRow(row.tempId, (r) => ({
                                              ...r,
                                              existingSalePriceGross: nextPrice,
                                              updateExistingSalePrice:
                                                nextPrice !==
                                                linkedProduct.salePriceGross,
                                              costAlertDismissed: true,
                                            }));
                                          }}
                                          className="cursor-pointer rounded bg-emerald-100 px-1.5 py-1 text-[11px] font-bold text-emerald-900 hover:bg-emerald-200"
                                        >
                                          {preset.label}
                                        </button>
                                      ))
                                    )}
                                  </div>
                                )}
                              </div>
                            ) : null}

                            {/* Alerta inteligente de variación de costo neto con botones funcionales Ajustar / Ignorar */}
                            {row.mode === "match_existing" &&
                              linkedProduct &&
                              !row.costAlertDismissed &&
                              effectiveUnitCost !== linkedProduct.costNet &&
                              (() => {
                                const costDiff =
                                  effectiveUnitCost - linkedProduct.costNet;
                                const costUp = costDiff > 0;
                                const pctDiff =
                                  linkedProduct.costNet > 0
                                    ? Math.round(
                                        (Math.abs(costDiff) /
                                          linkedProduct.costNet) *
                                          100
                                      )
                                    : null;
                                const prodPricingMode: PricingMode =
                                  linkedProduct.pricingMode ?? "margin";
                                const targetMargin =
                                  linkedProduct.targetMarginPercent ?? 30;
                                const suggestedMarginGross =
                                  effectiveUnitCost > 0
                                    ? calculateSuggestedGrossFromMarginCLP(
                                        effectiveUnitCost,
                                        targetMargin
                                      )
                                    : linkedProduct.salePriceGross;
                                const newMarginAtCurrentPrice =
                                  calculateSurchargeOverGrossCost(
                                    effectiveUnitCost,
                                    linkedProduct.salePriceGross
                                  );

                                return (
                                  <div
                                    className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 px-3.5 py-2.5 text-xs ${
                                      costUp
                                        ? prodPricingMode === "fixed_suggested"
                                          ? "border-amber-300 bg-amber-50 text-amber-950"
                                          : "border-rose-200 bg-rose-50 text-rose-950"
                                        : "border-emerald-200 bg-emerald-50 text-emerald-950"
                                    }`}
                                  >
                                    <div className="space-y-1">
                                      <div className="flex flex-wrap items-center gap-2 font-extrabold">
                                        {costUp ? (
                                          <TrendingUp className="h-4 w-4 shrink-0 text-rose-600" />
                                        ) : (
                                          <TrendingDown className="h-4 w-4 shrink-0 text-emerald-600" />
                                        )}
                                        <span>
                                          {costUp
                                            ? `Subió el costo +${formatCLP(costDiff)}`
                                            : `Bajó el costo -${formatCLP(Math.abs(costDiff))}`}
                                          {pctDiff !== null
                                            ? ` (${costUp ? "+" : "-"}${pctDiff}%)`
                                            : ""}
                                        </span>
                                        <span className="font-semibold text-slate-600 tabular-nums">
                                          ({formatCLP(linkedProduct.costNet)} →{" "}
                                          {formatCLP(effectiveUnitCost)})
                                        </span>
                                      </div>

                                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                                        {prodPricingMode === "fixed_suggested" ? (
                                          <span className="inline-flex items-center gap-1 rounded bg-amber-200/80 px-1.5 py-0.5 font-bold text-amber-950">
                                            <Lock className="h-3 w-3" />
                                            Precio Fijo (margen actual: +
                                            {newMarginAtCurrentPrice.surchargePercent}
                                            %)
                                          </span>
                                        ) : (
                                          <span className="inline-flex items-center gap-1 rounded bg-white/80 px-1.5 py-0.5 font-bold text-emerald-900">
                                            <Percent className="h-3 w-3" />
                                            Margen +{targetMargin}%
                                          </span>
                                        )}
                                        {effectiveUnitCost > 0 && (
                                          <span>
                                            Sugerido:{" "}
                                            <strong className="tabular-nums">
                                              {formatCLP(
                                                linkedProduct.salePriceGross
                                              )}{" "}
                                              →{" "}
                                              {formatCLP(suggestedMarginGross)}
                                            </strong>
                                          </span>
                                        )}
                                      </div>
                                    </div>

                                    <div className="flex flex-wrap items-center gap-1.5">
                                      {effectiveUnitCost > 0 && (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            updateRow(row.tempId, (r) => ({
                                              ...r,
                                              updateExistingSalePrice:
                                                suggestedMarginGross !==
                                                linkedProduct.salePriceGross,
                                              existingSalePriceGross:
                                                suggestedMarginGross,
                                              costAlertDismissed: true,
                                            }))
                                          }
                                          className="cursor-pointer rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-black text-white shadow-2xs hover:bg-emerald-700"
                                        >
                                          ✅ Ajustar a{" "}
                                          {formatCLP(suggestedMarginGross)}
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() =>
                                          updateRow(row.tempId, (r) => ({
                                            ...r,
                                            updateExistingSalePrice: false,
                                            existingSalePriceGross:
                                              linkedProduct.salePriceGross,
                                            costAlertDismissed: true,
                                          }))
                                        }
                                        className="cursor-pointer rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-extrabold text-slate-700 hover:bg-slate-100"
                                      >
                                        Ignorar
                                      </button>
                                      {prodPricingMode === "fixed_suggested" && (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setInvoiceBulkProducts([
                                              linkedProduct,
                                            ])
                                          }
                                          className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs font-extrabold text-white hover:bg-slate-800"
                                        >
                                          <Tag className="h-3 w-3" />
                                          En lote
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                );
                              })()}

                            {/* Campo Código de Barras editable también al asociar producto existente */}
                            {row.mode === "match_existing" && linkedProduct && (
                              <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/80 px-3 py-2">
                                <Barcode className="h-4 w-4 shrink-0 text-slate-500" />
                                <span className="text-xs font-bold text-slate-700">
                                  {linkedProduct.barcode
                                    ? "Código de Barras:"
                                    : "Sin código de barras — pistolea el envase:"}
                                </span>
                                <div className="flex flex-1 min-w-[220px] max-w-sm items-center gap-1.5">
                                  <input
                                    type="text"
                                    value={row.existingBarcode}
                                    onChange={(e) =>
                                      updateRow(row.tempId, (r) => ({
                                        ...r,
                                        existingBarcode: e.target.value,
                                      }))
                                    }
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter") {
                                        e.preventDefault();
                                        updateRow(row.tempId, (r) => ({
                                          ...r,
                                          existingBarcode:
                                            r.existingBarcode.trim(),
                                        }));
                                      }
                                    }}
                                    placeholder="Escanea con pistola USB o escribe EAN-13..."
                                    className="h-8 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 font-mono text-xs font-bold text-slate-900 focus:border-emerald-600 focus:outline-none"
                                  />
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setBarcodeScanTarget({
                                        tempId: row.tempId,
                                        field: "existing",
                                      })
                                    }
                                    title="Escanear código de barras con la cámara trasera"
                                    className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-bold text-slate-800 hover:border-emerald-600 hover:bg-emerald-50"
                                  >
                                    <span aria-hidden="true">📷</span>
                                    <span>Escanear</span>
                                  </button>
                                </div>
                              </div>
                            )}

                            {row.mode === "create_new" ? (
                              /* Campos de Producto Nuevo */
                              <div className="space-y-2.5">
                                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-12">
                                  <div className="lg:col-span-4">
                                    <label className="mb-1 block text-[11px] font-bold uppercase text-sky-900">
                                      Nombre del Nuevo Producto *
                                    </label>
                                    <input
                                      type="text"
                                      value={row.newProductName}
                                      onChange={(e) =>
                                        updateRow(row.tempId, (r) => ({
                                          ...r,
                                          newProductName: e.target.value,
                                        }))
                                      }
                                      placeholder="Nombre en caja y ticket"
                                      className="h-10 w-full rounded-lg border border-sky-300 bg-white px-3 text-sm font-bold text-slate-900 focus:border-sky-600 focus:outline-none"
                                    />
                                  </div>

                                  <div className="lg:col-span-4">
                                    <label className="mb-1 block text-[11px] font-bold uppercase text-sky-900">
                                      Código de Barras (pistola USB o cámara)
                                    </label>
                                    <div className="flex items-center gap-1.5">
                                      <input
                                        type="text"
                                        value={row.newBarcode}
                                        onChange={(e) => {
                                          const val = e.target.value;
                                          updateRow(row.tempId, (r) => ({
                                            ...r,
                                            newBarcode: val,
                                          }));
                                          triggerOpenFoodFactsLookup(
                                            row.tempId,
                                            val,
                                            false
                                          );
                                        }}
                                        onKeyDown={(e) => {
                                          if (e.key === "Enter") {
                                            e.preventDefault();
                                            const clean = row.newBarcode.trim();
                                            updateRow(row.tempId, (r) => ({
                                              ...r,
                                              newBarcode: clean,
                                            }));
                                            triggerOpenFoodFactsLookup(
                                              row.tempId,
                                              clean,
                                              true
                                            );
                                          }
                                        }}
                                        placeholder="Escanea el envase físico..."
                                        className="h-10 min-w-0 flex-1 rounded-lg border border-sky-300 bg-white px-3 font-mono text-sm text-slate-900 focus:border-sky-600 focus:outline-none"
                                      />
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setBarcodeScanTarget({
                                            tempId: row.tempId,
                                            field: "new",
                                          })
                                        }
                                        title="Escanear código de barras con la cámara trasera"
                                        className="inline-flex h-10 shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-sky-300 bg-white px-2.5 text-xs font-extrabold text-sky-900 hover:bg-sky-100"
                                      >
                                        <span aria-hidden="true">📷</span>
                                        <span>Escanear</span>
                                      </button>
                                    </div>
                                  </div>

                                  <div className="lg:col-span-3">
                                    <div className="mb-1 flex items-center justify-between">
                                      <label className="text-[11px] font-bold uppercase text-sky-900">
                                        Precio Venta c/IVA *
                                      </label>
                                    </div>
                                    <div className="relative">
                                      <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm font-bold text-slate-400">
                                        $
                                      </span>
                                      <input
                                        type="text"
                                        inputMode="numeric"
                                        value={String(row.newSalePriceGross)}
                                        onChange={(e) =>
                                          updateRow(row.tempId, (r) => ({
                                            ...r,
                                            newSalePriceGross: parseIntField(
                                              e.target.value
                                            ),
                                          }))
                                        }
                                        className="h-10 w-full rounded-lg border-2 border-sky-400 bg-white pr-3 pl-7 text-right text-sm font-black text-slate-950 tabular-nums focus:border-sky-600 focus:outline-none"
                                      />
                                    </div>
                                    <div
                                      className={`mt-1.5 rounded-md px-2 py-1 text-xs font-extrabold tabular-nums ${
                                        effectiveUnitCost <= 0
                                          ? "bg-amber-100 text-amber-900"
                                          : newProdMargin.profit < 0
                                            ? "bg-red-100 text-red-800"
                                            : "bg-emerald-100 text-emerald-900"
                                      }`}
                                    >
                                      {effectiveUnitCost <= 0
                                        ? "Costo $0 — Ingresa precio manual"
                                        : formatSurchargeLabel(
                                            effectiveUnitCost,
                                            row.newSalePriceGross
                                          )}
                                    </div>
                                    <div className="mt-1.5 flex gap-1">
                                      {MARGIN_PRESETS.map((preset) => (
                                        <button
                                          key={preset.label}
                                          type="button"
                                          disabled={effectiveUnitCost <= 0}
                                          title={
                                            effectiveUnitCost <= 0
                                              ? "Costo $0 — Ingresa precio manual"
                                              : `Aplicar recargo ${preset.label}`
                                          }
                                          onClick={() => {
                                            if (effectiveUnitCost <= 0) return;
                                            updateRow(row.tempId, (r) => ({
                                              ...r,
                                              newPricingMode: "margin",
                                              newTargetMarginPercent: Math.round(
                                                preset.ratio * 100
                                              ),
                                              newSalePriceGross:
                                                suggestGrossWithMargin(
                                                  effectiveUnitCost,
                                                  preset.ratio
                                                ),
                                            }));
                                          }}
                                          className="flex-1 cursor-pointer rounded bg-sky-100 py-0.5 text-[11px] font-bold text-sky-900 hover:bg-sky-200 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400"
                                        >
                                          {preset.label}
                                        </button>
                                      ))}
                                      <button
                                        type="button"
                                        title="Marcar este producto nuevo como Precio Sugerido Fijo"
                                        onClick={() =>
                                          updateRow(row.tempId, (r) => ({
                                            ...r,
                                            newPricingMode:
                                              r.newPricingMode ===
                                              "fixed_suggested"
                                                ? "margin"
                                                : "fixed_suggested",
                                          }))
                                        }
                                        className={`cursor-pointer rounded px-1.5 py-0.5 text-[11px] font-bold ${
                                          row.newPricingMode ===
                                          "fixed_suggested"
                                            ? "bg-amber-600 text-white"
                                            : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                                        }`}
                                      >
                                        {row.newPricingMode ===
                                        "fixed_suggested"
                                          ? "Fijo"
                                          : "Margen"}
                                      </button>
                                    </div>
                                  </div>

                                  <div className="lg:col-span-1">
                                    <label className="mb-1 block text-[11px] font-bold uppercase text-sky-900">
                                      Mín.
                                    </label>
                                    <input
                                      type="text"
                                      inputMode="numeric"
                                      value={String(row.newMinStock)}
                                      onChange={(e) =>
                                        updateRow(row.tempId, (r) => ({
                                          ...r,
                                          newMinStock: parseIntField(
                                            e.target.value
                                          ),
                                        }))
                                      }
                                      className="h-10 w-full rounded-lg border border-sky-300 bg-white px-2 text-center text-sm font-bold text-slate-900 tabular-nums focus:border-sky-600 focus:outline-none"
                                    />
                                  </div>
                                </div>

                                {/* Sugerencia Open Food Facts o alerta de código ya existente en catálogo */}
                                {(() => {
                                  const cleanCode = row.newBarcode.trim();
                                  const existingWithCode = cleanCode
                                    ? productsByBarcode.get(cleanCode) ?? null
                                    : null;

                                  if (existingWithCode) {
                                    return (
                                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950">
                                        <span>
                                          Este código ya existe en tu catálogo:{" "}
                                          <strong>{existingWithCode.name}</strong>{" "}
                                          (stock actual: {existingWithCode.stock}{" "}
                                          un.)
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            selectExistingProductForRow(
                                              row.tempId,
                                              existingWithCode
                                            )
                                          }
                                          className="cursor-pointer rounded-lg bg-amber-600 px-3 py-1 text-xs font-extrabold text-white hover:bg-amber-700"
                                        >
                                          Asociar a este producto
                                        </button>
                                      </div>
                                    );
                                  }

                                  if (row.offLoading) {
                                    return (
                                      <div className="flex items-center gap-1.5 text-xs font-medium text-sky-800">
                                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                        Buscando nombre oficial en Open Food
                                        Facts...
                                      </div>
                                    );
                                  }

                                  if (row.offSuggestedName) {
                                    return (
                                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-950">
                                        <span className="flex items-center gap-1.5">
                                          <Sparkles className="h-3.5 w-3.5 text-emerald-600" />
                                          Open Food Facts:{" "}
                                          <strong>{row.offSuggestedName}</strong>
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            updateRow(row.tempId, (r) => ({
                                              ...r,
                                              newProductName:
                                                r.offSuggestedName ??
                                                r.newProductName,
                                            }))
                                          }
                                          className="cursor-pointer rounded-lg bg-emerald-600 px-3 py-1 text-xs font-extrabold text-white hover:bg-emerald-700"
                                        >
                                          Usar este nombre
                                        </button>
                                      </div>
                                    );
                                  }

                                  return null;
                                })()}
                              </div>
                            ) : null}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {/* Pie fijo de confirmación */}
            <div className="flex flex-col justify-between gap-3 border-t-2 border-slate-200 bg-slate-50 px-5 py-4 lg:flex-row lg:items-center">
              <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs sm:text-sm">
                <div>
                  <span className="text-slate-500">Neto:</span>{" "}
                  <strong className="font-extrabold text-slate-900 tabular-nums">
                    {formatCLP(reviewTotals.netTotal)}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500">IVA 19%:</span>{" "}
                  <strong className="font-extrabold text-slate-900 tabular-nums">
                    {formatCLP(reviewTotals.taxTotal)}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500">Total Factura:</span>{" "}
                  <strong className="text-base font-black text-slate-950 tabular-nums">
                    {formatCLP(reviewTotals.grossTotal)}
                  </strong>
                </div>
                <div className="text-xs font-semibold text-emerald-800">
                  {reviewTotals.existingCount} existentes •{" "}
                  {reviewTotals.newCount} nuevos • +{reviewTotals.totalUnits}{" "}
                  un.
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="cursor-pointer rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-bold text-slate-700 hover:bg-slate-100"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={
                    submittingConfirm || reviewTotals.includedCount === 0
                  }
                  onClick={() => void handleConfirmInvoice()}
                  className="inline-flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl bg-emerald-600 px-6 py-3 text-sm font-black text-white shadow-md hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-500 lg:flex-none"
                >
                  {submittingConfirm ? (
                    <Loader2 className="h-5 w-5 animate-spin" />
                  ) : (
                    <PackagePlus className="h-5 w-5" />
                  )}
                  {submittingConfirm
                    ? "Ingresando al inventario..."
                    : "Confirmar e Ingresar al Inventario"}
                </button>
              </div>
            </div>
          </>
        )}

        {/* PASO 4: Éxito */}
        {step === "success" && confirmResult && (
          <div className="flex flex-col items-center gap-4 p-8 text-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
              <CheckCircle2 className="h-10 w-10" />
            </div>
            <div>
              <h3 className="text-xl font-black text-slate-900">
                ¡Mercadería Ingresada Exitosamente!
              </h3>
              <p className="mt-1 text-sm text-slate-600">
                Factura #{confirmResult.folioNumber ?? confirmResult.invoiceId}{" "}
                de <strong>{confirmResult.supplierName}</strong> guardada en
                Neon y sincronizada en Caja.
              </p>
            </div>

            <div className="grid w-full max-w-md grid-cols-3 gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4">
              <div>
                <div className="text-xs font-semibold text-slate-500">
                  Actualizados
                </div>
                <div className="text-2xl font-black text-emerald-700 tabular-nums">
                  {confirmResult.updatedProductsCount}
                </div>
              </div>
              <div>
                <div className="text-xs font-semibold text-slate-500">
                  Nuevos
                </div>
                <div className="text-2xl font-black text-sky-700 tabular-nums">
                  {confirmResult.createdProductsCount}
                </div>
              </div>
              <div>
                <div className="text-xs font-semibold text-slate-500">
                  Unidades
                </div>
                <div className="text-2xl font-black text-slate-900 tabular-nums">
                  +{confirmResult.totalUnitsAdded}
                </div>
              </div>
            </div>

            <div className="flex gap-3 pt-2">
              <button
                type="button"
                onClick={resetAll}
                className="cursor-pointer rounded-xl border border-slate-300 bg-white px-5 py-3 text-sm font-bold text-slate-700 hover:bg-slate-50"
              >
                Escanear otra factura
              </button>
              <button
                type="button"
                onClick={onClose}
                className="cursor-pointer rounded-xl bg-slate-900 px-6 py-3 text-sm font-extrabold text-white hover:bg-slate-800"
              >
                Listo, volver a Inventario
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Sub-modal buscador de producto existente */}
      {pickerRow && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/70 p-4">
          <div className="flex max-h-[80vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <div>
                <h4 className="text-sm font-black text-slate-900">
                  Asociar a Producto del Catálogo
                </h4>
                <p className="text-xs text-slate-500">
                  Factura dice: &ldquo;{pickerRow.rawDescription}&rdquo;
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPickerRowId(null)}
                className="cursor-pointer rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="border-b border-slate-200 p-3.5">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  autoFocus
                  value={pickerQuery}
                  onChange={(e) => setPickerQuery(e.target.value)}
                  placeholder="Buscar por nombre o código de barras..."
                  className="w-full rounded-xl border border-slate-300 bg-slate-50 py-2.5 pr-3 pl-9 text-sm font-medium text-slate-900 focus:border-emerald-600 focus:bg-white focus:outline-none"
                />
              </div>
            </div>

            <div className="flex-1 divide-y divide-slate-100 overflow-y-auto">
              {filteredPickerProducts.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-500">
                  No se encontraron productos con ese término.
                </div>
              ) : (
                filteredPickerProducts.map((prod) => (
                  <button
                    key={prod.id}
                    type="button"
                    onClick={() =>
                      selectExistingProductForRow(pickerRow.tempId, prod)
                    }
                    className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left hover:bg-emerald-50"
                  >
                    <div>
                      <div className="text-sm font-bold text-slate-900">
                        {prod.name}
                      </div>
                      <div className="font-mono text-xs text-slate-500">
                        {prod.barcode ?? "Sin código"} • Stock: {prod.stock} un.
                      </div>
                    </div>
                    <div className="text-right tabular-nums">
                      <div className="text-sm font-black text-slate-950">
                        {formatCLP(prod.salePriceGross)}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        Costo {formatCLP(prod.costNet)}
                      </div>
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Cambio de precios en lote desde revisión de factura (con buscador de variantes) */}
      <BulkPriceModal
        open={invoiceBulkProducts !== null}
        products={invoiceBulkProducts ?? []}
        allCatalogProducts={activeProducts}
        onClose={() => setInvoiceBulkProducts(null)}
        onSaved={(updatedCount, summaryLabel) => {
          setInvoiceBulkProducts(null);
          setBatchNotice(
            `Precios actualizados en lote (${updatedCount} ${updatedCount === 1 ? "producto" : "productos"}: ${summaryLabel}).`
          );
        }}
      />

      {/* Escáner de código de barras con cámara trasera */}
      <BarcodeCameraScanner
        open={barcodeScanTarget !== null}
        title="Escanear Código de Barras del Envase"
        subtitle="Apunta al código EAN-13 del producto físico"
        onClose={() => setBarcodeScanTarget(null)}
        onDetected={(scannedCode) => {
          const target = barcodeScanTarget;
          setBarcodeScanTarget(null);
          if (!target) return;

          if (target.field === "scan") {
            handlePhysicalBarcodeScan(target.tempId, scannedCode, true);
          } else if (target.field === "existing") {
            updateRow(target.tempId, (r) => ({
              ...r,
              existingBarcode: scannedCode,
              scanBarcodeInput: scannedCode,
            }));
          } else {
            updateRow(target.tempId, (r) => ({
              ...r,
              newBarcode: scannedCode,
              scanBarcodeInput: scannedCode,
            }));
            triggerOpenFoodFactsLookup(target.tempId, scannedCode, true);
          }
        }}
      />
    </div>
  );
}
