import { z } from "zod";
import { lightweightMetadataSchema } from "@/config/verticals";
import { breakdownGrossCLP } from "./currency";
import {
  formatChileanRut,
  sanitizeOptionalText,
  sanitizeText,
  validateChileanRut,
  validateSafeLogoDataUrl,
} from "./sanitize";

const requiredSanitizedText = (maxLen: number, emptyMessage: string) =>
  z
    .string()
    .transform((v) => sanitizeText(v, maxLen))
    .pipe(z.string().min(1, emptyMessage).max(maxLen));

const optionalSanitizedText = (maxLen: number) =>
  z
    .string()
    .optional()
    .nullable()
    .transform((v) => sanitizeOptionalText(v, maxLen));

export const optionalChileanRutSchema = z
  .string()
  .optional()
  .nullable()
  .transform((v) => sanitizeOptionalText(v, 30))
  .superRefine((v, ctx) => {
    if (v === null) return;
    const result = validateChileanRut(v);
    if (!result.valid) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "RUT inválido",
      });
    }
  })
  .transform((v) => (v ? formatChileanRut(v) : null));

export const safeLogoUrlSchema = z
  .string()
  .optional()
  .nullable()
  .transform((v) => {
    if (typeof v !== "string") return null;
    const trimmed = v.trim();
    return trimmed.length > 0 ? trimmed : null;
  })
  .superRefine((val, ctx) => {
    if (!val) return;
    const check = validateSafeLogoDataUrl(val);
    if (!check.ok) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: check.error ?? "Logo inválido.",
      });
    }
  });

export const paymentMethodSchema = z.enum(["cash", "card", "mixed", "credit"]);
export const cardTypeSchema = z.enum(["debit", "credit"]);
export const saleItemTypeSchema = z.enum([
  "CATALOG",
  "AD_HOC",
  "DEPOSIT",
]);

export const syncSaleItemSchema = z
  .object({
    productId: z.number().int().positive().nullable(),
    itemType: saleItemTypeSchema.optional().default("CATALOG"),
    productNameSnapshot: requiredSanitizedText(
      200,
      "El nombre del producto es obligatorio"
    ),
    barcodeSnapshot: optionalSanitizedText(80),
    departmentSnapshot: optionalSanitizedText(80),
    unitCostNetSnapshot: z.number().int().min(0).max(2_000_000_000, "Costo fuera de rango").nullable(),
    unitPriceGross: z.number().int().positive("Precio unitario debe ser positivo").max(2_000_000_000, "Precio unitario fuera de rango"),
    quantity: z
      .number()
      .positive("La cantidad debe ser mayor a 0")
      .max(100000, "Cantidad fuera de rango")
      .transform((v) => Math.round(v * 1000) / 1000),
    lineTotalGross: z.number().int().positive().max(2_000_000_000, "Subtotal fuera de rango"),
  })
  .refine(
    (item) => {
      const expected = Math.round(item.unitPriceGross * item.quantity);
      if (Number.isInteger(item.quantity)) {
        return item.lineTotalGross === expected;
      }
      // Para ventas por peso decimal (kg) o por monto en pesos (ej. "$1.000 de pan" -> 0.455 kg),
      // tolera el pequeño redondeo de 0.001 kg al multiplicar por el precio por kilo.
      const tolerance = Math.max(10, Math.ceil(item.unitPriceGross * 0.002));
      return Math.abs(item.lineTotalGross - expected) <= tolerance;
    },
    {
      message: "lineTotalGross no coincide con unitPriceGross * quantity",
    }
  );

