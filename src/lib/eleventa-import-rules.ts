/**
 * Reglas de limpieza, deduplicación por precio mayor y clasificación por
 * Sentido Común Comercial (Por Kilo en balanza vs Unidad Entera) para el
 * importador Excel / CSV de eleventa.
 *
 * IMPORTANTE: Nunca asume que un producto es Por Kilo solo porque su código
 * contenga letras o no sea EAN numérico.
 */

export interface PerishableClassification {
  unlimitedStock: boolean;
  isBulk: boolean;
  categoryLabel: "granel_kilo" | "perecible_unidad" | "regular";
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
    .replace(/\bcebollines\b/g, "cebollin")
    .replace(/\bempanadas\b/g, "empanada")
    .replace(/\bsopaipillas\b/g, "sopaipilla")
    .replace(/\bcuchuflis\b/g, "cuchufli")
    .replace(/\bcuchufli(es)?\b/g, "cuchufli")
    .replace(/\bhelados\b/g, "helado");
}

/**
 * 1. Filas basura que se descartan automáticamente al importar eleventa:
 *    - Códigos 150250 o 150280
 *    - Descripciones que contengan 'TRASLADO'
 */
export function isEleventaJunkRow(barcode: string, rawName: string): boolean {
  const rawCode = barcode.trim();
  const cleanCode = rawCode.replace(
    /^0+/,
    (m) => (m.length === rawCode.length ? "0" : "")
  );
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
 * Productos que SIEMPRE se venden por unidad entera (nunca en balanza),
 * aunque tengan código con letras o menciones de formato.
 */
function isStrictlyNonBulkUnitProduct(fixedNorm: string): boolean {
  // Farmacia, aseo, bazar, confitería, helados, abarrotes envasados
  if (
    /\b(eno|sal\s+de\s+fruta|escobillon|escoba|trapero|mopa|cloro|detergente|lavaloza|suavizante|desinfectante|poett|lysoform|jabon|shampoo|acondicionador|balsamo|crema\s+dental|pasta\s+dental|cepillo|papel\s+higienico|confort|nova|toalla|servilleta|panal|encendedor|fosforo|pila|ampolleta|bolsa\s+basura|paracetamol|ibuprofeno|aspirina|tapsin|nastizol|mentholatum|curita|algodon|alcohol|agua\s+oxigenada|cuchufli|helado|paleta|barquillo|chocolito|centella|chirimoya\s+alegre|crazy|mega|dank|savory|trendy|bresler|fruna|alfajor|queque|berlin|dona|donut|pastel|kuchen|torta|pie\s+de|muffin|brownie|medialuna|croissant|super\s*8|chocman|prestigio|sahne|bon\s*o\s*bon|chupete|koyak|cigarro|cigarros|tabaco)\b/.test(
      fixedNorm
    )
  ) {
    return true;
  }

  // Bebidas, jugos, néctares, yogurts, galletas, dulces, salsas, conservas, snacks, pan envasado
  if (
    /\b(jugo|nectar|bebida|coca\s*cola|fanta|sprite|pepsi|bilz|pap|kem|watts|andina|yogurt|yogur|leche|mantequilla|margarina|galleta|chicle|caramelo|gomita|salsa|ketchup|mayonesa|mostaza|mermelada|manjar|compota|conserva|tarro|lata|pure|sopa|caldo|crema|te|infusion|cafe|cereal|snack|frita|fritas|kryzpo|lays|pringles|marco\s+polo|evercrisp|doritos|cheetos|tika|molde|ideal|bimbo|castano|fuchs|cena|soprole|colun|loncoleche|nestle|carozzi|lucchetti|malloa|pomarola|tucapel|miraflores|banquete|traverso|pf\s+envasado|vienesa|salchicha\s+paquete)\b/.test(
      fixedNorm
    )
  ) {
    return true;
  }

  // Envase líquido con volumen (ml, cc, litros) jamás se pesa en balanza
  if (/\b\d+(?:[.,]\d+)?\s*(ml|cc|l|lt|lts|litros)\b/.test(fixedNorm)) {
    return true;
  }

  // Envase industrial con gramaje pequeño fijo (ej. "150 g", "200g", "90 g")
  // que NO menciona explícitamente granel/kilo/laminado
  if (
    /\b\d+(?:[.,]\d+)?\s*(g|gr|grs)\b/.test(fixedNorm) &&
    !/\b(granel|kilo|x\s*kg|por\s*kg|laminado)\b/.test(fixedNorm)
  ) {
    return true;
  }

  return false;
}

/**
 * Clasificación por Sentido Común Comercial (ignora si el código tiene letras):
 *
 * 1. Por Unidad Entera + Stock Ilimitado (isBulk = false, unlimitedStock = true):
 *    Perecibles frescos que se venden por unidad:
 *    - Panadería artesanal por unidad: Empanadas, Sopaipillas
 *    - Frutas y verduras por unidad: Melón Tuna, Pepino Ensalada, Lechuga, Brócoli,
 *      Choclo Entero, Cilantro, Albahaca, Cebollín, Ajo, Betarraga, Rábano,
 *      Zapallo Italiano, Espinaca
 *    - Huevos
 *
 * 2. Por Kilo / Balanza + Stock Ilimitado (isBulk = true, unlimitedStock = true):
 *    ÚNICAMENTE productos pesables en balanza:
 *    - Pan a granel (Marraqueta, Hallulla, Amasado, Coliza, Dobladita, Batido, etc.)
 *    - Carnes, pollo, fiambres y quesos a granel
 *    - Frutas y verduras pesables (Tomate, Palta, Papa, Cebolla, Limón, Ají Verde,
 *      Zanahoria, Zapallo, Poroto Verde, Morrón, Mango, Kiwi, Uva, Mandarina,
 *      Plátano, Aceitunas, Fruta Surtida)
 *    - Comida de mascotas a granel
 *
 * 3. Por Unidad Entera + Stock Normal (isBulk = false, unlimitedStock = false):
 *    Todos los demás productos (Cuchuflí, Helados, abarrotes, limpieza, farmacia
 *    como Eno o Escobillón, bebidas, snacks, etc.).
 */
export function classifyEleventaProduct(
  rawName: string
): PerishableClassification {
  const fixed = fixChileanCatalogTypos(normalizeForMatching(rawName));
  if (!fixed) {
    return { unlimitedStock: false, isBulk: false, categoryLabel: "regular" };
  }

  // PRIORIDAD 1: Perecibles frescos por UNIDAD ENTERA (is_bulk = false, unlimited_stock = true)
  // Evaluar antes de filtros genéricos y antes de Por Kilo (Zapallo Italiano ≠ Zapallo, Cebollín ≠ Cebolla)
  const freshUnitPerishablePatterns: RegExp[] = [
    /\bempanada\b/,
    /\bsopaipilla\b/,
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

  // Proteger falsos positivos como "Sopa de Choclo", "Jugo Melón", "Galleta Ajo", "Helado"
  if (!isStrictlyNonBulkUnitProduct(fixed)) {
    for (const rx of freshUnitPerishablePatterns) {
      if (rx.test(fixed)) {
        return {
          unlimitedStock: true,
          isBulk: false,
          categoryLabel: "perecible_unidad",
        };
      }
    }
  } else {
    // Excepción: Empanada y Sopaipilla siempre son panadería artesanal por unidad (unlimited_stock = true)
    if (/\b(empanada|sopaipilla)\b/.test(fixed) && !/\b(masa|tapas|disco)\b/.test(fixed)) {
      return {
        unlimitedStock: true,
        isBulk: false,
        categoryLabel: "perecible_unidad",
      };
    }
    return { unlimitedStock: false, isBulk: false, categoryLabel: "regular" };
  }

  // PRIORIDAD 2: Productos PESABLES EN BALANZA (is_bulk = true, unlimited_stock = true)

  // 2a. Pan a granel
  if (
    /\bpan\b/.test(fixed) &&
    !/\b(molde|rallado|pita|tostado|dulce|pascua|completo\s+bolsa|hamburguesa\s+bolsa|unidad|un)\b/.test(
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

  // 2b. Frutas y verduras pesables en balanza (lista comercial exacta + Fruta Surtida)
  const bulkProducePatterns: RegExp[] = [
    /\bfruta\s+surtida\b/,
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

  // 2c. Carnes, pollo, fiambres y quesos a granel
  const bulkDeliPatterns: RegExp[] = [
    /\b(jamon|jamonada|salame|mortadela|salchichon|longaniza|choricillo|chorizo|prieta|arrollado|costillar|chuleta|pechuga|trutro|posta|molida|vacuno|cerdo|pollo|pavo|lomo|asiento|plateada|sobrecostilla|bistec|carne)\b/,
    /\bqueso\b/,
  ];

  // Evitar clasificar paquetes cerrados de queso rallado/crema o caldos sabor pollo/carne
  const isPackagedDeli =
    /\b(rallado|crema|untar|sobres|sobre|caldo|sopa|cubito|instantaneo|nugget|hamburguesa\s+caja|patitas|empanada)\b/.test(
      fixed
    );
  if (!isPackagedDeli) {
    for (const rx of bulkDeliPatterns) {
      if (rx.test(fixed)) {
        return {
          unlimitedStock: true,
          isBulk: true,
          categoryLabel: "granel_kilo",
        };
      }
    }
  }

  // 2d. Comida de mascotas a granel (sin envase sellado de peso fijo como "3 kg", "15 kg", "85 g")
  const isPetFood =
    /\b(comida\s+(de\s+)?(perro|gato|mascota)|alimento\s+(de\s+)?(perro|gato|mascota)|master\s*dog|master\s*cat|dog\s*chow|cat\s*chow|champion\s*(dog|cat)?|pedigree|whiskas|cachupin|cannes|sabrokan|sabrocat|fit\s*formula|doko|gati|felix|purina)\b/.test(
      fixed
    );
  const hasSealedBagWeight =
    /\b\d+(?:[.,]\d+)?\s*(kg|kilos?|g|gr|grs|ml)\b/.test(fixed) &&
    !/\b(1\s*kg|kilo|x\s*kg|granel)\b/.test(fixed);
  const isPouchOrCan = /\b(sobre|sachet|pouch|lata|humedo|pat[eé]|snack|hueso|collar|arena)\b/.test(
    fixed
  );
  if (isPetFood && !hasSealedBagWeight && !isPouchOrCan) {
    return {
      unlimitedStock: true,
      isBulk: true,
      categoryLabel: "granel_kilo",
    };
  }

  // Todo lo demás: Por Unidad Entera con stock normal (NUNCA inferir Por Kilo por código con letras)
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
 * 2) Clasifica automáticamente por Sentido Común Comercial (Por Kilo vs Unidad Entera).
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

    const existingIsEan = /^\d{8,}$/.test(existing.barcode.trim());
    const incomingIsEan = /^\d{8,}$/.test(row.barcode.trim());
    const winnerBarcode = existingIsEan
      ? existing.barcode
      : incomingIsEan
        ? row.barcode
        : existing.barcode || row.barcode;

    const winnerClassification = existing.classification.unlimitedStock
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
