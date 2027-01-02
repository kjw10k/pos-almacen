import { z } from "zod";
import {
  DEFAULT_QUICK_COMMON_ITEMS,
  type QuickCommonItemPreset,
} from "@/lib/sale-item-types";

export const BUSINESS_TYPE_REGEX = /^[a-z0-9_-]{2,32}$/;

export type BusinessType = "almacen";
export type PosLayout = "scanner-list";

export const STORE_FEATURE_KEYS = [
  "fiados",
  "mercadoPagoPoint",
  "aiInvoiceScanner",
  "aiCatalogTools",
  "bulkWeight",
  "perishablesQuickList",
  "familyPriceAlerts",
  "analyticsAdvanced",
  "barcodeCamera",
  "commonProducts",
  "cashMovements",
] as const;

export type StoreFeatureKey = (typeof STORE_FEATURE_KEYS)[number];
export type StoreFeatureFlags = Record<StoreFeatureKey, boolean>;

export const STORE_FEATURE_META: Record<
  StoreFeatureKey,
  {
    label: string;
    description: string;
    category: "caja" | "inventario" | "gestion";
  }
> = {
  fiados: {
    label: "Cuaderno de Fiados",
    description:
      "Cuentas corrientes de clientes, abonos y medio de pago Fiado en Caja.",
    category: "gestion",
  },
  mercadoPagoPoint: {
    label: "Mercado Pago Point",
    description:
      "Cobro integrado con terminal Point Smart en modo PDV/Manual y boleta SII.",
    category: "caja",
  },
  aiInvoiceScanner: {
    label: "Facturas IA (Gemini + QR)",
    description:
      "Lectura OCR de facturas de proveedores con Gemini y carga móvil por QR.",
    category: "inventario",
  },
  aiCatalogTools: {
    label: "Herramientas IA de Catálogo",
    description:
      "Análisis y agrupación con IA al importar Excel/CSV y estandarización automática de nombres con IA.",
    category: "inventario",
  },
  bulkWeight: {
    label: "Venta a Granel (Por Kilo)",
    description:
      "Controles de pesaje por kilogramo o monto exacto en pesos en Caja e Inventario.",
    category: "caja",
  },
  perishablesQuickList: {
    label: "Planilla Rápida Perecibles",
    description:
      "Pestaña de edición rápida de precios diarios para perecibles y stock ilimitado.",
    category: "inventario",
  },
  familyPriceAlerts: {
    label: "Alertas de Precio por Familia",
    description:
      "Detector y nivelador en 1 clic de precios desfasados entre variantes de una familia.",
    category: "inventario",
  },
  analyticsAdvanced: {
    label: "Estadísticas y Márgenes",
    description:
      "Panel de ganancias, ventas por departamento, top productos y horarios peak.",
    category: "gestion",
  },
  barcodeCamera: {
    label: "Escáner por Cámara + Open Food Facts",
    description:
      "Lectura de códigos EAN con cámara trasera y sugerencia automática de nombres.",
    category: "caja",
  },
  commonProducts: {
    label: "Producto Común y Envases",
    description:
      "Cobro rápido de productos varios y envases retornables (con devolución de garantía) en Caja (F2).",
    category: "caja",
  },
  cashMovements: {
    label: "Entradas y Salidas de Efectivo",
    description:
      "Registro rápido en Caja (F3) de ingresos o egresos de efectivo con contexto (recargas, retiros, caja chica, pagos menores).",
    category: "caja",
  },
};

export const businessTypeSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    BUSINESS_TYPE_REGEX,
    "Tipo de rubro inválido (usa 2 a 32 caracteres: a-z, 0-9, _ o -)."
  );

const hexColorSchema = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, "Color hexadecimal inválido (ej. #10b981).");

export const featureOverridesInputSchema = z
  .object({
    fiados: z.boolean().optional(),
    mercadoPagoPoint: z.boolean().optional(),
    aiInvoiceScanner: z.boolean().optional(),
    aiCatalogTools: z.boolean().optional(),
    bulkWeight: z.boolean().optional(),
    perishablesQuickList: z.boolean().optional(),
    familyPriceAlerts: z.boolean().optional(),
    analyticsAdvanced: z.boolean().optional(),
    barcodeCamera: z.boolean().optional(),
    commonProducts: z.boolean().optional(),
    cashMovements: z.boolean().optional(),
  })
  .strict();

