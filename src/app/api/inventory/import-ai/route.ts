import { GoogleGenAI } from "@google/genai";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  FeatureDisabledError,
  featureDisabledResponse,
  requireFeature,
  requireTenant,
  StoreAuthError,
} from "@/lib/tenant";
import {
  enforceStrictFamilyGroup,
  normalizeLiquidBareSizeInName,
} from "@/lib/family-pricing";
import { sanitizeText, toSafeClientErrorMessage } from "@/lib/sanitize";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const importAiRequestSchema = z.object({
  items: z
    .array(
      z.object({
        idx: z.number().int().min(0),
        rawName: z
          .string()
          .transform((v) => sanitizeText(v, 180))
          .pipe(z.string().min(1).max(180)),
      })
    )
    .min(1, "Envía al menos 1 producto.")
    .max(350, "Máximo 350 productos por lote."),
});

const importAiResponseSchema = z.object({
  items: z.array(
    z.object({
      idx: z.number().int().min(0),
      cleanName: z.string().trim().min(1).max(160),
      familyGroup: z
        .string()
        .nullable()
        .optional()
        .transform((v) => {
          const clean = v?.trim() ?? "";
          return clean.length > 0 ? clean.slice(0, 120) : null;
        }),
    })
  ),
});

const IMPORT_AI_JSON_SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          idx: { type: "integer" },
          cleanName: { type: "string" },
          familyGroup: { type: ["string", "null"] },
        },
        required: ["idx", "cleanName", "familyGroup"],
      },
    },
  },
  required: ["items"],
} as const;

// Prompt compacto y estricto optimizado para respuestas < 2s con thinkingBudget: 0
const COMPACT_SYSTEM_INSTRUCTION = `Estandariza nombres de productos de almacén chileno.
Recibes JSON [{idx,rawName}] y devuelves SOLO JSON {items:[{idx,cleanName,familyGroup}]} con TODOS los idx exactos.

Reglas cleanName ([Marca/Producto] [Variante/Sabor] [Tamaño: ml, L, g, kg, un]):
- Sin palabras repetidas (ej. nunca "Galleta Chip Kuky Chipers" -> "Galleta Kuky Chipers Clásica 190 g").
- Expande abreviaturas chilenas: s/g->"Sin Gas", c/g->"Con Gas", s/a->"Sin Azúcar", coca->"Coca-Cola", normal->"Original" (en bebidas), benedictino/cachantun/vital->"Agua ...".
- Unidades con 1 espacio: ml, L (mayúscula), g, kg (ej. "500ml"->"500 ml", "1.5l"->"1.5 L", "3l"->"3 L", "140g"->"140 g").
- NÚMEROS SIN UNIDAD EN BEBIDAS/LÍQUIDOS (bebidas, aguas, jugos, leches, detergentes líquidos, lavalozas, cloros): interpreta decimales/enteros pequeños como Litros sin ".0" ("Pepsi 2.0"->"Pepsi Original 2 L", "Pepsi 3.0"->"Pepsi Original 3 L", "Benedictino 1.5"->"Agua Benedictino 1.5 L") y enteros de 3 cifras como ml ("Benedictino 500"->"Agua Benedictino 500 ml", "Cachantun 600"->"Agua Cachantún 600 ml", "Quix 750"->"Lavaloza Quix 750 ml"). Incluye SIEMPRE ese tamaño exacto en familyGroup ("Pepsi 2 L" separado de "Pepsi 3 L").

Reglas ULTRA ESTRICTAS de familyGroup (MISMA Marca + MISMO Producto/Material + MISMA Cantidad de Unidades + MISMAS Medidas/Tamaño/Unidad exactos):
- MISMA MARCA OBLIGATORIA: incluye SIEMPRE la marca exacta. NUNCA juntes producto sin marca con marca (ej. jabón sin marca vs "Jabón Le Sancy") ni marcas distintas ("San Remo 400 g" ≠ "Robinson Crusoe 400 g"). Si no tiene marca clara, familyGroup: null.
- MISMA CANTIDAD DE UNIDADES: NUNCA juntes "Bandeja 16 Huevos" con "Bandeja 30 Huevos", ni "Pack 6" con "Pack 12".
- MISMAS MEDIDAS Y GRAMAJE/UNIDAD: NUNCA juntes "Bolsa 50x70" con "Bolsa 80x120", ni "Endulzante Iansa Cero K 300 g" con "Endulzante Iansa Cero K 780 ml".
- MISMO MATERIAL O TIPO: NUNCA juntes "Encendedor Recargable" con "Encendedor Metálico", ni líquido con polvo.
- SOLO variar sabor/aroma/variedad del mismo formato exacto:
  "Oreo Original 108g" -> cleanName:"Galleta Oreo Original 108 g", familyGroup:"Galleta Oreo 108 g"
  "Oreo Vainilla 108g" -> cleanName:"Galleta Oreo Vainilla 108 g", familyGroup:"Galleta Oreo 108 g"
  "Surtido de Mariscos San Remo 400g" -> cleanName:"Surtido de Mariscos San Remo 400 g", familyGroup:"Surtido de Mariscos San Remo 400 g"
  "Surtido de Mariscos Robinson Crusoe 400g" -> cleanName:"Surtido de Mariscos Robinson Crusoe 400 g", familyGroup:"Surtido de Mariscos Robinson Crusoe 400 g"
  "Endulzante Iansa Cero K 300g" -> cleanName:"Endulzante Iansa Cero K 300 g", familyGroup:"Endulzante Iansa Cero K 300 g"
  "Endulzante Iansa Cero K 780ml" -> cleanName:"Endulzante Iansa Cero K 780 ml", familyGroup:"Endulzante Iansa Cero K 780 ml"
  "Pepsi 2.0" -> cleanName:"Pepsi Original 2 L", familyGroup:"Pepsi 2 L"
  "Pepsi 3.0" -> cleanName:"Pepsi Original 3 L", familyGroup:"Pepsi 3 L"
  "Benedictino 1.5" -> cleanName:"Agua Benedictino 1.5 L", familyGroup:"Agua Benedictino 1.5 L"
  "Benedictino 500" -> cleanName:"Agua Benedictino 500 ml", familyGroup:"Agua Benedictino 500 ml"
  "Cachantun 600" -> cleanName:"Agua Cachantún 600 ml", familyGroup:"Agua Cachantún 600 ml"
  "coca zero 3l" -> cleanName:"Coca-Cola Zero 3 L", familyGroup:"Coca-Cola 3 L"
  "coca normal 3l" -> cleanName:"Coca-Cola Original 3 L", familyGroup:"Coca-Cola 3 L"
  "benedictino s/g 500ml" -> cleanName:"Agua Benedictino Sin Gas 500 ml", familyGroup:"Agua Benedictino 500 ml"
  "Alteza Oblea Frutilla 140g" -> cleanName:"Alteza Oblea Frutilla 140 g", familyGroup:"Alteza Oblea 140 g"
  "Galleta Chip Kuky Chipers 190g" -> cleanName:"Galleta Kuky Chipers Clásica 190 g", familyGroup:"Galleta Kuky Chipers 190 g"
- Si es perecible/granel o sin marca/formato claro (ej. Pan Marraqueta, Palta, Cilantro, Jabón sin marca, Encendedor, Bolsa Basura), familyGroup: null.`;

