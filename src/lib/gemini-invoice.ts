import { GoogleGenAI } from "@google/genai";
import { z } from "zod";
import { calculateGrossFromNetCLP } from "./currency";

export const GEMINI_INVOICE_MODEL = "gemini-4-hydrogen" as const;

const INVOICE_MODEL_ATTEMPTS = [
  { model: "gemini-4-hydrogen" as const, thinkingLevel: "low" as const, maxMs: 38_000 },
  { model: "gemini-3.5-flash-lite" as const, thinkingLevel: "minimal" as const, maxMs: 22_000 },
  { model: "gemini-helium" as const, thinkingLevel: "minimal" as const, maxMs: 18_000 },
] as const;

const TOTAL_EXTRACTION_BUDGET_MS = 60_000;

function isTransientOrTimeoutError(err: unknown): boolean {
  const msg =
    err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes("429") ||
    msg.includes("resource_exhausted") ||
    msg.includes("quota") ||
    msg.includes("rate limit") ||
    msg.includes("503") ||
    msg.includes("service_unavailable") ||
    msg.includes("high demand") ||
    msg.includes("overloaded") ||
    msg.includes("unavailable") ||
    msg.includes("timeout") ||
    msg.includes("timed out") ||
    msg.includes("aborted")
  );
}

const SUPPORTED_IMAGE_MIMES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
]);

export function isSupportedInvoiceMime(mimeType: string): boolean {
  return mimeType === "application/pdf" || SUPPORTED_IMAGE_MIMES.has(mimeType);
}

/**
 * JSON Schema estricto para Structured Outputs de Gemini.
 * Plano y limpio para máxima fiabilidad de extracción en facturas chilenas (SII).
 */
