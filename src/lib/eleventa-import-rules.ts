/**
 * Reglas de limpieza, deduplicación por precio mayor y clasificación exacta de
 * Perecibles (Stock Ilimitado / Granel por Kilo vs Unidad Entera) para el
 * importador Excel / CSV de eleventa.
 */

export interface PerishableClassification {
  unlimitedStock: boolean;
  isBulk: boolean;
  categoryLabel:
    | "granel_kilo"
    | "perecible_unidad"
    | "regular";
}

export interface RawEleventaRow {
  rowId: string;
  barcode: string;
  originalName: string;
  department?: string;
  costNet: number;
  salePriceGross: number;
  stock: number;
}

export interface DeduplicatedEleventaRow extends RawEleventaRow {
  mergedFromNames: string[];
  classification: PerishableClassification;
}

export interface EleventaCleanupSummary {
  cleanedRows: DeduplicatedEleventaRow[];
  discardedJunkCount: number;
  discardedJunkSamples: string[];
  mergedDuplicatesCount: number;
}

const JUNK_BARCODES = new Set(["150250", "150280"]);

/**
 * Normaliza texto removiendo tildes, signos y pasando a minúsculas.
 */
export function normalizeForMatching(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s./]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Corrige errores tipográficos frecuentes de catálogos eleventa en almacenes chilenos
 * para unificar duplicados y clasificar perecibles correctamente.
 */
export function fixChileanCatalogTypos(normalizedText: string): string {
  return normalizedText
    .replace(/\bbebolla(s)?\b/g, "cebolla$1")
    .replace(/\bcilandro(s)?\b/g, "cilantro$1")
    .replace(/\bbrocolli\b/g, "brocoli")
    .replace(/\bmarraquetas\b/g, "marraqueta")
    .replace(/\bhallullas\b/g, "hallulla")
    .replace(/\baceitunas\b/g, "aceituna")
    .replace(/\blimones\b/g, "limon")
    .replace(/\btomates\b/g, "tomate")
    .replace(/\bpapas\b/g, "papa")
    .replace(/\bpaltas\b/g, "palta")
    .replace(/\bcebollas\b/g, "cebolla")
    .replace(/\bzanahorias\b/g, "zanahoria")
    .replace(/\bmangos\b/g, "mango")
    .replace(/\bkiwis\b/g, "kiwi")
    .replace(/\buvas\b/g, "uva")
    .replace(/\bmandarinas\b/g, "mandarina")
    .replace(/\bplatanos\b/g, "platano")
    .replace(/\bmorrones\b/g, "morron")
    .replace(/\bpimentones\b/g, "pimenton")
    .replace(/\bporotos\s+verdes\b/g, "poroto verde")
    .replace(/\bmelones\b/g, "melon")
    .replace(/\bpepinos\b/g, "pepino")
    .replace(/\blechugas\b/g, "lechuga")
    .replace(/\bchoclos\b/g, "choclo")
    .replace(/\bajos\b/g, "ajo")
    .replace(/\bbetarragas\b/g, "betarraga")
    .replace(/\brabanos\b/g, "rabano")
    .replace(/\brabanitos\b/g, "rabano")
    .replace(/\bespinacas\b/g, "espinaca")
    .replace(/\bhuevos\b/g, "huevo")
    .replace(/\bcebollines\b/g, "cebollin");
}

/**
 * 1. Filas basura que se descartan automáticamente al importar eleventa:
 *    - Códigos 150250 o 150280
 *    - Descripciones que contengan 'TRASLADO'
 */
export function isEleventaJunkRow(barcode: string, rawName: string): boolean {
  const cleanCode = barcode.trim().replace(/^0+/, (m) => (m.length === barcode.trim().length ? "0" : ""));
  const rawCode = barcode.trim();
  if (JUNK_BARCODES.has(rawCode) || JUNK_BARCODES.has(cleanCode)) {
    return true;
  }
  const normName = normalizeForMatching(rawName);
  if (!normName) return true;
  if (normName.includes("traslado")) {
    return true;
  }
  return false;
}

/**
 * Detecta si una descripción corresponde claramente a un snack/envasado industrial
 * (ej. "Papas Fritas Lays 140 g", "Jugo Mango Watts 1.5 L", "Salsa Tomate Carozzi 200 g")
 * para no confundirlo con fruta/verdura fresca o pan a granel.
 */
