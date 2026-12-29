/**
 * Normaliza un RUT chileno para comparaciones consistentes (ej. "76.123.456-k" -> "76123456-K").
 */
export function normalizeSupplierRut(
  rut: string | null | undefined
): string | null {
  if (!rut) return null;
  const cleaned = rut.replace(/[\.\s]/g, "").trim().toUpperCase();
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * Normaliza un código SKU de proveedor o código de barras.
 */
export function normalizeSupplierSku(
  sku: string | null | undefined
): string | null {
  if (!sku) return null;
  const cleaned = sku.trim();
  return cleaned.length > 0 ? cleaned : null;
}
