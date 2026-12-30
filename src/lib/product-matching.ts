/**
 * Utilidades de comparación de variantes y tamaños chilenos para evitar falsos
 * cruces entre variantes distintas de la misma familia (ej. Coca-Cola Zero 3 L
 * vs Coca-Cola Original 3 L, o Agua Benedictino Con Gas vs Sin Gas).
 */

function normalizeForMatch(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/,/g, ".")
    .replace(/\bcoca[\s-]*cola\b/g, "coca cola")
    .replace(/\bs\/g\b/g, "sin gas")
    .replace(/\bc\/g\b/g, "con gas")
    .replace(/\bs\/a\b/g, "sin azucar")
    .replace(/\bnormal\b/g, "original")
    .replace(/[^a-z0-9.\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractSizeSignature(text: string): string | null {
  const norm = normalizeForMatch(text);
  const match = norm.match(
    /\b(\d+(?:\.\d+)?)\s*(ml|cc|l|lt|lts|litros?|g|gr|grs|kg|kilos?|k)\b/
  );
  if (!match) return null;

  const num = Number.parseFloat(match[1]);
  if (!Number.isFinite(num)) return null;

  let unit = match[2];
  if (unit === "cc") unit = "ml";
  else if (unit.startsWith("l")) unit = "l";
  else if (unit === "gr" || unit === "grs") unit = "g";
  else if (unit.startsWith("k")) unit = "kg";

  // Normalizar 1000 ml -> 1 l y 1000 g -> 1 kg para comparar consistentemente
  if (unit === "ml" && num >= 1000 && num % 100 === 0) {
    return `${num / 1000}l`;
  }
  if (unit === "g" && num >= 1000 && num % 100 === 0) {
    return `${num / 1000}kg`;
  }

  return `${num}${unit}`;
}

function extractVariantGroup(
  text: string
): {
  sugar: "zero" | "light" | "original" | null;
  gas: "sin_gas" | "con_gas" | null;
  milkFat: "entera" | "semi" | "descremada" | null;
} {
  const norm = normalizeForMatch(text);

  let sugar: "zero" | "light" | "original" | null = null;
  if (/\b(zero|sin azucar)\b/.test(norm)) sugar = "zero";
  else if (/\blight\b/.test(norm)) sugar = "light";
  else if (/\b(original|clasic[ao]s?)\b/.test(norm)) sugar = "original";

  let gas: "sin_gas" | "con_gas" | null = null;
  if (/\bsin gas\b/.test(norm)) gas = "sin_gas";
  else if (/\bcon gas\b/.test(norm)) gas = "con_gas";

  let milkFat: "entera" | "semi" | "descremada" | null = null;
  if (/\bsemidescremada\b/.test(norm)) milkFat = "semi";
  else if (/\bdescremada\b/.test(norm)) milkFat = "descremada";
  else if (/\bentera\b/.test(norm)) milkFat = "entera";

  return { sugar, gas, milkFat };
}

/**
 * Devuelve false si dos nombres representan explícitamente distintos tamaños o
 * variantes mutuamente excluyentes (ej. Zero vs Original, Sin Gas vs Con Gas).
 */
export function areVariantsCompatible(nameA: string, nameB: string): boolean {
  const sizeA = extractSizeSignature(nameA);
  const sizeB = extractSizeSignature(nameB);
  if (sizeA && sizeB && sizeA !== sizeB) {
    return false;
  }

  const varA = extractVariantGroup(nameA);
  const varB = extractVariantGroup(nameB);

  if (varA.sugar && varB.sugar && varA.sugar !== varB.sugar) return false;
  if (varA.gas && varB.gas && varA.gas !== varB.gas) return false;
  if (varA.milkFat && varB.milkFat && varA.milkFat !== varB.milkFat) {
    return false;
  }

  return true;
}

const STOPWORDS = new Set(["de", "la", "el", "en", "con", "sin", "bebida", "agua"]);

export function computeTokenSimilarity(nameA: string, nameB: string): number {
  const tokensA = new Set(
    normalizeForMatch(nameA)
      .split(" ")
      .filter((t) => t.length > 0 && !STOPWORDS.has(t))
  );
  const tokensB = new Set(
    normalizeForMatch(nameB)
      .split(" ")
      .filter((t) => t.length > 0 && !STOPWORDS.has(t))
  );

  if (tokensA.size === 0 || tokensB.size === 0) return 0;

  let intersection = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) intersection += 1;
  }

  const union = tokensA.size + tokensB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

/**
 * Similitud rápida por trigramas en memoria (equivalente a pg_trgm similarity)
 * para cruzar miles de filas del CSV contra el catálogo local en milisegundos.
 */
export function computeTrigramSimilarity(nameA: string, nameB: string): number {
  const a = normalizeForMatch(nameA);
  const b = normalizeForMatch(nameB);
  if (!a || !b) return 0;
  if (a === b) return 1;

  const toTrigrams = (str: string): Set<string> => {
    const padded = `  ${str} `;
    const set = new Set<string>();
    for (let i = 0; i <= padded.length - 3; i += 1) {
      set.add(padded.slice(i, i + 3));
    }
    return set;
  };

  const setA = toTrigrams(a);
  const setB = toTrigrams(b);
  if (setA.size === 0 || setB.size === 0) return 0;

  let common = 0;
  for (const tri of setA) {
    if (setB.has(tri)) common += 1;
  }
  const union = setA.size + setB.size - common;
  return union > 0 ? common / union : 0;
}