export const syncSalePayloadSchema = z
  .object({
    clientSaleId: z.string().uuid(),
    soldAt: z.string().datetime({ offset: true }),
    paymentMethod: paymentMethodSchema,
    cardType: cardTypeSchema.nullable().default(null),
    cashAmount: z.number().int().min(0).max(2_000_000_000),
    cardAmount: z.number().int().min(0).max(2_000_000_000),
    creditAmount: z.number().int().min(0).max(2_000_000_000).default(0),
    creditCustomerId: z.string().uuid().nullable().optional().default(null),
    creditCustomerNameSnapshot: optionalSanitizedText(120),
    creditCustomerPhoneSnapshot: optionalSanitizedText(40),
    creditCustomerNotesSnapshot: optionalSanitizedText(240),
    cashReceived: z.number().int().min(0).max(2_000_000_000).nullable(),
    changeGiven: z.number().int().min(0).max(2_000_000_000).nullable(),
    netAmount: z.number().int().min(0).max(2_000_000_000),
    taxAmount: z.number().int().min(0).max(2_000_000_000),
    totalAmount: z
      .number()
      .int()
      .positive("El total de la venta debe ser mayor a $0 CLP")
      .max(2_000_000_000, "Total fuera de rango"),
    taxRate: z.literal(19),
    metadata: lightweightMetadataSchema.optional(),
    items: z.array(syncSaleItemSchema).min(1, "La venta debe tener al menos 1 producto"),
  })
  .superRefine((data, ctx) => {
    const itemsTotal = data.items.reduce(
      (sum, item) => sum + item.lineTotalGross,
      0
    );
    if (itemsTotal !== data.totalAmount) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "El totalAmount no coincide con la suma de las líneas",
        path: ["totalAmount"],
      });
    }

    if (data.netAmount + data.taxAmount !== data.totalAmount) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "netAmount + taxAmount debe cuadrar exactamente con totalAmount",
        path: ["taxAmount"],
      });
    }

    const expected = breakdownGrossCLP(data.totalAmount);
    if (
      data.netAmount !== expected.netAmount ||
      data.taxAmount !== expected.taxAmount
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Desglose de IVA 19% no cumple la fórmula estándar CLP",
        path: ["netAmount"],
      });
    }

    if (data.cashAmount + data.cardAmount + data.creditAmount !== data.totalAmount) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "cashAmount + cardAmount + creditAmount debe cuadrar exactamente con totalAmount",
        path: ["cashAmount"],
      });
    }

    if (data.paymentMethod === "cash") {
      if (data.cardType !== null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Ventas en efectivo no deben incluir cardType",
          path: ["cardType"],
        });
      }
      if (
        data.cashAmount !== data.totalAmount ||
        data.cardAmount !== 0 ||
        data.creditAmount !== 0
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Ventas en efectivo deben asignar el 100% a cashAmount",
          path: ["cashAmount"],
        });
      }
      if (data.cashReceived === null || data.cashReceived < data.totalAmount) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "El efectivo recibido debe ser mayor o igual al total",
          path: ["cashReceived"],
        });
      } else if (data.changeGiven !== data.cashReceived - data.totalAmount) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "El vuelto calculado no cuadra con el efectivo recibido",
          path: ["changeGiven"],
        });
      }
    } else if (data.paymentMethod === "card") {
      if (data.cardType === null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Selecciona Débito o Crédito para pago con Tarjeta",
          path: ["cardType"],
        });
      }
      if (
        data.cardAmount !== data.totalAmount ||
        data.cashAmount !== 0 ||
        data.creditAmount !== 0
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Ventas con tarjeta deben asignar el 100% a cardAmount",
          path: ["cardAmount"],
        });
      }
      if (data.cashReceived !== null || data.changeGiven !== null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Ventas con tarjeta no registran cashReceived ni vuelto",
          path: ["cashReceived"],
        });
      }
    } else if (data.paymentMethod === "credit") {
      if (!data.creditCustomerId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Selecciona un cliente para registrar la venta como Fiado",
          path: ["creditCustomerId"],
        });
      }
      if (
        data.creditAmount !== data.totalAmount ||
        data.cashAmount !== 0 ||
        data.cardAmount !== 0
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Ventas fiadas deben asignar el 100% a creditAmount",
          path: ["creditAmount"],
        });
      }
      if (
        data.cardType !== null ||
        data.cashReceived !== null ||
        data.changeGiven !== null
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Ventas fiadas no registran tarjeta ni vuelto",
          path: ["creditCustomerId"],
        });
      }
    } else {
      // paymentMethod === "mixed"
      if (data.cardType === null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Selecciona Débito o Crédito para el saldo con Tarjeta",
          path: ["cardType"],
        });
      }
      if (data.cashAmount <= 0 || data.cashAmount >= data.totalAmount || data.creditAmount !== 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            "En Pago Mixto, el monto en efectivo debe ser mayor a $0 y menor al total",
          path: ["cashAmount"],
        });
      }
      if (data.cardAmount !== data.totalAmount - data.cashAmount) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "El saldo con tarjeta debe ser igual a total - efectivo",
          path: ["cardAmount"],
        });
      }
      if (data.cashReceived !== null || data.changeGiven !== null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Pago Mixto no registra vuelto en cashReceived",
          path: ["cashReceived"],
        });
      }
    }
  });

export type SyncSalePayload = z.infer<typeof syncSalePayloadSchema>;

