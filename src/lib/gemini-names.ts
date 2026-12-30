import { GoogleGenAI } from "@google/genai";
import { z } from "zod";

// Según skill gemini-api-dev: gemini-helium es el modelo principal rápido actual
// (reemplaza a los modelos legados gemini-2.5-* y al anterior gemini-4-hydrogen).
export const GEMINI_NAMES_MODEL = "gemini-helium" as const;

interface StandardizeAttempt {
  model:
    | "gemini-helium"
    | "gemini-3.5-flash-lite"
    | "gemini-3.1-flash-lite"
    | "gemini-4-hydrogen";
  thinkingLevel: "minimal" | null;
  delayBeforeMs: number;
  maxMs: number;
}

// 1 intento inicial + 3 reintentos automáticos con pausas cortas (1.5s, 3s)
// y fallback automático a modelos ligeros cuando el modelo principal sigue saturado en el 2° intento.
const STANDARDIZE_RETRY_PLAN: readonly StandardizeAttempt[] = [
  { model: "gemini-helium", thinkingLevel: "minimal", delayBeforeMs: 0, maxMs: 18_000 },
  { model: "gemini-helium", thinkingLevel: "minimal", delayBeforeMs: 1_500, maxMs: 18_000 },
  { model: "gemini-3.5-flash-lite", thinkingLevel: null, delayBeforeMs: 3_000, maxMs: 18_000 },
  { model: "gemini-3.1-flash-lite", thinkingLevel: null, delayBeforeMs: 1_500, maxMs: 18_000 },
];

const TOTAL_STANDARDIZE_BUDGET_MS = 55_000;

export interface NameStandardizeInputItem {
  id: string;
  rawName: string;
}

export interface NameStandardizeResultItem {
  id: string;
  originalName: string;
  standardizedName: string;
  familyGroup: string | null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getHttpStatusCode(err: unknown): number | null {
  if (!err || typeof err !== "object") return null;
  const candidate = err as { status?: unknown; statusCode?: unknown };
  if (typeof candidate.status === "number") return candidate.status;
  if (typeof candidate.statusCode === "number") return candidate.statusCode;
  return null;
}

function isRetryableGeminiError(err: unknown): boolean {
  const status = getHttpStatusCode(err);
  if (status === 503 || status === 429 || status === 504 || status === 500) {
    return true;
  }
  const msg =
    err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes("503") ||
    msg.includes("429") ||
    msg.includes("service_unavailable") ||
    msg.includes("resource_exhausted") ||
    msg.includes("rate limit") ||
    msg.includes("too many requests") ||
    msg.includes("high demand") ||
    msg.includes("overloaded") ||
    msg.includes("unavailable") ||
    msg.includes("timeout") ||
    msg.includes("timed out") ||
    msg.includes("aborted")
  );
}

function isModelNotFoundError(err: unknown): boolean {
  const status = getHttpStatusCode(err);
  if (status === 404) return true;
  const msg =
    err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return msg.includes("404") || msg.includes("not_found") || msg.includes("not found");
}

const standardizedNamesJsonSchema = {
  type: "object",
  properties: {
    items: {
      type: "array",
      description:
        "Lista con exactamente el mismo id de entrada, el nombre comercial estandarizado y la familia de producto (marca + tamaño sin variante).",
      items: {
        type: "object",
        properties: {
          id: {
            type: "string",
            description: "Mismo identificador exacto recibido en la entrada.",
          },
          standardized_name: {
            type: "string",
            description:
              "Nombre estandarizado bajo el formato [Marca / Producto] [Variante] [Tamaño con unidad: ml, L, g, kg, un].",
          },
          family_group: {
            type: ["string", "null"],
            description:
              "Familia de producto que agrupa variantes de la misma marca y tamaño SIN sabor ni variante (ej. 'Coca-Cola 3 L', 'Agua Benedictino 500 ml', 'Agua Benedictino 1.5 L', 'Leche Soprole 1 L'). Usa null si no tiene formato/tamaño claro.",
          },
        },
        required: ["id", "standardized_name", "family_group"],
      },
    },
  },
  required: ["items"],
} as const;

