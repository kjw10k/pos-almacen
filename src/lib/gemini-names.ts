import { GoogleGenAI } from "@google/genai";
import { z } from "zod";
import {
  enforceStrictFamilyGroup,
  normalizeLiquidBareSizeInName,
} from "@/lib/family-pricing";

// Modelos de mayor cuota diaria para estandarización masiva (evitando tope de 20/día de gemini-helium)
export const GEMINI_NAMES_MODEL = "gemini-3.5-flash-lite" as const;

interface StandardizeAttempt {
  model:
    | "gemini-3.5-flash-lite"
    | "gemini-3.1-flash-lite"
    | "gemini-4-hydrogen";
  thinkingLevel: "minimal" | "low" | null;
  delayBeforeMs: number;
  maxMs: number;
}

const STANDARDIZE_RETRY_PLAN: readonly StandardizeAttempt[] = [
  { model: "gemini-3.5-flash-lite", thinkingLevel: "minimal", delayBeforeMs: 0, maxMs: 16_000 },
  { model: "gemini-3.1-flash-lite", thinkingLevel: null, delayBeforeMs: 1_000, maxMs: 16_000 },
  { model: "gemini-4-hydrogen", thinkingLevel: "low", delayBeforeMs: 1_500, maxMs: 16_000 },
  { model: "gemini-3.5-flash-lite", thinkingLevel: "minimal", delayBeforeMs: 2_000, maxMs: 16_000 },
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
        "Lista con exactamente el mismo id de entrada, el nombre comercial estandarizado sin palabras duplicadas y la familia de producto ([Marca] + [Tipo/Línea] + [Gramaje/Volumen], SIN sabor ni variedad).",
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
              "Nombre estandarizado limpio y SIN palabras repetidas bajo el formato [Marca / Producto] [Variante/Sabor] [Tamaño con unidad: ml, L, g, kg, un].",
          },
          family_group: {
            type: ["string", "null"],
            description:
              "Familia de producto con formato estricto [Marca] + [Tipo/Línea] + [Gramaje/Volumen] SIN ningún sabor, relleno ni variedad (ej. 'Alteza Oblea 140 g', 'Galleta Kuky Chipers 190 g', 'Coca-Cola 3 L', 'Agua Benedictino 500 ml'). Usa null si no tiene formato/tamaño claro.",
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
   [Marca / Producto] [Variante o Sabor] [Tamaño con unidad: ml, L, g, kg, un]

   REGLA ANTI-DUPLICACIÓN OBLIGATORIA:
   - ELIMINA siempre palabras repetidas o raíces duplicadas en el nombre comercial (ej. NUNCA escribas "Galleta Chip Kuky Chipers", "Galleta Galleta", "Agua Agua" ni repitas "Chip" cuando ya dice "Chipers").
   - "Galleta Chip Kuky Chipers" -> "Galleta Kuky Chipers Clásica 190 g" (o con el sabor y gramaje que corresponda, ej. "Galleta Kuky Chipers Chocolate Blanco 190 g").

   Abreviaturas chilenas obligatorias a expandir:
   - "s/g", "sg", "s.g" -> "Sin Gas"
   - "c/g", "cg", "c.g" -> "Con Gas"
   - "s/a", "sa", "s.a" -> "Sin Azúcar"
   - "normal", "norm", "orig" (en bebidas como Coca-Cola, Sprite, Fanta) -> "Original"
   - "coca" -> "Coca-Cola"
   - "benedictino", "cachantun", "vital" (si no dice "Agua") -> anteponer "Agua " (ej. "Agua Benedictino ...")
   - "ent" -> "Entera", "semi" -> "Semidescremada", "descr" / "desc" -> "Descremada"
   - "clas" -> "Clásica" / "Clásico", "nar" -> "Naranja", "choc" -> "Chocolate", "frut" -> "Frutilla", "vain" -> "Vainilla"

   Unidades obligatorias (SIEMPRE con 1 espacio entre número y unidad):
   - Mililitros: "ml" ("cc", "ML", "mls" -> "ml", ej. "500ml" -> "500 ml")
   - Litros: "L" mayúscula ("l", "lt", "lts", "litros" -> "L", ej. "1.5l" / "1,5lt" -> "1.5 L", "3l" -> "3 L", "2.0" -> "2 L")
   - Gramos: "g" minúscula ("gr", "grs", "G" -> "g", ej. "400g" -> "400 g")
   - Kilogramos: "kg" minúscula ("k", "kl", "kilo", "KG" -> "kg", ej. "1kg" -> "1 kg")

   NÚMEROS SIN UNIDAD EN BEBIDAS Y LÍQUIDOS (OBLIGATORIO):
   - Si un producto de bebida, agua, jugo, leche, cerveza, detergente líquido, lavaloza, cloro o suavizante trae un número decimal o entero SUELTO sin unidad ("Pepsi 2.0", "Pepsi 3.0", "Benedictino 1.5", "Benedictino 500", "Cachantun 600", "Quix 750", "Omo 3.0"):
     * Interprétalo SIEMPRE como Litros ("L") si es decimal o entero pequeño (0.5 -> "500 ml", 1.0/1 -> "1 L", 1.25 -> "1.25 L", 1.5 -> "1.5 L", 2.0/2 -> "2 L", 2.5 -> "2.5 L", 3.0/3 -> "3 L", 5.0/5 -> "5 L"; elimina el ".0" redundante).
     * Interprétalo SIEMPRE como Mililitros ("ml") si es un entero de 3 cifras (200, 250, 330, 350, 355, 473, 500, 600, 750, 900 -> "500 ml", "600 ml", "750 ml").
     * Incluye SIEMPRE ese tamaño exacto con unidad en standardized_name Y en family_group para separar formatos distintos ("Pepsi 2 L" separado de "Pepsi 3 L"; "Agua Benedictino 500 ml" separado de "Agua Benedictino 1.5 L").

2) family_group (REGLA ULTRA ESTRICTA: MISMA MARCA + MISMO PRODUCTO/MATERIAL + MISMA CANTIDAD DE UNIDADES + MISMAS MEDIDAS/TAMAÑO/UNIDAD EXACTOS):
   ÚNICAMENTE agrupa bajo el mismo family_group productos que cumplan TODAS estas condiciones a la vez (solo variando sabor, aroma o variedad):
   a) MISMA MARCA OBLIGATORIA: Incluye SIEMPRE la marca exacta en family_group. NUNCA juntes un producto sin marca con uno de marca (ej. "Jabón sin marca" vs "Jabón Le Sancy"), ni marcas distintas (ej. "Surtido de Mariscos San Remo 400 g" ≠ "Surtido de Mariscos Robinson Crusoe 400 g"). Si un producto NO tiene marca clara, usa family_group: null.
   b) MISMA CANTIDAD DE UNIDADES EXACTA: NUNCA juntes bandejas o packs con distinta cantidad de unidades (ej. "Bandeja 16 Huevos" ≠ "Bandeja 30 Huevos"; "Pack 6" ≠ "Pack 12").
   c) MISMAS MEDIDAS Y GRAMAJE/LITRAJE/UNIDAD EXACTOS: NUNCA juntes medidas distintas ("Bolsa Basura 50x70" ≠ "Bolsa Basura 80x120") ni pesos/unidades distintas ("Endulzante Iansa Cero K 300 g" ≠ "Endulzante Iansa Cero K 780 ml"; "Coca-Cola 1.5 L" ≠ "Coca-Cola 3 L").
   d) MISMO MATERIAL Y TIPO FUNCIONAL: NUNCA juntes materiales o tipos distintos (ej. "Encendedor Recargable" ≠ "Encendedor Metálico"; "Detergente Líquido" ≠ "Detergente Polvo").
   e) SOLO VARIAR SABOR, AROMA O VARIEDAD: Ej. "Oreo Original 108 g" y "Oreo Vainilla 108 g" -> AMBAS family_group: "Galleta Oreo 108 g"; "Jabón Le Sancy Avena 90 g" y "Jabón Le Sancy Almendra 90 g" -> AMBAS family_group: "Jabón Le Sancy 90 g".