const optionalBarcodeSchema = z
  .string()
  .optional()
  .nullable()
  .transform((v) => sanitizeOptionalText(v, 80));

export const pricingModeSchema = z.enum(["margin", "fixed_suggested"]);

const optionalDepartmentSchema = z
  .string()
  .optional()
  .nullable()
  .transform((v) => sanitizeOptionalText(v, 80));

const optionalFamilyGroupSchema = z
  .string()
  .optional()
  .nullable()
  .transform((v) => sanitizeOptionalText(v, 120));

export const createProductSchema = z.object({
  barcode: optionalBarcodeSchema,
  name: requiredSanitizedText(160, "Nombre obligatorio"),
  department: optionalDepartmentSchema,
  familyGroup: optionalFamilyGroupSchema,
  costNet: z.number().int("Costo inválido").min(0, "Costo inválido"),
  salePriceGross: z
    .number()
    .int("Precio inválido")
    .min(1, "Precio mínimo: $1"),
  pricingMode: pricingModeSchema.default("margin"),
  targetMarginPercent: z
    .number()
    .int("Recargo inválido")
    .min(0, "Recargo entre 0% y 500%")
    .max(500, "Recargo entre 0% y 500%")
    .default(30),
  stock: z.number().int("Stock inválido").min(0, "Stock inválido"),
  minStock: z
    .number()
    .int("Stock mínimo inválido")
    .min(0, "Stock mínimo inválido"),
  unlimitedStock: z.boolean().default(false),
  isBulk: z.boolean().default(false),
  metadata: lightweightMetadataSchema.optional(),
});

export type CreateProductInput = z.infer<typeof createProductSchema>;

export const updateProductSchema = z.object({
  id: z.number().int().positive(),
  barcode: optionalBarcodeSchema,
  name: requiredSanitizedText(160, "Nombre obligatorio"),
  department: optionalDepartmentSchema,
  familyGroup: optionalFamilyGroupSchema,
  costNet: z.number().int("Costo inválido").min(0, "Costo inválido"),
  salePriceGross: z
    .number()
    .int("Precio inválido")
    .min(1, "Precio mínimo: $1"),
  pricingMode: pricingModeSchema.default("margin"),
  targetMarginPercent: z
    .number()
    .int("Recargo inválido")
    .min(0, "Recargo entre 0% y 500%")
    .max(500, "Recargo entre 0% y 500%")
    .default(30),
  minStock: z
    .number()
    .int("Stock mínimo inválido")
    .min(0, "Stock mínimo inválido"),
  unlimitedStock: z.boolean().default(false),
  isBulk: z.boolean().default(false),
  isActive: z.boolean().optional(),
  metadata: lightweightMetadataSchema.optional(),
});

export type UpdateProductInput = z.infer<typeof updateProductSchema>;

export const bulkUpdatePricesSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("set_exact"),
    productIds: z
      .array(z.number().int().positive())
      .min(1, "Selecciona al menos 1 producto"),
    exactPriceGross: z
      .number()
      .int("El precio debe ser un entero CLP")
      .min(1, "El precio debe ser mayor o igual a $1 CLP"),
  }),
  z.object({
    mode: z.literal("adjust_fixed"),
    productIds: z
      .array(z.number().int().positive())
      .min(1, "Selecciona al menos 1 producto"),
    deltaAmount: z
      .number()
      .int("El ajuste debe ser un entero CLP")
      .refine((v) => v !== 0, "El monto de ajuste no puede ser 0"),
  }),
  z.object({
    mode: z.literal("adjust_percent"),
    productIds: z
      .array(z.number().int().positive())
      .min(1, "Selecciona al menos 1 producto"),
    percentDelta: z
      .number()
      .min(-95, "No puedes reducir más del 95%")
      .max(500, "No puedes aumentar más del 500%")
      .refine((v) => v !== 0, "El porcentaje no puede ser 0"),
  }),
]);

export type BulkUpdatePricesInput = z.infer<typeof bulkUpdatePricesSchema>;

export const registerStockEntrySchema = z.object({
  productId: z.number().int().positive(),
  movementType: z.enum(["manual_entry", "adjustment"]),
  quantityDelta: z
    .number()
    .int("Cantidad debe ser un número entero")
    .refine((val) => val !== 0, "La variación de stock no puede ser 0"),
  unitCostNet: z.number().int().min(0).nullable().optional(),
  note: optionalSanitizedText(300),
});

