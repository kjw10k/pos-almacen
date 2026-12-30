import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getActiveStore, StoreAuthError } from "@/db/store";
import { standardizeProductNamesWithGemini } from "@/lib/gemini-names";
import { sanitizeText, toSafeClientErrorMessage } from "@/lib/sanitize";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const requestSchema = z.object({
  items: z
    .array(
      z.object({
        id: z
          .string()
          .transform((v) => sanitizeText(v, 80))
          .pipe(z.string().min(1).max(80)),
        rawName: z
          .string()
          .transform((v) => sanitizeText(v, 200))
          .pipe(z.string().min(1).max(200)),
      })
    )
    .min(1, "Debes enviar al menos 1 producto para estandarizar.")
    .max(60, "Envía un máximo de 60 productos por lote."),
});

export async function POST(request: NextRequest) {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: "JSON inválido en la solicitud." },
      { status: 400 }
    );
  }

  const parsed = requestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ??
          "Lista de productos inválida para estandarizar.",
      },
      { status: 400 }
    );
  }

  try {
    await getActiveStore();
    const result = await standardizeProductNamesWithGemini(parsed.data.items);
    return NextResponse.json(result, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    if (err instanceof StoreAuthError) {
      return NextResponse.json(
        { error: err.message },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );
    }
    console.error("[POST /api/products/standardize-names] Error:", err);
    return NextResponse.json(
      {
        error: toSafeClientErrorMessage(
          err,
          "No fue posible estandarizar los nombres con IA. Intenta nuevamente."
        ),
      },
      { status: 500 }
    );
  }
}