EJEMPLOS OBLIGATORIOS (síguelos al pie de la letra):
- "Jabón Tocador 90g" (sin marca) -> family_group: null
- "Jabón Le Sancy Avena 90g" -> family_group: "Jabón Le Sancy 90 g"
- "Bandeja 16 Huevos" -> family_group: null (o "Bandeja 16 Huevos", JAMÁS igual a "Bandeja 30 Huevos")
- "Bandeja 30 Huevos" -> family_group: null (o "Bandeja 30 Huevos")
- "Bolsa Basura 50x70" -> family_group: null (JAMÁS igual a "Bolsa Basura 80x120")
- "Encendedor Recargable" -> family_group: null (JAMÁS igual a "Encendedor Metálico")
- "Oreo Original 108g" -> standardized_name: "Galleta Oreo Original 108 g", family_group: "Galleta Oreo 108 g"
- "Oreo Vainilla 108g" -> standardized_name: "Galleta Oreo Vainilla 108 g", family_group: "Galleta Oreo 108 g"
- "Surtido de Mariscos San Remo 400g" -> standardized_name: "Surtido de Mariscos San Remo 400 g", family_group: "Surtido de Mariscos San Remo 400 g"
- "Surtido de Mariscos Robinson Crusoe 400g" -> standardized_name: "Surtido de Mariscos Robinson Crusoe 400 g", family_group: "Surtido de Mariscos Robinson Crusoe 400 g"
- "Endulzante Iansa Cero K 300g" -> standardized_name: "Endulzante Iansa Cero K 300 g", family_group: "Endulzante Iansa Cero K 300 g"
- "Endulzante Iansa Cero K 780ml" -> standardized_name: "Endulzante Iansa Cero K 780 ml", family_group: "Endulzante Iansa Cero K 780 ml"
- "Alteza Oblea Bocado 140g" -> standardized_name: "Alteza Oblea Bocado 140 g", family_group: "Alteza Oblea 140 g"
- "Alteza Oblea Chirimoya Clásica 140g" -> standardized_name: "Alteza Oblea Chirimoya Clásica 140 g", family_group: "Alteza Oblea 140 g"
- "Alteza Oblea Frutilla Clásica 140g" -> standardized_name: "Alteza Oblea Frutilla Clásica 140 g", family_group: "Alteza Oblea 140 g"
- "Alteza Oblea Helado 140g" -> standardized_name: "Alteza Oblea Helado 140 g", family_group: "Alteza Oblea 140 g"
- "Galleta Chip Kuky Chipers 190g" -> standardized_name: "Galleta Kuky Chipers Clásica 190 g", family_group: "Galleta Kuky Chipers 190 g"
- "Galleta Kuky Chipers Chocolate Blanco 190g" -> standardized_name: "Galleta Kuky Chipers Chocolate Blanco 190 g", family_group: "Galleta Kuky Chipers 190 g"
- "Galleta Kuky Chipers 120g" -> standardized_name: "Galleta Kuky Chipers Clásica 120 g", family_group: "Galleta Kuky Chipers 120 g"
- "Yogurt Soprole Batido Frutilla 120g" -> standardized_name: "Yogurt Soprole Batido Frutilla 120 g", family_group: "Yogurt Soprole Batido 120 g"
- "Yogurt Soprole Batido Vainilla 120g" -> standardized_name: "Yogurt Soprole Batido Vainilla 120 g", family_group: "Yogurt Soprole Batido 120 g"
- "Jugo Watts Naranja 1.5L" -> standardized_name: "Jugo Watts Naranja 1.5 L", family_group: "Jugo Watts 1.5 L"
- "Jugo Watts Durazno 1.5L" -> standardized_name: "Jugo Watts Durazno 1.5 L", family_group: "Jugo Watts 1.5 L"
- "Pepsi 2.0" -> standardized_name: "Pepsi Original 2 L", family_group: "Pepsi 2 L"
- "Pepsi 3.0" -> standardized_name: "Pepsi Original 3 L", family_group: "Pepsi 3 L"
- "Pepsi Zero 2.0" -> standardized_name: "Pepsi Zero 2 L", family_group: "Pepsi 2 L"
- "Benedictino 1.5" -> standardized_name: "Agua Benedictino 1.5 L", family_group: "Agua Benedictino 1.5 L"
- "Benedictino 500" -> standardized_name: "Agua Benedictino 500 ml", family_group: "Agua Benedictino 500 ml"
- "Cachantun 600" -> standardized_name: "Agua Cachantún 600 ml", family_group: "Agua Cachantún 600 ml"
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
- Si recibes varios productos de la misma marca y gramaje en el lote, asegúrate de asignarles EXACTAMENTE el mismo string en "family_group".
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
    const cleanName = normalizeLiquidBareSizeInName(
      match?.name ?? input.rawName
    );
    return {
      id: input.id,
      originalName: input.rawName,
      standardizedName: cleanName,
      familyGroup: enforceStrictFamilyGroup(cleanName, match?.familyGroup),
    };
  });

  return { results, modelUsed };
}