function isPackagedIndustrialFood(fixedNorm: string): boolean {
  // Bebidas, jugos, néctares, yogurts, galletas, dulces, salsas, conservas, snacks
  if (
    /\b(jugo|nectar|bebida|yogurt|yogur|galleta|chicle|caramelo|helado|salsa|ketchup|mayonesa|mermelada|compota|conserva|tarro|lata|pure|sopa|caldo|crema|te|infusion|cafe|cereal|snack|frita|fritas|kryzpo|lays|pringles|marco polo|evercrisp|doritos|cheetos|tika|molde|ideal|bimbo|castano|fuchs|cena|watt|watts|andina|soprole|colun|loncoleche|nestle|carozzi|lucchetti|malloa|pomarola|tucapel|miraflores|banquete|traverso)\b/.test(
      fixedNorm
    )
  ) {
    return true;
  }

  // Envase con volumen (ml, cc, litros) casi nunca es perecible fresco por kilo/unidad
  if (/\b\d+(?:[.,]\d+)?\s*(ml|cc|l|lt|lts|litros)\b/.test(fixedNorm)) {
    return true;
  }

  // Envase pequeño con gramaje fijo (ej. "150 g", "200g") que NO menciona granel/kilo/laminado
  if (
    /\b\d+(?:[.,]\d+)?\s*(g|gr|grs)\b/.test(fixedNorm) &&
    !/\b(granel|kilo|kg|laminado|fresco|porcion|bandeja)\b/.test(fixedNorm)
  ) {
    return true;
  }

  return false;
}

/**
 * 3. Clasificación exacta de Perecibles:
 *    - Por Unidad Entera (isBulk = false, unlimitedStock = true):
 *      Melón Tuna, Pepino Ensalada, Lechuga, Brócoli, Choclo Entero, Cilantro,
 *      Albahaca, Cebollín, Ajo, Betarraga, Rábano, Zapallo Italiano, Espinaca, Huevos.
 *    - Por Kilo (isBulk = true, unlimitedStock = true):
 *      Pan a granel, frutas/verduras por kilo (Ají Verde, Palta, Tomate, Limón, Papa,
 *      Cebolla, Zanahoria, Zapallo, Poroto Verde, Morrón, Mango, Kiwi, Uva, Mandarina,
 *      Plátano, Aceitunas) y carnes/fiambres/quesos a granel.
 */