const featureOverridesParseSchema = z.object({
  fiados: z.boolean().optional(),
  mercadoPagoPoint: z.boolean().optional(),
  aiInvoiceScanner: z.boolean().optional(),
  aiCatalogTools: z.boolean().optional(),
  bulkWeight: z.boolean().optional(),
  perishablesQuickList: z.boolean().optional(),
  familyPriceAlerts: z.boolean().optional(),
  analyticsAdvanced: z.boolean().optional(),
  barcodeCamera: z.boolean().optional(),
  commonProducts: z.boolean().optional(),
  cashMovements: z.boolean().optional(),
});

export type StoreFeatureOverrides = z.infer<typeof featureOverridesInputSchema>;

export interface StoreLabels {
  storeSingular: string;
  storePlural: string;
  productSingular: string;
  productPlural: string;
  posTitle: string;
  inventoryTitle: string;
  salesTitle: string;
  creditTitle: string;
  analyticsTitle: string;
  settingsTitle: string;
  searchPlaceholder: string;
}

const shortLabelSchema = z.string().trim().min(1).max(60);

export const storeLabelsOverrideSchema = z.object({
  storeSingular: shortLabelSchema.optional(),
  storePlural: shortLabelSchema.optional(),
  productSingular: shortLabelSchema.optional(),
  productPlural: shortLabelSchema.optional(),
  posTitle: shortLabelSchema.optional(),
  inventoryTitle: shortLabelSchema.optional(),
  salesTitle: shortLabelSchema.optional(),
  creditTitle: shortLabelSchema.optional(),
  analyticsTitle: shortLabelSchema.optional(),
  settingsTitle: shortLabelSchema.optional(),
  searchPlaceholder: z.string().trim().min(1).max(120).optional(),
});

export const uiOverridesSchema = z.object({
  primaryColor: hexColorSchema.optional(),
  accentColor: hexColorSchema.optional(),
  labels: storeLabelsOverrideSchema.optional(),
});

export type StoreUiOverrides = z.infer<typeof uiOverridesSchema>;

export const quickCommonItemPresetSchema = z.object({
  id: z.string().trim().min(1).max(60),
  label: z.string().trim().min(1).max(60),
  description: z.string().trim().min(1).max(120),
  itemType: z.enum(["AD_HOC", "DEPOSIT"]),
  fixedPriceGross: z.number().int().min(1).max(10_000_000).nullable(),
});

/**
 * Parámetros modulares por tienda.
 * REGLA DE NO DUPLICIDAD: `stores.monthly_invoice_limit` es la única fuente de verdad
 * para el límite mensual de escaneos IA; jamás duplicar `monthlyInvoiceLimit` aquí.
 */
export const moduleConfigsSchema = z.object({
  defaultTargetMarginPercent: z.number().int().min(0).max(500).optional(),
  quickRestockPresets: z
    .array(z.number().int().min(1).max(1000))
    .min(1)
    .max(6)
    .optional(),
  bulkAmountPresets: z
    .array(z.number().int().min(100).max(500000))
    .min(1)
    .max(6)
    .optional(),
  quickCommonItems: z.array(quickCommonItemPresetSchema).max(16).optional(),
});

export type StoreModuleConfigs = z.infer<typeof moduleConfigsSchema>;

export interface ResolvedModuleConfigs {
  defaultTargetMarginPercent: number;
  quickRestockPresets: number[];
  bulkAmountPresets: number[];
  quickCommonItems: QuickCommonItemPreset[];
}

export interface StoreTheme {
  primaryColor: string;
  primaryFg: "#ffffff" | "#0f172a";
  accentColor: string;
  accentFg: "#ffffff" | "#0f172a";
}

function containsEmbeddedDataUri(value: unknown, depth = 0): boolean {
  if (depth > 8) return true;
  if (typeof value === "string") {
    return /^\s*data:/i.test(value);
  }
  if (Array.isArray(value)) {
    return value.some((entry) => containsEmbeddedDataUri(entry, depth + 1));
  }
  if (typeof value === "object" && value !== null) {
    return Object.values(value).some((entry) =>
      containsEmbeddedDataUri(entry, depth + 1)
    );
  }
  return false;
}

const MAX_METADATA_BYTES = 4096;

/**
 * Validador compartido para columnas `products.metadata` y `sales.metadata`:
 * objeto JSON plano liviano (< 4 KB), prohibiendo binarios o data-URIs Base64 incrustados.
 */