interface FastAttempt {
  mode:
    | "generateContent_zero_thinking"
    | "interactions_minimal"
    | "interactions_low";
  model: "gemini-3.5-flash-lite" | "gemini-3.1-flash-lite" | "gemini-4-hydrogen";
  delayBeforeMs: number;
  timeoutMs: number;
}

// Modelos de mayor cuota diaria (evitando modelos con tope bajo de 20/día como gemini-helium)
const FAST_RETRY_PLAN: readonly FastAttempt[] = [
  {
    mode: "interactions_minimal",
    model: "gemini-3.5-flash-lite",
    delayBeforeMs: 0,
    timeoutMs: 28_000,
  },
  {
    mode: "generateContent_zero_thinking",
    model: "gemini-3.1-flash-lite",
    delayBeforeMs: 400,
    timeoutMs: 28_000,
  },
  {
    mode: "interactions_low",
    model: "gemini-4-hydrogen",
    delayBeforeMs: 600,
    timeoutMs: 28_000,
  },
  {
    mode: "interactions_minimal",
    model: "gemini-3.5-flash-lite",
    delayBeforeMs: 1_500,
    timeoutMs: 28_000,
  },
];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableError(err: unknown): boolean {
  const msg =
    err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes("503") ||
    msg.includes("429") ||
    msg.includes("500") ||
    msg.includes("504") ||
    msg.includes("unavailable") ||
    msg.includes("resource_exhausted") ||
    msg.includes("high demand") ||
    msg.includes("overloaded") ||
    msg.includes("timeout") ||
    msg.includes("timed out") ||
    msg.includes("aborted")
  );
}

/**
 * Endpoint ultrarrápido para estandarización masiva en importación CSV/Excel:
 * - Recibe únicamente [{ idx, rawName }] (payload mínimo sin códigos ni precios).
 * - Usa thinkingConfig: { thinkingBudget: 0 } para latencia mínima (< 2s por lote).
 * - Devuelve únicamente [{ idx, cleanName, familyGroup }] para cruce instantáneo en cliente.
 */