export function classifyEleventaProduct(
  rawName: string
): PerishableClassification {
  const fixed = fixChileanCatalogTypos(normalizeForMatching(rawName));
  if (!fixed) {
    return { unlimitedStock: false, isBulk: false, categoryLabel: "regular" };
  }

  // Evitar falsos positivos en snacks, salsas, bebidas sabor fruta o pan de molde envasado
  if (isPackagedIndustrialFood(fixed)) {
    return { unlimitedStock: false, isBulk: false, categoryLabel: "regular" };
  }

  // PRIORIDAD 1: Perecibles por UNIDAD ENTERA (is_bulk = false, unlimited_stock = true)
  // (Se evalúan primero para que "Zapallo Italiano" y "Cebollín" no caigan en "Zapallo"/"Cebolla")
  const unitPerishablePatterns: RegExp[] = [
    /\bmelon(\s+tuna)?\b/,
    /\bpepino(\s+ensalada)?\b/,
    /\blechuga\b/,
    /\bbrocoli\b/,
    /\bchoclo(\s+entero)?\b/,
    /\bcilantro\b/,
    /\balbahaca\b/,
    /\bcebollin\b/,
    /\bajo\b/,
    /\bbetarraga\b/,
    /\brabano\b/,
    /\bzapallo\s+italiano\b/,
    /\bz\.?\s*italiano\b/,
    /\bespinaca\b/,
    /\bhuevo\b/,
  ];

  for (const rx of unitPerishablePatterns) {
    if (rx.test(fixed)) {
      return {
        unlimitedStock: true,
        isBulk: false,
        categoryLabel: "perecible_unidad",
      };
    }
  }

  // PRIORIDAD 2: Perecibles POR KILO (is_bulk = true, unlimited_stock = true)

  // 2a. Pan a granel
  if (
    /\bpan\b/.test(fixed) &&
    !/\b(molde|rallado|pita|tostado|dulce|pascua|completo\s+bolsa|hamburguesa\s+bolsa)\b/.test(
      fixed
    )
  ) {
    if (
      /\b(marraqueta|hallulla|amasado|coliza|dobladita|batido|frances|corriente|especial|granel|kilo|kg|bocado|integral|centeno|fricandela|ciabatta)\b/.test(
        fixed
      ) ||
      /^pan(\s+[a-z]+){0,2}$/.test(fixed)
    ) {
      return {
        unlimitedStock: true,
        isBulk: true,
        categoryLabel: "granel_kilo",
      };
    }
  }
  if (/\b(marraqueta|hallulla|pan\s+amasado|coliza|dobladita)\b/.test(fixed)) {
    return {
      unlimitedStock: true,
      isBulk: true,
      categoryLabel: "granel_kilo",
    };
  }

  // 2b. Frutas y verduras por kilo (lista exacta solicitada)
  const bulkProducePatterns: RegExp[] = [
    /\baji(\s+verde)?\b/,
    /\bpalta\b/,
    /\btomate\b/,
    /\blimon\b/,
    /\bpapa\b/,
    /\bcebolla\b/,
    /\bzanahoria\b/,
    /\bzapallo\b/,
    /\bporoto\s+verde\b/,
    /\b(morron|pimenton|pimiento)\b/,
    /\bmango\b/,
    /\bkiwi\b/,
    /\buva\b/,
    /\bmandarina\b/,
    /\bplatano\b/,
    /\baceituna\b/,
  ];

  for (const rx of bulkProducePatterns) {
    if (rx.test(fixed)) {
      return {
        unlimitedStock: true,
        isBulk: true,
        categoryLabel: "granel_kilo",
      };
    }
  }

  // 2c. Carnes, fiambres y quesos a granel
  const bulkDeliPatterns: RegExp[] = [
    /\b(jamon|jamonada|salame|mortadela|salchichon|longaniza|choricillo|chorizo|prieta|arrollado|costillar|chuleta|pechuga|trutro|posta|molida|vacuno|cerdo|pollo|pavo|lomo|asiento|plateada|sobrecostilla|bistec|carne)\b/,
    /\bqueso\b/,
  ];

  for (const rx of bulkDeliPatterns) {
    if (rx.test(fixed)) {
      return {
        unlimitedStock: true,
        isBulk: true,
        categoryLabel: "granel_kilo",
      };
    }
  }

  // 2d. Cualquier otro producto que explícitamente diga "granel" o "kilo" / "x kg"
  if (
    /\b(a\s+granel|granel|por\s+kilo|x\s*kg|x\s*kilo)\b/.test(fixed) &&
    !/\b\d+\s*kg\b/.test(fixed)
  ) {
    return {
      unlimitedStock: true,
      isBulk: true,
      categoryLabel: "granel_kilo",
    };
  }

  return { unlimitedStock: false, isBulk: false, categoryLabel: "regular" };
}

/**
 * Palabras de relleno de formato/venta en perecibles que NO distinguen dos productos
 * (ej. "Mango Fruta" vs "Mango Kilo", "Cebolla Kilo" vs "Bebolla Granel",
 * "Cilandro Granel Porcion" vs "Ramita Cilantro").
 */
const PERISHABLE_FILLER_TOKENS = new Set([
  "fruta",
  "verdura",
  "kilo",
  "kg",
  "granel",
  "porcion",
  "ramita",
  "rama",
  "atado",
  "paquete",
  "unidad",
  "un",
  "entero",
  "entera",
  "suelto",
  "suelta",
  "fresco",
  "fresca",
  "de",
  "del",
  "la",
  "el",
  "x",
  "por",
]);

/**
 * Calcula una clave canónica de deduplicación dentro del CSV de eleventa:
 * - Para perecibles (unlimitedStock = true): corrige typos ("bebolla"->"cebolla",
 *   "cilandro"->"cilantro"), quita palabras de formato ("fruta", "kilo", "granel",
 *   "porcion", "ramita", "entero") y ordena los tokens de núcleo para fusionar
 *   duplicados reales dejando el precio mayor.
 * - Para productos regulares: solo fusiona si comparten exactamente el mismo código
 *   de barras real o exactamente el mismo nombre normalizado.
 */
export function buildEleventaDedupKey(
  rawName: string,
  barcode: string,
  classification: PerishableClassification
): string {
  const fixed = fixChileanCatalogTypos(normalizeForMatching(rawName));

  if (classification.unlimitedStock) {
    const coreTokens = fixed
      .split(" ")
      .filter((t) => t.length > 0 && !PERISHABLE_FILLER_TOKENS.has(t));

    if (coreTokens.length > 0) {
      const uniqueSorted = Array.from(new Set(coreTokens)).sort();
      return `perishable:${uniqueSorted.join(" ")}`;
    }
  }

  const cleanBarcode = barcode.trim();
  if (cleanBarcode.length >= 6 && /^\d+$/.test(cleanBarcode)) {
    return `barcode:${cleanBarcode}`;
  }

  return `name:${fixed}`;
}

