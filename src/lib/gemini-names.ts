import { GoogleGenAI } from "@google/genai";
import { z } from "zod";

export const GEMINI_NAMES_MODEL = "gemini-4-hydrogen" as const;
const MODEL_CANDIDATES = [
  "gemini-4-hydrogen",
  "gemini-helium",
  "gemini-3.5-flash-lite",
] as const;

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

function isTransientUnavailableError(err: unknown): boolean {
  const msg =
    err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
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

  const client = new GoogleGenAI({
    apiKey,
    httpOptions: { timeout: 25_000 },
  });

  const payloadLines = items.map((item) => ({
    id: item.id,
    name: item.rawName,
  }));

  const userPrompt = `Estandariza standardized_name y asigna family_group (Marca + Tamaño, SIN variante) para estos ${items.length} productos chilenos:\n${JSON.stringify(payloadLines)}`;

  let modelUsed: string = GEMINI_NAMES_MODEL;
  let interaction: Awaited<ReturnType<typeof client.interactions.create>> | null =
    null;
  let lastError: unknown = null;

  for (const candidateModel of MODEL_CANDIDATES) {
    try {
      modelUsed = candidateModel;
      interaction = await client.interactions.create(
        {
          model: candidateModel,
          system_instruction: SYSTEM_PROMPT_STANDARDIZE_NAMES,
          store: false,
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
      if (!isTransientUnavailableError(err)) {
        throw err;
      }
    }
  }

  if (!interaction) {
    if (isTransientUnavailableError(lastError)) {
      throw new Error(
        "Los servidores de Gemini están con alta demanda temporal (503). Espera unos segundos e intenta nuevamente."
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