const invoiceExtractionJsonSchema = {
  type: "object",
  properties: {
    supplier_name: {
      type: "string",
      description:
        "Razón social o nombre comercial del proveedor emisor de la factura.",
    },
    supplier_rut: {
      type: ["string", "null"],
      description:
        "RUT del proveedor emisor en formato chileno (ej. 76.123.456-7) o null si no se distingue.",
    },
    folio_number: {
      type: ["string", "null"],
      description:
        "Número de factura o folio SII (solo dígitos o identificador) o null si no aparece.",
    },
    invoice_date: {
      type: ["string", "null"],
      description:
        "Fecha de emisión de la factura en formato YYYY-MM-DD o null si no aparece.",
    },
    net_total: {
      type: ["integer", "null"],
      description:
        "Monto neto total de la factura en pesos chilenos (entero CLP sin decimales), o null si no figura.",
    },
    tax_total: {
      type: ["integer", "null"],
      description:
        "Monto IVA 19% de la factura en pesos chilenos (entero CLP sin decimales), o null si no figura.",
    },
    gross_total: {
      type: ["integer", "null"],
      description:
        "Monto total bruto (Neto + IVA) de la factura en pesos chilenos (entero CLP sin decimales), o null si no figura.",
    },
    items: {
      type: "array",
      description:
        "Lista de productos o ítems facturados. Excluir subtotales, líneas de IVA o fletes vacíos.",
      items: {
        type: "object",
        properties: {
          code: {
            type: ["string", "null"],
            description:
              "Código de barras (EAN/UPC) o SKU/código del producto en la factura, o null si no aparece.",
          },
          description: {
            type: "string",
            description:
              "Nombre o descripción textual tal como aparece en la factura (incluyendo display/caja/formato si aparece).",
          },
          clean_unit_name: {
            type: "string",
            description:
              "Nombre limpio y comercial de UNA sola unidad suelta para góndola/caja, sin prefijos mayoristas como DP, DISP, CJ, CAJA, PACK, BOLSA, BULT ni el multiplicador de caja (ej. 'DP PRESTIGIO (16x35g)' -> 'Chocolate Prestigio Barra 35 g', 'BOLSA 100 CHUPETES KOYAK' -> 'Chupete Koyak', 'CJ TRITON VAINILLA 12X126G' -> 'Galletas Tritón Vainilla 126 g').",
          },
          units_per_pack: {
            type: "integer",
            description:
              "Cantidad de unidades/formatos vendibles contenidos en cada caja, display, pack o bolsa según la descripción (ej. '(16x35g)' -> 16, 'DP 24U' -> 24, 'CJ 12' -> 12, 'BOLSA 100U' / '100 CHUPETES' -> 100, 'PACK 6' -> 6). En formatos compuestos como 'CAJA HUEVOS 6x30' (6 bandejas de 30 huevos) devolver el multiplicador de empaques vendibles: 6 (NO 180). Si es unidad simple o cobrado por KG a granel, devolver 1.",
          },
          is_bulk_kg: {
            type: "boolean",
            description:
              "true ÚNICAMENTE si la línea se factura por peso en kilogramos (unidad KG/KILOS, ej. 11.2 kg de pollo, 4.85 kg queso gauda, 15.5 kg pan). false en todos los productos por unidad o caja.",
          },
          weight_kg: {
            type: ["number", "null"],
            description:
              "Kilos facturados con decimales (ej. 11.2, 4.85) cuando is_bulk_kg es true; null cuando is_bulk_kg es false.",
          },
          quantity: {
            type: "integer",
            description:
              "Cantidad entera comprada (en unidades o paquetes según se facture, mínimo 1). Si is_bulk_kg es true, devolver 1 (el peso exacto va en weight_kg).",
          },
          unit_cost_net: {
            type: "integer",
            description:
              "Precio/costo unitario NETO (sin IVA) en pesos chilenos CLP como número entero. Si is_bulk_kg es true, corresponde al costo neto por 1 KILO.",
          },
          discount_net: {
            type: "integer",
            description:
              "Monto total de descuento NETO en pesos chilenos CLP aplicado a esta línea (0 si no tiene descuento).",
          },
          line_total_net: {
            type: "integer",
            description:
              "Total neto de esta línea en pesos chilenos CLP (cantidad * unit_cost_net - discount_net, o weight_kg * unit_cost_net - discount_net si es por KG).",
          },
        },
        required: [
          "code",
          "description",
          "clean_unit_name",
          "units_per_pack",
          "is_bulk_kg",
          "weight_kg",
          "quantity",
          "unit_cost_net",
          "discount_net",
          "line_total_net",
        ],
      },
    },
  },
  required: [
    "supplier_name",
    "supplier_rut",
    "folio_number",
    "invoice_date",
    "net_total",
    "tax_total",
    "gross_total",
    "items",
  ],
} as const;

const rawExtractedItemSchema = z.object({
  code: z
    .string()
    .nullable()
    .optional()
    .transform((v) => {
      const cleaned = v?.trim() ?? "";
      return cleaned.length > 0 ? cleaned : null;
    }),
  description: z.string().trim().min(1),
  clean_unit_name: z
    .string()
    .optional()
    .default("")
    .transform((v) => v.trim()),
  units_per_pack: z.coerce
    .number()
    .optional()
    .default(1)
    .transform((n) => (Number.isFinite(n) ? Math.max(1, Math.round(n)) : 1)),
  is_bulk_kg: z.boolean().optional().default(false),
  weight_kg: z.coerce
    .number()
    .nullable()
    .optional()
    .transform((v) =>
      v !== null && v !== undefined && Number.isFinite(v) && v > 0
        ? Math.round(v * 1000) / 1000
        : null
    ),
  quantity: z.coerce
    .number()
    .transform((n) => (Number.isFinite(n) ? Math.max(1, Math.round(n)) : 1)),
  unit_cost_net: z.coerce
    .number()
    .transform((n) => Math.max(0, Math.round(n))),
  discount_net: z.coerce
    .number()
    .optional()
    .default(0)
    .transform((n) => Math.max(0, Math.round(n))),
  line_total_net: z.coerce
    .number()
    .optional()
    .default(0)
    .transform((n) => Math.max(0, Math.round(n))),
});