function scoreNameQuality(name: string): number {
  const lower = normalizeForMatching(name);
  let score = 0;
  // Penalizar typos conocidos para preferir el nombre mejor escrito al fusionar
  if (/\bbebolla|\bcilandro|\bbrocolli/.test(lower)) score -= 50;
  // Preferir nombres concisos y claros
  score += Math.min(20, name.trim().length);
  return score;
}

/**
 * Ejecuta limpieza y deduplicación completa sobre las filas crudas del CSV de eleventa:
 * 1) Descarta filas basura (códigos 150250, 150280 o 'TRASLADO').
 * 2) Clasifica automáticamente Perecibles Por Kilo vs Por Unidad Entera.
 * 3) Unifica duplicados (por clave canónica de perecible, código o nombre) conservando
 *    siempre el precio de venta MAYOR.
 */
export function cleanAndDeduplicateEleventaRows(
  rawRows: RawEleventaRow[]
): EleventaCleanupSummary {
  const discardedJunkSamples: string[] = [];
  let discardedJunkCount = 0;
  let mergedDuplicatesCount = 0;

  const byKey = new Map<string, DeduplicatedEleventaRow>();
  const orderedKeys: string[] = [];

  for (const row of rawRows) {
    if (isEleventaJunkRow(row.barcode, row.originalName)) {
      discardedJunkCount += 1;
      if (discardedJunkSamples.length < 8) {
        discardedJunkSamples.push(
          row.barcode ? `${row.barcode} — ${row.originalName}` : row.originalName
        );
      }
      continue;
    }

    const classification = classifyEleventaProduct(row.originalName);
    const dedupKey = buildEleventaDedupKey(
      row.originalName,
      row.barcode,
      classification
    );

    const existing = byKey.get(dedupKey);
    if (!existing) {
      byKey.set(dedupKey, {
        ...row,
        mergedFromNames: [],
        classification,
      });
      orderedKeys.push(dedupKey);
      continue;
    }

    // Duplicado detectado -> unificar conservando SIEMPRE el precio de venta MAYOR
    mergedDuplicatesCount += 1;

    const higherPrice = Math.max(existing.salePriceGross, row.salePriceGross);
    const higherCost = Math.max(existing.costNet, row.costNet);

    // Elegir el nombre más limpio (priorizando sin typos y luego el del precio mayor)
    const existingScore =
      scoreNameQuality(existing.originalName) +
      (existing.salePriceGross >= row.salePriceGross ? 5 : 0);
    const incomingScore =
      scoreNameQuality(row.originalName) +
      (row.salePriceGross > existing.salePriceGross ? 5 : 0);

    const keepIncomingName = incomingScore > existingScore;
    const winnerName = keepIncomingName ? row.originalName : existing.originalName;
    const absorbedLabel = keepIncomingName
      ? `${existing.originalName} ($${existing.salePriceGross.toLocaleString("es-CL")})`
      : `${row.originalName} ($${row.salePriceGross.toLocaleString("es-CL")})`;

    // Conservar código de barras real (EAN >= 8 dígitos) si alguno lo tiene
    const existingIsEan = /^\d{8,}$/.test(existing.barcode.trim());
    const incomingIsEan = /^\d{8,}$/.test(row.barcode.trim());
    const winnerBarcode = existingIsEan
      ? existing.barcode
      : incomingIsEan
        ? row.barcode
        : existing.barcode || row.barcode;

    // Si alguno fue clasificado como perecible, mantener la clasificación más específica
    const winnerClassification =
      existing.classification.unlimitedStock
        ? existing.classification
        : classification;

    byKey.set(dedupKey, {
      ...existing,
      barcode: winnerBarcode,
      originalName: winnerName,
      department: existing.department?.trim() || row.department?.trim() || "",
      costNet: higherCost,
      salePriceGross: higherPrice,
      stock: winnerClassification.unlimitedStock
        ? 0
        : Math.max(existing.stock, row.stock),
      mergedFromNames: [...existing.mergedFromNames, absorbedLabel],
      classification: winnerClassification,
    });
  }

  return {
    cleanedRows: orderedKeys.map((k) => byKey.get(k)!),
    discardedJunkCount,
    discardedJunkSamples,
    mergedDuplicatesCount,
  };
}