export const lightweightMetadataSchema = z
  .record(z.string(), z.unknown())
  .superRefine((val, ctx) => {
    if (containsEmbeddedDataUri(val)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "metadata no puede contener cadenas Base64 ni data URIs incrustados.",
      });
      return;
    }
    try {
      const serialized = JSON.stringify(val);
      if (serialized.length > MAX_METADATA_BYTES) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `metadata excede el tamaño máximo permitido (${MAX_METADATA_BYTES} bytes).`,
        });
      }
    } catch {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "metadata debe ser un objeto JSON serializable.",
      });
    }
  });

export interface VerticalPreset {
  id: BusinessType;
  label: string;
  description: string;
  posLayout: PosLayout;
  defaultFeatures: StoreFeatureFlags;
  defaultModuleConfigs: ResolvedModuleConfigs;
  labels: StoreLabels;
  defaultDepartments: readonly string[];
  defaultTheme: {
    primaryColor: string;
    accentColor: string;
  };
  productMetadataSchema: typeof lightweightMetadataSchema;
  saleMetadataSchema: typeof lightweightMetadataSchema;
}

export const VERTICAL_PRESETS: Record<BusinessType, VerticalPreset> = {
  almacen: {
    id: "almacen",
    label: "Almacén / Minimarket",
    description:
      "Flujo ultrarrápido con lector láser USB, pesaje a granel, perecibles, fiados y facturas IA.",
    posLayout: "scanner-list",
    defaultFeatures: {
      fiados: true,
      mercadoPagoPoint: true,
      aiInvoiceScanner: true,
      aiCatalogTools: true,
      bulkWeight: true,
      perishablesQuickList: true,
      familyPriceAlerts: true,
      analyticsAdvanced: true,
      barcodeCamera: true,
      commonProducts: true,
      cashMovements: true,
    },
    defaultModuleConfigs: {
      defaultTargetMarginPercent: 30,
      quickRestockPresets: [6, 12, 24],
      bulkAmountPresets: [500, 1000, 2000, 3000],
      quickCommonItems: [...DEFAULT_QUICK_COMMON_ITEMS],
    },
    labels: {
      storeSingular: "Almacén",
      storePlural: "Almacenes",
      productSingular: "Producto",
      productPlural: "Productos",
      posTitle: "Caja",
      inventoryTitle: "Inventario",
      salesTitle: "Ventas",
      creditTitle: "Fiados",
      analyticsTitle: "Estadísticas",
      settingsTitle: "Configuración",
      searchPlaceholder: "Escanea un producto o escribe su nombre…",
    },
    defaultDepartments: [
      "Abarrotes",
      "Bebidas",
      "Lácteos",
      "Panadería",
      "Frutas y Verduras",
      "Fiambres y Quesos",
      "Helados",
      "Snacks y Confites",
      "Aseo y Limpieza",
      "Huevos",
    ],
    defaultTheme: {
      primaryColor: "#10b981",
      accentColor: "#2563eb",
    },
    productMetadataSchema: lightweightMetadataSchema,
    saleMetadataSchema: lightweightMetadataSchema,
  },
};

export function isKnownBusinessType(value: string): value is BusinessType {
  return Object.prototype.hasOwnProperty.call(VERTICAL_PRESETS, value);
}

export function getVerticalPresetList(): VerticalPreset[] {
  return Object.values(VERTICAL_PRESETS);
}

export function normalizeThemeHex(
  input: string | null | undefined,
  fallback = "#10b981"
): string {
  if (!input) return fallback;
  const trimmed = input.trim();
  return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed.toLowerCase() : fallback;
}

/**
 * Cálculo de contraste accesible YIQ (isomórfico servidor + navegador).
 */
export function resolveYiqForeground(hex: string): "#ffffff" | "#0f172a" {
  const clean = normalizeThemeHex(hex).slice(1);
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  const yiq = (r * 299 + g * 587 + b * 114) / 1000;
  return yiq >= 150 ? "#0f172a" : "#ffffff";
}

export interface ResolvableStoreInput {
  businessType?: string | null;
  primaryColor?: string | null;
  featureOverrides?: unknown;
  uiOverrides?: unknown;
  moduleConfigs?: unknown;
}

export interface ResolvedStoreConfig {
  businessType: string;
  presetId: BusinessType;
  presetLabel: string;
  posLayout: PosLayout;
  features: StoreFeatureFlags;
  moduleConfigs: ResolvedModuleConfigs;
  labels: StoreLabels;
  defaultDepartments: string[];
  theme: StoreTheme;
}

/**
 * Función pura determinista que fusiona `VERTICAL_PRESETS[businessType]` con los
 * overrides persistidos en `stores`, cayendo de forma segura a `almacen` ante
 * identificadores desconocidos o JSON parcialmente inválido.
 */