const rawExtractedInvoiceSchema = z.object({
  supplier_name: z
    .string()
    .trim()
    .transform((v) => (v.length > 0 ? v : "Proveedor sin identificar")),
  supplier_rut: z
    .string()
    .nullable()
    .optional()
    .transform((v) => {
      const cleaned = v?.trim() ?? "";
      return cleaned.length > 0 ? cleaned : null;
    }),
  folio_number: z
    .string()
    .nullable()
    .optional()
    .transform((v) => {
      const cleaned = v?.trim() ?? "";
      return cleaned.length > 0 ? cleaned : null;
    }),
  invoice_date: z
    .string()
    .nullable()
    .optional()
    .transform((v) => {
      const cleaned = v?.trim() ?? "";
      return cleaned.length > 0 ? cleaned : null;
    }),
  net_total: z.coerce
    .number()
    .nullable()
    .optional()
    .transform((v) =>
      v !== null && v !== undefined && Number.isFinite(v)
        ? Math.max(0, Math.round(v))
        : null
    ),
  tax_total: z.coerce
    .number()
    .nullable()
    .optional()
    .transform((v) =>
      v !== null && v !== undefined && Number.isFinite(v)
        ? Math.max(0, Math.round(v))
        : null
    ),
  gross_total: z.coerce
    .number()
    .nullable()
    .optional()
    .transform((v) =>
      v !== null && v !== undefined && Number.isFinite(v)
        ? Math.max(0, Math.round(v))
        : null
    ),
  items: z.array(rawExtractedItemSchema),
});

export type RawExtractedInvoice = z.infer<typeof rawExtractedInvoiceSchema>;