export type RegisterStockEntryInput = z.infer<typeof registerStockEntrySchema>;

export const updateStoreSettingsSchema = z.object({
  name: requiredSanitizedText(120, "Nombre del almacén obligatorio"),
  rut: optionalChileanRutSchema,
  address: optionalSanitizedText(200),
  logoUrl: safeLogoUrlSchema,
  primaryColor: z
    .string()
    .trim()
    .regex(/^#[0-9a-fA-F]{6}$/, "Color inválido")
    .default("#10b981"),
  ticketFooter: optionalSanitizedText(260),
  ticketWidthMm: z.union([z.literal(58), z.literal(80)]),
});

export type UpdateStoreSettingsInput = z.infer<
  typeof updateStoreSettingsSchema
>;

const confirmInvoiceItemExistingSchema = z
  .object({
    mode: z.literal("match_existing"),
    productId: z.number().int().positive(),
    rawCode: optionalBarcodeSchema,
    rawDescription: requiredSanitizedText(240, "Descripción de producto requerida"),
    quantity: z.number().int("Cantidad debe ser entera").positive("Cantidad debe ser mayor a 0"),
    unitCostNet: z.number().int("Costo neto debe ser entero CLP").min(0),
    discountNet: z.number().int("Descuento debe ser entero CLP").min(0).default(0),
    unitsPerPack: z.number().int().min(1).max(10000).default(1),
    unpackToUnits: z.boolean().default(false),
    isBulkKg: z.boolean().default(false),
    weightKg: z.number().positive("Kilos debe ser mayor a 0").max(100000).optional(),
    lineTotalNetOverride: z.number().int("Total neto debe ser entero CLP").min(0).optional(),
    newBarcode: optionalBarcodeSchema,
    newSalePriceGross: z.number().int().min(1, "Precio de venta debe ser mayor o igual a $1 CLP").optional(),
  })
  .superRefine((item, ctx) => {
    if (item.isBulkKg && (!item.weightKg || item.weightKg <= 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Ingresa los kilos facturados (> 0) para ítems Por Kilo.",
        path: ["weightKg"],
      });
    }
  });

const confirmInvoiceItemNewSchema = z
  .object({
    mode: z.literal("create_new"),
    rawCode: optionalBarcodeSchema,
    rawDescription: requiredSanitizedText(240, "Descripción de producto requerida"),
    newProductName: requiredSanitizedText(160, "El nombre del nuevo producto es obligatorio"),
    newBarcode: optionalBarcodeSchema,
    newSalePriceGross: z
      .number()
      .int("Precio de venta debe ser entero CLP")
      .min(1, "El precio de venta debe ser mayor o igual a $1 CLP"),
    newPricingMode: pricingModeSchema.default("margin"),
    newTargetMarginPercent: z.number().int().min(0).max(500).default(30),
    newMinStock: z.number().int().min(0).default(5),
    quantity: z.number().int("Cantidad debe ser entera").positive("Cantidad debe ser mayor a 0"),
    unitCostNet: z.number().int("Costo neto debe ser entero CLP").min(0),
    discountNet: z.number().int("Descuento debe ser entero CLP").min(0).default(0),
    unitsPerPack: z.number().int().min(1).max(10000).default(1),
    unpackToUnits: z.boolean().default(false),
    isBulkKg: z.boolean().default(false),
    weightKg: z.number().positive("Kilos debe ser mayor a 0").max(100000).optional(),
    lineTotalNetOverride: z.number().int("Total neto debe ser entero CLP").min(0).optional(),
  })
  .superRefine((item, ctx) => {
    if (item.isBulkKg && (!item.weightKg || item.weightKg <= 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Ingresa los kilos facturados (> 0) para ítems Por Kilo.",
        path: ["weightKg"],
      });
    }
  });

export const confirmInvoicePayloadSchema = z.object({
  supplierName: requiredSanitizedText(160, "El nombre del proveedor es obligatorio"),
  supplierRut: optionalChileanRutSchema,
  folioNumber: optionalSanitizedText(60),
  invoiceDate: optionalSanitizedText(30),
  items: z
    .array(
      z.discriminatedUnion("mode", [
        confirmInvoiceItemExistingSchema,
        confirmInvoiceItemNewSchema,
      ])
    )
    .min(1, "Debes incluir al menos 1 producto para ingresar al inventario"),
});

export type ConfirmInvoicePayload = z.infer<typeof confirmInvoicePayloadSchema>;