const responseValidationSchema = z.object({
  items: z.array(
    z.object({
      id: z.string().min(1),
      standardized_name: z.string().trim().min(1).max(160),
      family_group: z
        .string()
        .nullable()
        .optional()
        .transform((v) => {
          const cleaned = v?.trim() ?? "";
          return cleaned.length > 0 ? cleaned.slice(0, 120) : null;
        }),
    })
  ),
});

const SYSTEM_PROMPT_STANDARDIZE_NAMES = `Eres un experto en catalogación de productos de almacenes, minimarkets y botillerías en Chile.
Tu tarea es realizar DOS cosas obligatorias para cada producto de entrada:

1) standardized_name:
   Expande todas las abreviaturas chilenas y ordena el nombre bajo el estándar estricto:
   [Marca / Producto] [Variante] [Tamaño con unidad: ml, L, g, kg, un]

   Abreviaturas chilenas obligatorias a expandir:
   - "s/g", "sg", "s.g" -> "Sin Gas"
   - "c/g", "cg", "c.g" -> "Con Gas"
   - "s/a", "sa", "s.a" -> "Sin Azúcar"
   - "normal", "norm", "orig" (en bebidas como Coca-Cola, Sprite, Fanta) -> "Original"
   - "coca" -> "Coca-Cola"
   - "benedictino", "cachantun", "vital" (si no dice "Agua") -> anteponer "Agua " (ej. "Agua Benedictino ...")
   - "ent" -> "Entera", "semi" -> "Semidescremada", "descr" / "desc" -> "Descremada"
   - "clas" -> "Clásicas" / "Clásico", "nar" -> "Naranja", "choc" -> "Chocolate"

   Unidades obligatorias (SIEMPRE con 1 espacio entre número y unidad):
   - Mililitros: "ml" ("cc", "ML", "mls" -> "ml", ej. "500ml" -> "500 ml")
   - Litros: "L" mayúscula ("l", "lt", "lts", "litros" -> "L", ej. "1.5l" / "1,5lt" -> "1.5 L", "3l" -> "3 L")
   - Gramos: "g" minúscula ("gr", "grs", "G" -> "g", ej. "400g" -> "400 g")
   - Kilogramos: "kg" minúscula ("k", "kl", "kilo", "KG" -> "kg", ej. "1kg" -> "1 kg")

2) family_group:
   Asigna EXACTAMENTE el mismo nombre de familia (Marca/Producto + Tamaño con unidad, SIN sabor ni variante como Zero, Original, Light, Sin Gas, Con Gas, Entera, Descremada) para que todas las variantes del mismo tamaño queden agrupadas.
   - NUNCA incluyas variantes ("Zero", "Original", "Sin Gas", "Con Gas", "Light", "Entera") dentro de family_group.
   - Distintos tamaños SIEMPRE son familias distintas ("Agua Benedictino 500 ml" ≠ "Agua Benedictino 1.5 L"; "Coca-Cola 1.5 L" ≠ "Coca-Cola 3 L").

EJEMPLOS OBLIGATORIOS (síguelos al pie de la letra):
- "coca zero 3l" -> standardized_name: "Coca-Cola Zero 3 L", family_group: "Coca-Cola 3 L"
- "coca normal 3l" -> standardized_name: "Coca-Cola Original 3 L", family_group: "Coca-Cola 3 L"
- "Coca-Cola Original 1.5L" -> standardized_name: "Coca-Cola Original 1.5 L", family_group: "Coca-Cola 1.5 L"
- "Coca-Cola Zero 1.5L" -> standardized_name: "Coca-Cola Zero 1.5 L", family_group: "Coca-Cola 1.5 L"
- "benedictino s/g 500ml" -> standardized_name: "Agua Benedictino Sin Gas 500 ml", family_group: "Agua Benedictino 500 ml"
- "agua benedictino c/g 500ml" -> standardized_name: "Agua Benedictino Con Gas 500 ml", family_group: "Agua Benedictino 500 ml"
- "benedictino c/g 1.5l" -> standardized_name: "Agua Benedictino Con Gas 1.5 L", family_group: "Agua Benedictino 1.5 L"
- "agua benedictino s/g 1.5l" -> standardized_name: "Agua Benedictino Sin Gas 1.5 L", family_group: "Agua Benedictino 1.5 L"
- "Leche Entera Soprole 1L" -> standardized_name: "Leche Soprole Entera 1 L", family_group: "Leche Soprole 1 L"
- "Pan Hallulla (Unidad)" -> standardized_name: "Pan Hallulla (Unidad)", family_group: null

REGLA FINAL:
- Devuelve TODOS los ítems recibidos manteniendo su "id" exacto.
- NO inventes tamaños ni marcas inexistentes.`;