const SYSTEM_PROMPT_CL_INVOICE = `Eres un experto contable y lector OCR especializado en facturas electrónicas y guías de despacho de proveedores chilenos (SII Chile) para almacenes y minimarkets.

Reglas estrictas de extracción:
1. ORIENTACIÓN / FOTOS ROTADAS: El documento puede venir rotado 90°, 180° o 270° (foto horizontal tomada con celular). Lee e interpreta correctamente toda la factura (encabezado, tabla de productos, cantidades, códigos y precios) sin importar la rotación de la imagen.
2. MONEDA CHILENA (CLP): Todos los valores monetarios deben ser NÚMEROS ENTEROS en pesos chilenos sin decimales. En Chile el punto "." es separador de miles (ej. "$1.490" es 1490, NO 1.49; "$12.500" es 12500).
3. PRECIOS NETOS: En las facturas chilenas de proveedores, el detalle de productos normalmente viene en valores NETOS (sin IVA 19%). Si el documento explícitamente indica precios brutos con IVA incluido en las líneas, convierte cada costo unitario a NETO dividiendo por 1.19 y redondeando al entero CLP más cercano.
4. DESCUENTOS: Si una línea tiene descuento en monto o porcentaje (ej. 10% desc.), calcula el descuento neto total de la línea en pesos CLP en "discount_net" y deja "line_total_net" = max(0, quantity * unit_cost_net - discount_net). Si no hay descuento, usa 0.
5. CANTIDADES: Deben ser enteros positivos (>= 1).
6. CÓDIGOS: Extrae el código de barras (EAN/UPC) o SKU del producto si figura en la columna Código/SKU; si no existe, devuelve null.
7. FECHA: Formatea "invoice_date" como YYYY-MM-DD (ej. 2026-12-29) si es legible.
8. DISPLAYS, CAJAS, PACKS, FORMATOS COMPUESTOS Y BOLSAS DE DULCES (units_per_pack y clean_unit_name):
   - En facturas chilenas de confites, dulces, galletas, bebidas y abarrotes, los proveedores facturan por Display, Caja, Pack o Bolsa de dulces (ej. "(16x35g)", "DP 24U", "DISP 18", "CJ 12", "12X126G", "PACK 6", "BOLSA 100 CHUPETES", "BOLS 50U", "X100").
   - Extrae el número de unidades vendibles por empaque en "units_per_pack" (ej. "(16x35g)" -> 16, "DP 24U" -> 24, "CJ 12" -> 12, "BOLSA 100 CHUPETES" -> 100). Si el producto ya viene por unidad simple, devuelve 1.
   - FORMATOS COMPUESTOS (ej. "6x30", "CAJA HUEVOS 6x30", "CAJA 6 BANDEJAS 30 HUEVOS", "4x6"): detecta el multiplicador de unidades/bandejas vendibles (el PRIMER número: 6 bandejas de 30 huevos -> units_per_pack: 6, NO 180; clean_unit_name: "Bandeja 30 Huevos"). Nunca multipliques 6 * 30 = 180.
   - En "clean_unit_name", entrega el nombre limpio y comercial de 1 unidad o bandeja suelta SIN el prefijo mayorista ni la cantidad de la caja/bolsa, conservando el gramaje/tamaño unitario si aparece (ej. "DP CHOCOLATE PRESTIGIO (16x35g)" -> "Chocolate Prestigio Barra 35 g"; "BOLSA 100 CHUPETES KOYAK" -> "Chupete Koyak"; "CJ GALLETA TRITON VAINILLA 12x126g" -> "Galletas Tritón Vainilla 126 g"; "CAJA HUEVO BLANCO 6x30" -> "Bandeja 30 Huevos Blancos").
9. PRODUCTOS FACTURADOS POR KILO / GRANEL (is_bulk_kg y weight_kg):
   - Cuando una línea venga facturada por kilogramos (unidad "KG", "KILOS", "KGS", peso decimal como "11.2 KG TRUTRO POLLO", "4.85 KG QUESO GAUDA", "18.5 KG PAN MARRAQUETA"):
     * Marca "is_bulk_kg": true
     * Coloca el peso exacto con decimales en "weight_kg" (ej. 11.2)
     * Deja "units_per_pack": 1 y "quantity": 1
     * Coloca en "line_total_net" el total neto exacto de la línea en CLP, y en "unit_cost_net" el costo neto por 1 KILO (Math.round(line_total_net / weight_kg)).
   - Si el producto NO se factura por kilos a granel, devuelve "is_bulk_kg": false y "weight_kg": null.
10. NO INVENTES PRODUCTOS: Extrae únicamente las líneas reales de productos visibles en el documento. Si un dato de cabecera no es legible, usa null.`;

export class InvoiceExtractionTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvoiceExtractionTimeoutError";
  }
}

