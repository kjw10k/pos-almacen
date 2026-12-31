"use client";

export interface VerticalProductFieldsProps {
  businessType: string;
  metadata: Record<string, unknown>;
  onChangeMetadata: (next: Record<string, unknown>) => void;
  disabled?: boolean;
}

/**
 * Slot extensible por vertical dentro de `ProductFormModal`.
 * Para el rubro base `"almacen"` no renderiza campos adicionales (`null`).
 * Futuros rubros registran aquí sus campos específicos sobre `product.metadata`
 * sin modificar el formulario base.
 */
export function VerticalProductFields({
  businessType,
}: VerticalProductFieldsProps) {
  switch (businessType) {
    case "almacen":
    default:
      return null;
  }
}