export const importCatalogProductRowSchema = z.object({
  action: z.enum(["create_new", "update_existing"]).default("create_new"),
  matchedProductId: z.number().int().positive().nullable().optional(),
  barcode: optionalBarcodeSchema,
  name: requiredSanitizedText(160, "El nombre del producto es obligatorio"),
  department: optionalDepartmentSchema,
  familyGroup: optionalFamilyGroupSchema,
  costNet: z.number().int().min(0),
  salePriceGross: z.number().int().min(1, "El precio de venta debe ser mayor o igual a $1 CLP"),
  stock: z.number().int().min(0),
  minStock: z.number().int().min(0).default(5),
  unlimitedStock: z.boolean().default(false),
  isBulk: z.boolean().default(false),
  ignorePriceAlert: z.boolean().default(false),
  pricingMode: pricingModeSchema.default("margin"),
  targetMarginPercent: z.number().int().min(0).max(500).default(30),
  metadata: lightweightMetadataSchema.optional(),
});

export const importCatalogProductsSchema = z.object({
  duplicatePolicy: z
    .enum(["skip", "update_info", "update_add_stock"])
    .default("update_add_stock"),
  rows: z
    .array(importCatalogProductRowSchema)
    .min(1, "Debes seleccionar al menos 1 producto para importar.")
    .max(5000, "Máximo 5.000 productos por importación."),
});

export type ImportCatalogProductsInput = z.infer<
  typeof importCatalogProductsSchema
>;

export const bulkRenameProductsSchema = z.object({
  updates: z
    .array(
      z.object({
        id: z.number().int().positive(),
        name: requiredSanitizedText(160, "El nombre no puede estar vacío"),
        familyGroup: z
          .string()
          .nullable()
          .optional()
          .transform((v) =>
            v === undefined ? undefined : sanitizeOptionalText(v, 120)
          ),
      })
    )
    .min(1, "Selecciona al menos 1 producto para renombrar.")
    .max(5000, "Máximo 5.000 productos por lote."),
});

export type BulkRenameProductsInput = z.infer<typeof bulkRenameProductsSchema>;

export const syncInventoryMutationSchema = z.discriminatedUnion("mutationType", [
  z.object({
    clientMutationId: z.string().uuid(),
    mutationType: z.literal("create_product"),
    clientProductId: z.string().uuid(),
    createdAt: z.string().datetime({ offset: true }),
    payload: createProductSchema,
  }),
  z.object({
    clientMutationId: z.string().uuid(),
    mutationType: z.literal("update_product"),
    productId: z.number().int().positive(),
    clientProductId: z.string().uuid().nullable().optional(),
    createdAt: z.string().datetime({ offset: true }),
    payload: z.object({
      barcode: optionalBarcodeSchema,
      name: requiredSanitizedText(160, "El nombre del producto es obligatorio"),
      department: optionalDepartmentSchema,
      familyGroup: optionalFamilyGroupSchema,
      costNet: z.number().int().min(0),
      salePriceGross: z.number().int().min(1, "El precio de venta debe ser mayor o igual a $1 CLP"),
      pricingMode: pricingModeSchema.default("margin"),
      targetMarginPercent: z.number().int().min(0).max(500).default(30),
      minStock: z.number().int().min(0),
      unlimitedStock: z.boolean().optional().default(false),
      isBulk: z.boolean().optional().default(false),
      isActive: z.boolean().optional(),
      metadata: lightweightMetadataSchema.optional(),
    }),
  }),
  z.object({
    clientMutationId: z.string().uuid(),
    mutationType: z.literal("stock_entry"),
    productId: z.number().int().positive(),
    clientProductId: z.string().uuid().nullable().optional(),
    createdAt: z.string().datetime({ offset: true }),
    payload: z.object({
      movementType: z.enum(["manual_entry", "adjustment"]),
      quantityDelta: z
        .number()
        .int("Cantidad debe ser un número entero")
        .refine((val) => val !== 0, "La variación de stock no puede ser 0"),
      unitCostNet: z.number().int().min(0).nullable().optional(),
      note: optionalSanitizedText(300),
    }),
  }),
]);

export type SyncInventoryMutationPayload = z.infer<
  typeof syncInventoryMutationSchema
>;

export const deleteProductsSchema = z.object({
  productIds: z
    .array(z.number().int().positive())
    .min(1, "Debes seleccionar al menos 1 producto para eliminar.")
    .max(5000, "Máximo 5.000 productos por operación."),
});

export type DeleteProductsInput = z.infer<typeof deleteProductsSchema>;