export function resolveStoreConfig(
  store: ResolvableStoreInput | null | undefined
): ResolvedStoreConfig {
  const rawType = store?.businessType?.trim().toLowerCase() || "almacen";
  let preset: VerticalPreset;
  if (isKnownBusinessType(rawType)) {
    preset = VERTICAL_PRESETS[rawType];
  } else {
    console.warn(
      `[verticals] business_type "${rawType}" no está registrado en este bundle; usando fallback seguro "almacen".`
    );
    preset = VERTICAL_PRESETS.almacen;
  }

  const parsedFeatures = featureOverridesParseSchema.safeParse(
    store?.featureOverrides ?? {}
  );
  const featureOverrides = parsedFeatures.success ? parsedFeatures.data : {};

  const features: StoreFeatureFlags = {
    ...preset.defaultFeatures,
    ...(featureOverrides.fiados !== undefined
      ? { fiados: featureOverrides.fiados }
      : {}),
    ...(featureOverrides.mercadoPagoPoint !== undefined
      ? { mercadoPagoPoint: featureOverrides.mercadoPagoPoint }
      : {}),
    ...(featureOverrides.aiInvoiceScanner !== undefined
      ? { aiInvoiceScanner: featureOverrides.aiInvoiceScanner }
      : {}),
    ...(featureOverrides.aiCatalogTools !== undefined
      ? { aiCatalogTools: featureOverrides.aiCatalogTools }
      : {}),
    ...(featureOverrides.bulkWeight !== undefined
      ? { bulkWeight: featureOverrides.bulkWeight }
      : {}),
    ...(featureOverrides.perishablesQuickList !== undefined
      ? { perishablesQuickList: featureOverrides.perishablesQuickList }
      : {}),
    ...(featureOverrides.familyPriceAlerts !== undefined
      ? { familyPriceAlerts: featureOverrides.familyPriceAlerts }
      : {}),
    ...(featureOverrides.analyticsAdvanced !== undefined
      ? { analyticsAdvanced: featureOverrides.analyticsAdvanced }
      : {}),
    ...(featureOverrides.barcodeCamera !== undefined
      ? { barcodeCamera: featureOverrides.barcodeCamera }
      : {}),
    ...(featureOverrides.commonProducts !== undefined
      ? { commonProducts: featureOverrides.commonProducts }
      : {}),
    ...(featureOverrides.cashMovements !== undefined
      ? { cashMovements: featureOverrides.cashMovements }
      : {}),
  };

  const parsedModuleConfigs = moduleConfigsSchema.safeParse(
    store?.moduleConfigs ?? {}
  );
  const rawModCfg = parsedModuleConfigs.success ? parsedModuleConfigs.data : {};
  const moduleConfigs: ResolvedModuleConfigs = {
    defaultTargetMarginPercent:
      rawModCfg.defaultTargetMarginPercent ??
      preset.defaultModuleConfigs.defaultTargetMarginPercent,
    quickRestockPresets:
      rawModCfg.quickRestockPresets ??
      preset.defaultModuleConfigs.quickRestockPresets,
    bulkAmountPresets:
      rawModCfg.bulkAmountPresets ??
      preset.defaultModuleConfigs.bulkAmountPresets,
    quickCommonItems:
      rawModCfg.quickCommonItems ?? [
        ...preset.defaultModuleConfigs.quickCommonItems,
      ],
  };

  const parsedUi = uiOverridesSchema.safeParse(store?.uiOverrides ?? {});
  const uiOverrides = parsedUi.success ? parsedUi.data : {};

  const labels: StoreLabels = {
    ...preset.labels,
    ...(uiOverrides.labels ?? {}),
  };

  const primaryColor = normalizeThemeHex(
    uiOverrides.primaryColor ?? store?.primaryColor,
    preset.defaultTheme.primaryColor
  );
  const accentColor = normalizeThemeHex(
    uiOverrides.accentColor,
    preset.defaultTheme.accentColor
  );

  return {
    businessType: rawType,
    presetId: preset.id,
    presetLabel: preset.label,
    posLayout: preset.posLayout,
    features,
    moduleConfigs,
    labels,
    defaultDepartments: [...preset.defaultDepartments],
    theme: {
      primaryColor,
      primaryFg: resolveYiqForeground(primaryColor),
      accentColor,
      accentFg: resolveYiqForeground(accentColor),
    },
  };
}