export async function standardizeProductNamesWithGemini(
  items: NameStandardizeInputItem[]
): Promise<{
  results: NameStandardizeResultItem[];
  modelUsed: string;
}> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY no está configurada en las variables de entorno."
    );
  }

  if (items.length === 0) {
    return { results: [], modelUsed: GEMINI_NAMES_MODEL };
  }

  const payloadLines = items.map((item) => ({
    id: item.id,
    name: item.rawName,
  }));

  const userPrompt = `Estandariza standardized_name y asigna family_group (Marca + Tamaño, SIN variante) para estos ${items.length} productos chilenos:\n${JSON.stringify(payloadLines)}`;

  const deadline = Date.now() + TOTAL_STANDARDIZE_BUDGET_MS;
  let modelUsed: string = GEMINI_NAMES_MODEL;
  let interaction: Awaited<
    ReturnType<GoogleGenAI["interactions"]["create"]>
  > | null = null;
  let lastError: unknown = null;
  let skipNextDelay = false;

  for (let i = 0; i < STANDARDIZE_RETRY_PLAN.length; i += 1) {
    const attempt = STANDARDIZE_RETRY_PLAN[i];

    if (attempt.delayBeforeMs > 0 && !skipNextDelay) {
      const remainingBeforeWait = deadline - Date.now();
      if (remainingBeforeWait <= attempt.delayBeforeMs + 1_500) break;
      await sleep(attempt.delayBeforeMs);
    }
    skipNextDelay = false;

    const remainingMs = deadline - Date.now();
    if (remainingMs <= 1_500) break;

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
          system_instruction: SYSTEM_PROMPT_STANDARDIZE_NAMES,
          store: false,
          ...(attempt.thinkingLevel
            ? { generation_config: { thinking_level: attempt.thinkingLevel } }
            : {}),
          input: userPrompt,
          response_format: {
            type: "text",
            mime_type: "application/json",
            schema: standardizedNamesJsonSchema,
          },
        },
        { retries: { strategy: "none" } }
      );
      break;
    } catch (err) {
      lastError = err;
      const detail = err instanceof Error ? err.message : String(err);
      console.warn(
        `[standardizeProductNamesWithGemini] Intento ${i + 1}/${STANDARDIZE_RETRY_PLAN.length} falló con ${attempt.model}:`,
        detail
      );

      if (isModelNotFoundError(err)) {
        // Modelo no disponible para esta cuenta: pasar de inmediato al siguiente modelo
        skipNextDelay = true;
        continue;
      }

      if (!isRetryableGeminiError(err)) {
        throw err;
      }
    }
  }

  if (!interaction) {
    if (isRetryableGeminiError(lastError)) {
      throw new Error(
        "Los servidores de Gemini están con alta demanda temporal (503/429) tras varios reintentos y modelos de respaldo. Intenta nuevamente en unos segundos."
      );
    }
    throw lastError instanceof Error
      ? lastError
      : new Error("No fue posible consultar Gemini.");
  }

  const rawText = interaction.output_text?.trim();
  if (!rawText) {
    throw new Error("Gemini no devolvió resultados para estandarizar nombres.");
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch {
    throw new Error("La respuesta de IA no pudo interpretarse como JSON válido.");
  }

  const validated = responseValidationSchema.safeParse(parsedJson);
  if (!validated.success) {
    throw new Error(
      `Respuesta estructurada inválida: ${validated.error.issues[0]?.message ?? "error de esquema"}`
    );
  }

  const byId = new Map(
    validated.data.items.map((entry) => [
      entry.id,
      {
        name: entry.standardized_name,
        familyGroup: entry.family_group,
      },
    ])
  );

  const results: NameStandardizeResultItem[] = items.map((input) => {
    const match = byId.get(input.id);
    return {
      id: input.id,
      originalName: input.rawName,
      standardizedName: match?.name ?? input.rawName,
      familyGroup: match?.familyGroup ?? null,
    };
  });

  return { results, modelUsed };
}