export const clearStoreInventorySchema = z.object({
  confirmationWord: z.literal("VACIAR", {
    message: "Debes escribir exactamente la palabra VACIAR para confirmar.",
  }),
});

export type ClearStoreInventoryInput = z.infer<
  typeof clearStoreInventorySchema
>;

export const bulkUpdateQuickPricesSchema = z.object({
  updates: z
    .array(
      z.object({
        id: z.number().int().positive(),
        salePriceGross: z
          .number()
          .int("El precio debe ser un entero CLP")
          .min(1, "Precio mínimo: $1"),
        isBulk: z.boolean().optional(),
      })
    )
    .min(1, "Modifica al menos 1 precio para guardar.")
    .max(5000, "Máximo 5.000 productos por actualización rápida."),
});

export type BulkUpdateQuickPricesInput = z.infer<
  typeof bulkUpdateQuickPricesSchema
>;

export const setFamilyPriceAlertIgnoredSchema = z.object({
  productIds: z
    .array(z.number().int().positive())
    .min(1, "Selecciona al menos 1 producto.")
    .max(5000, "Máximo 5.000 productos."),
  ignore: z.boolean().default(true),
});

export type SetFamilyPriceAlertIgnoredInput = z.infer<
  typeof setFamilyPriceAlertIgnoredSchema
>;

export const toggleProductBulkModeSchema = z.object({
  id: z.number().int().positive(),
  isBulk: z.boolean(),
});

export type ToggleProductBulkModeInput = z.infer<
  typeof toggleProductBulkModeSchema
>;

export const createCreditCustomerSchema = z.object({
  id: z.string().uuid().optional(),
  name: requiredSanitizedText(120, "El nombre del cliente es obligatorio"),
  phone: optionalSanitizedText(40),
  notes: optionalSanitizedText(260),
  creditLimit: z.number().int("Tope inválido").min(0).default(0),
  initialBalance: z.number().int("Deuda inicial inválida").min(0).default(0),
});

export type CreateCreditCustomerInput = z.infer<
  typeof createCreditCustomerSchema
>;

export const updateCreditCustomerSchema = z.object({
  id: z.string().uuid(),
  name: requiredSanitizedText(120, "El nombre del cliente es obligatorio"),
  phone: optionalSanitizedText(40),
  notes: optionalSanitizedText(260),
  creditLimit: z.number().int("Tope inválido").min(0).default(0),
  isActive: z.boolean().optional(),
});

export type UpdateCreditCustomerInput = z.infer<
  typeof updateCreditCustomerSchema
>;

export const registerCreditPaymentSchema = z.object({
  customerId: z.string().uuid(),
  amount: z.number().int("Monto inválido").positive("El abono debe ser mayor a $0"),
  paymentMethod: z.enum(["cash", "card"]),
  cardType: cardTypeSchema.nullable().optional().default(null),
  note: optionalSanitizedText(240),
});

export type RegisterCreditPaymentInput = z.infer<
  typeof registerCreditPaymentSchema
>;

export const importCreditCustomersSchema = z.object({
  rows: z
    .array(
      z.object({
        name: requiredSanitizedText(120, "Nombre del cliente obligatorio"),
        initialBalance: z.number().int().min(0),
        phone: optionalSanitizedText(40),
        notes: optionalSanitizedText(260),
        creditLimit: z.number().int().min(0).default(0),
      })
    )
    .min(1, "Ingresa al menos 1 cliente para importar.")
    .max(500, "Máximo 500 clientes por importación."),
});

export type ImportCreditCustomersInput = z.infer<
  typeof importCreditCustomersSchema
>;

export const syncCashMovementSchema = z.object({
  clientMovementId: z.string().uuid(),
  movementType: z.enum(["deposit_return", "cash_in", "cash_out"]),
  paymentMethod: z.literal("cash").default("cash"),
  description: requiredSanitizedText(160, "La descripción es obligatoria"),
  quantity: z
    .number()
    .int("La cantidad debe ser entera")
    .positive("La cantidad debe ser mayor a 0")
    .max(10000, "Cantidad fuera de rango"),
  amount: z
    .number()
    .int("El monto debe ser entero CLP")
    .positive("El monto a devolver debe ser mayor a $0 CLP")
    .max(10_000_000, "Monto fuera de rango"),
  occurredAt: z.string().datetime({ offset: true }),
});

export type SyncCashMovementInput = z.infer<typeof syncCashMovementSchema>;