export async function extractInvoiceWithGemini(params: {
  base64Data: string;
  mimeType: string;
}): Promise<{
  parsed: RawExtractedInvoice;
  netTotal: number;
  taxTotal: number;
  grossTotal: number;
  modelUsed: string;
}> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY no está configurada en las variables de entorno (.env.local)."
    );
  }

  if (!isSupportedInvoiceMime(params.mimeType)) {
    throw new Error(
      `Formato de archivo no soportado (${params.mimeType}). Sube una foto (JPG, PNG, WEBP, HEIC) o un PDF.`
    );
  }

  const userPrompt =
    "Analiza esta factura o comprobante de proveedor chileno (incluso si la foto está rotada 90° horizontalmente) y extrae la cabecera (proveedor, RUT, folio, fecha, totales) y todos los productos del detalle en el formato JSON solicitado.";

  const isPdf = params.mimeType === "application/pdf";

  const requestInput = isPdf
    ? [
        {
          type: "document" as const,
          data: params.base64Data,
          mime_type: "application/pdf" as const,
          resolution: "high" as const,
          processing: {
            type: "static" as const,
            page_options: {
              content_layers: ["page_image" as const],
            },
          },
        },
        { type: "text" as const, text: userPrompt },
      ]
    : [
        { type: "text" as const, text: userPrompt },
        {
          type: "image" as const,
          data: params.base64Data,
          mime_type: params.mimeType,
          resolution: "high" as const,
        },
      ];

  const deadline = Date.now() + TOTAL_EXTRACTION_BUDGET_MS;
  let modelUsed: string = GEMINI_INVOICE_MODEL;
  let interaction: Awaited<
    ReturnType<GoogleGenAI["interactions"]["create"]>
  > | null = null;
  const attemptErrors: string[] = [];

  for (const attempt of INVOICE_MODEL_ATTEMPTS) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 1500) break;

    const perAttemptTimeoutMs = Math.min(attempt.maxMs, remainingMs);
    const client = new GoogleGenAI({
      apiKey,
      httpOptions: { timeout: perAttemptTimeoutMs },
    });

    try {
      modelUsed = attempt.model;
      interaction = await client.interactions.create(
        {
          model: attempt.model,
          system_instruction: SYSTEM_PROMPT_CL_INVOICE,
          store: false,
          ...(attempt.thinkingLevel
            ? { generation_config: { thinking_level: attempt.thinkingLevel } }
            : {}),
          input: requestInput,
          response_format: {
            type: "text",
            mime_type: "application/json",
            schema: invoiceExtractionJsonSchema,
          },
        },
        { retries: { strategy: "none" } }
      );
      break;
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      attemptErrors.push(`${attempt.model}: ${detail}`);
      console.error(
        `[extractInvoiceWithGemini] Falló intento con ${attempt.model} (${perAttemptTimeoutMs}ms):`,
        detail
      );

      if (!isTransientOrTimeoutError(err)) {
        throw new Error(`Error de la API de Gemini (${attempt.model}): ${detail}`);
      }
    }
  }

  if (!interaction) {
    const joined = attemptErrors.join(" | ");
    if (
      joined.toLowerCase().includes("timeout") ||
      joined.toLowerCase().includes("timed out") ||
      joined.toLowerCase().includes("aborted")
    ) {
      throw new InvoiceExtractionTimeoutError(
        `Tiempo de espera agotado (60 s) al analizar la factura con Gemini. Detalle: ${joined || "timeout"}`
      );
    }
    throw new Error(
      `No fue posible conectar con los modelos de Gemini en este momento (${joined || "servicio no disponible"}). Intenta nuevamente.`
    );
  }

  const rawText = interaction.output_text?.trim();
  if (!rawText) {
    throw new Error(
      `El modelo ${modelUsed} no devolvió texto estructurado para esta imagen. Intenta tomar una foto más nítida y bien iluminada.`
    );
  }

  let jsonPayload: unknown;
  try {
    jsonPayload = JSON.parse(rawText);
  } catch {
    throw new Error(
      "La respuesta de Gemini no pudo interpretarse como JSON válido. Intenta nuevamente."
    );
  }

  const validated = rawExtractedInvoiceSchema.safeParse(jsonPayload);
  if (!validated.success) {
    throw new Error(
      `La estructura devuelta por Gemini no es válida: ${validated.error.issues[0]?.message ?? "error de esquema"}`
    );
  }

  const parsed = validated.data;

  // Normalizar totales de líneas y cabecera en CLP enteros
  const computedItemsNet = parsed.items.reduce((sum, item) => {
    const qtyOrWeight =
      item.is_bulk_kg && item.weight_kg && item.weight_kg > 0
        ? item.weight_kg
        : item.quantity;
    const expectedLine = Math.max(
      0,
      Math.round(qtyOrWeight * item.unit_cost_net - item.discount_net)
    );
    const effectiveLine =
      item.line_total_net > 0 ? item.line_total_net : expectedLine;
    return sum + effectiveLine;
  }, 0);

  const netTotal = parsed.net_total ?? computedItemsNet;
  const calculated = calculateGrossFromNetCLP(netTotal);
  const taxTotal = parsed.tax_total ?? calculated.taxAmount;
  const grossTotal = parsed.gross_total ?? netTotal + taxTotal;

  return {
    parsed,
    netTotal,
    taxTotal,
    grossTotal,
    modelUsed,
  };
}