export async function POST(request: NextRequest) {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "JSON inválido." }, { status: 400 });
  }

  const parsed = importAiRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ??
          "Lote inválido para limpieza con IA.",
      },
      { status: 400 }
    );
  }

  try {
    const tenant = await requireTenant();
    requireFeature(tenant, "aiCatalogTools");

    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      return NextResponse.json(
        { error: "GEMINI_API_KEY no está configurada." },
        { status: 500 }
      );
    }

    const inputItems = parsed.data.items;
    const compactPayload = JSON.stringify(inputItems);

    let rawJsonText = "";
    let modelUsed = "gemini-3.5-flash-lite";
    let lastErr: unknown = null;

    for (const attempt of FAST_RETRY_PLAN) {
      if (attempt.delayBeforeMs > 0) {
        await sleep(attempt.delayBeforeMs);
      }

      const client = new GoogleGenAI({
        apiKey,
        httpOptions: { timeout: attempt.timeoutMs },
      });

      try {
        modelUsed = attempt.model;

        if (attempt.mode === "generateContent_zero_thinking") {
          const response = await client.models.generateContent({
            model: attempt.model,
            contents: compactPayload,
            config: {
              systemInstruction: COMPACT_SYSTEM_INSTRUCTION,
              responseMimeType: "application/json",
              responseJsonSchema: IMPORT_AI_JSON_SCHEMA,
              thinkingConfig: { thinkingBudget: 0 },
              temperature: 0.1,
            },
          });
          rawJsonText = (response.text ?? "").trim();
        } else {
          const thinkingLevel =
            attempt.mode === "interactions_low" ? "low" : "minimal";
          const interaction = await client.interactions.create(
            {
              model: attempt.model,
              system_instruction: COMPACT_SYSTEM_INSTRUCTION,
              store: false,
              generation_config: {
                thinking_level: thinkingLevel,
                temperature: 0.1,
              },
              input: compactPayload,
              response_format: {
                type: "text",
                mime_type: "application/json",
                schema: IMPORT_AI_JSON_SCHEMA,
              },
            },
            { retries: { strategy: "none" } }
          );
          rawJsonText = (interaction.output_text ?? "").trim();
        }

        if (rawJsonText.length > 0) {
          break;
        }
      } catch (err) {
        lastErr = err;
        console.warn(
          `[POST /api/inventory/import-ai] Falló ${attempt.model} (${attempt.mode}):`,
          err instanceof Error ? err.message : String(err)
        );
        if (!isRetryableError(err)) {
          // Si devuelve 400/404 por modelo específico, probar el siguiente modelo de respaldo
          continue;
        }
      }
    }

    if (!rawJsonText) {
      const errMsg =
        lastErr instanceof Error ? lastErr.message.toLowerCase() : "";
      if (errMsg.includes("429") || errMsg.includes("resource_exhausted") || errMsg.includes("quota")) {
        return NextResponse.json(
          {
            error:
              "Se alcanzó el límite temporal de peticiones de Gemini (429). Usa el botón '⚡ Importar sin IA' para subir tu catálogo de inmediato o reintenta en 1 minuto.",
          },
          { status: 429 }
        );
      }
      throw (
        lastErr ??
        new Error(
          "Los servidores de Gemini están temporalmente saturados. Puedes usar '⚡ Importar sin IA' para continuar de inmediato."
        )
      );
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawJsonText);
    } catch {
      throw new Error("Respuesta JSON inválida desde Gemini.");
    }

    const validated = importAiResponseSchema.safeParse(parsedJson);
    if (!validated.success) {
      throw new Error("Esquema de respuesta inválido desde Gemini.");
    }

    const byIdx = new Map(validated.data.items.map((it) => [it.idx, it]));
    const items = inputItems.map((src) => {
      const hit = byIdx.get(src.idx);
      const cleanName = normalizeLiquidBareSizeInName(
        hit?.cleanName ?? src.rawName
      );
      return {
        idx: src.idx,
        cleanName,
        familyGroup: enforceStrictFamilyGroup(cleanName, hit?.familyGroup),
      };
    });

    return NextResponse.json(
      { items, modelUsed },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    if (err instanceof StoreAuthError) {
      return NextResponse.json(
        { error: err.message },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (err instanceof FeatureDisabledError) {
      return featureDisabledResponse(err);
    }
    console.error("[POST /api/inventory/import-ai] Error:", err);
    return NextResponse.json(
      {
        error: toSafeClientErrorMessage(
          err,
          "No fue posible procesar el lote con IA. Intenta nuevamente."
        ),
      },
      { status: 500 }
    );
  }
}
