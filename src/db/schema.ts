import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

// 1. Tiendas / Almacenes (SaaS Multi-Tenant)
export const stores = pgTable(
  "stores",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    name: text("name").notNull(),
    accessCodeHash: text("access_code_hash").notNull(),
    accessCodeHint: text("access_code_hint").notNull(),
    rut: text("rut"),
    address: text("address"),
    logoUrl: text("logo_url"),
    primaryColor: text("primary_color").notNull().default("#10b981"),
    ticketFooter: text("ticket_footer"),
    ticketWidthMm: smallint("ticket_width_mm").notNull().default(80),
    taxRate: smallint("tax_rate").notNull().default(19),
    monthlyInvoiceLimit: integer("monthly_invoice_limit").notNull().default(200),
    mpAccessToken: text("mp_access_token"),
    mpTerminalId: text("mp_terminal_id"),
    mpOperatingMode: text("mp_operating_mode"),
    businessType: text("business_type").notNull().default("almacen"),
    featureOverrides: jsonb("feature_overrides")
      .$type<Record<string, boolean>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    uiOverrides: jsonb("ui_overrides")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    moduleConfigs: jsonb("module_configs")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("idx_stores_access_code_hint").on(table.accessCodeHint),
    check("chk_stores_name_not_empty", sql`length(trim(${table.name})) > 0`),
    check(
      "chk_stores_access_code_hash_not_empty",
      sql`length(trim(${table.accessCodeHash})) > 0`
    ),
    check(
      "chk_stores_access_code_hint_not_empty",
      sql`length(trim(${table.accessCodeHint})) > 0`
    ),
    check(
      "chk_stores_tax_rate_range",
      sql`${table.taxRate} >= 0 AND ${table.taxRate} <= 100`
    ),
    check(
      "chk_stores_ticket_width",
      sql`${table.ticketWidthMm} IN (58, 80)`
    ),
    check(
      "chk_stores_monthly_invoice_limit_non_neg",
      sql`${table.monthlyInvoiceLimit} >= 0`
    ),
    check(
      "chk_stores_mp_operating_mode",
      sql`${table.mpOperatingMode} IS NULL OR ${table.mpOperatingMode} IN ('PDV', 'STANDALONE')`
    ),
    check(
      "chk_stores_business_type",
      sql`${table.businessType} ~ '^[a-z0-9_-]{2,32}$'`
    ),
  ]
);

// 2. Productos e Inventario Actual
export const products = pgTable(
  "products",
  {
    id: bigint("id", { mode: "number" })
      .generatedAlwaysAsIdentity()
      .primaryKey(),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "restrict" }),
    barcode: text("barcode"),
    name: text("name").notNull(),
    department: text("department"),
    familyGroup: text("family_group"),
    costNet: integer("cost_net").notNull().default(0),
    salePriceGross: integer("sale_price_gross").notNull(),
    pricingMode: text("pricing_mode").notNull().default("margin"),
    targetMarginPercent: smallint("target_margin_percent")
      .notNull()
      .default(30),
    stock: integer("stock").notNull().default(0),
    minStock: integer("min_stock").notNull().default(0),
    unlimitedStock: boolean("unlimited_stock").notNull().default(false),
    isBulk: boolean("is_bulk").notNull().default(false),
    ignorePriceAlert: boolean("ignore_price_alert").notNull().default(false),
    metadata: jsonb("metadata")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("uq_products_store_barcode").on(table.storeId, table.barcode),
    index("idx_products_store_active").on(table.storeId, table.isActive),
    index("idx_products_store_updated_at").on(table.storeId, table.updatedAt),
    index("idx_products_store_family").on(table.storeId, table.familyGroup),
    index("idx_products_store_department").on(table.storeId, table.department),
    check(
      "chk_products_barcode_valid",
      sql`${table.barcode} IS NULL OR length(trim(${table.barcode})) > 0`
    ),
    check("chk_products_name_not_empty", sql`length(trim(${table.name})) > 0`),
    check("chk_products_cost_net_non_negative", sql`${table.costNet} >= 0`),
    check(
      "chk_products_sale_price_non_negative",
      sql`${table.salePriceGross} >= 0`
    ),
    check(
      "chk_products_pricing_mode",
      sql`${table.pricingMode} IN ('margin', 'fixed_suggested')`
    ),
    check(
      "chk_products_target_margin_range",
      sql`${table.targetMarginPercent} >= 0 AND ${table.targetMarginPercent} <= 500`
    ),
    check("chk_products_stock_non_negative", sql`${table.stock} >= 0`),
    check("chk_products_min_stock_non_negative", sql`${table.minStock} >= 0`),
  ]
);

// 3. Cabecera de Ventas (Tickets de Caja — Online y Sincronizados desde Offline)
export const sales = pgTable(
  "sales",
  {
    id: bigint("id", { mode: "number" })
      .generatedAlwaysAsIdentity()
      .primaryKey(),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "restrict" }),
    clientSaleId: uuid("client_sale_id").notNull(),
    netAmount: integer("net_amount").notNull(),
    taxAmount: integer("tax_amount").notNull(),
    totalAmount: integer("total_amount").notNull(),
    taxRate: smallint("tax_rate").notNull().default(19),
    paymentMethod: text("payment_method").notNull(),
    cardType: text("card_type"),
    cashAmount: integer("cash_amount").notNull().default(0),
    cardAmount: integer("card_amount").notNull().default(0),
    creditAmount: integer("credit_amount").notNull().default(0),
    creditCustomerId: uuid("credit_customer_id").references(
      () => creditCustomers.id,
      { onDelete: "set null" }
    ),
    cashReceived: integer("cash_received"),
    changeGiven: integer("change_given"),
    metadata: jsonb("metadata")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    status: text("status").notNull().default("completed"),
    soldAt: timestamp("sold_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    syncedAt: timestamp("synced_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("uq_sales_store_client_sale_id").on(
      table.storeId,
      table.clientSaleId
    ),
    index("idx_sales_store_sold_at").on(table.storeId, table.soldAt),
    check("chk_sales_net_non_negative", sql`${table.netAmount} >= 0`),
    check("chk_sales_tax_non_negative", sql`${table.taxAmount} >= 0`),
    check("chk_sales_total_non_negative", sql`${table.totalAmount} >= 0`),
    check(
      "chk_sales_payment_method",
      sql`${table.paymentMethod} IN ('cash', 'card', 'mixed', 'credit')`
    ),
    check(
      "chk_sales_card_type",
      sql`${table.cardType} IS NULL OR ${table.cardType} IN ('debit', 'credit')`
    ),
    check(
      "chk_sales_amounts_balance",
      sql`${table.cashAmount} >= 0 AND ${table.cardAmount} >= 0 AND ${table.creditAmount} >= 0 AND ${table.cashAmount} + ${table.cardAmount} + ${table.creditAmount} = ${table.totalAmount}`
    ),
    check(
      "chk_sales_status",
      sql`${table.status} IN ('completed', 'voided')`
    ),
    check(
      "chk_sales_tax_balance",
      sql`${table.netAmount} + ${table.taxAmount} = ${table.totalAmount}`
    ),
    check(
      "chk_sales_cash_change",
      sql`(${table.paymentMethod} <> 'cash') OR (${table.cashReceived} IS NOT NULL AND ${table.cashReceived} >= ${table.totalAmount} AND ${table.changeGiven} = ${table.cashReceived} - ${table.totalAmount})`
    ),
  ]
);

// 4. Detalle de Ventas (con snapshot histórico de precios y costos)
export const saleItems = pgTable(
  "sale_items",
  {
    id: bigint("id", { mode: "number" })
      .generatedAlwaysAsIdentity()
      .primaryKey(),
    saleId: bigint("sale_id", { mode: "number" })
      .notNull()
      .references(() => sales.id, { onDelete: "cascade" }),
    productId: bigint("product_id", { mode: "number" }).references(
      () => products.id,
      { onDelete: "restrict" }
    ),
    itemType: text("item_type").notNull().default("CATALOG"),
    productNameSnapshot: text("product_name_snapshot").notNull(),
    barcodeSnapshot: text("barcode_snapshot"),
    departmentSnapshot: text("department_snapshot"),
    unitCostNetSnapshot: integer("unit_cost_net_snapshot"),
    commissionAmount: integer("commission_amount"),
    unitPriceGross: integer("unit_price_gross").notNull(),
    quantity: numeric("quantity", { precision: 10, scale: 3 }).notNull(),
    lineTotalGross: integer("line_total_gross").notNull(),
  },
  (table) => [
    index("idx_sale_items_sale_id").on(table.saleId),
    index("idx_sale_items_product_id").on(table.productId),
    index("idx_sale_items_item_type").on(table.itemType),
    check(
      "chk_sale_items_item_type",
      sql`${table.itemType} IN ('CATALOG', 'AD_HOC', 'DEPOSIT', 'SERVICE')`
    ),
    check(
      "chk_sale_items_cost_non_negative",
      sql`${table.unitCostNetSnapshot} IS NULL OR ${table.unitCostNetSnapshot} >= 0`
    ),
    check(
      "chk_sale_items_commission_non_negative",
      sql`${table.commissionAmount} IS NULL OR ${table.commissionAmount} >= 0`
    ),
    check(
      "chk_sale_items_price_non_negative",
      sql`${table.unitPriceGross} >= 0`
    ),
    check("chk_sale_items_quantity_positive", sql`${table.quantity} > 0`),
    check(
      "chk_sale_items_line_total_positive",
      sql`${table.lineTotalGross} > 0`
    ),
  ]
);

// 5. Kardex / Movimientos de Stock (Auditoría inmutable y base para Facturas IA Fase 2)
export const stockMovements = pgTable(
  "stock_movements",
  {
    id: bigint("id", { mode: "number" })
      .generatedAlwaysAsIdentity()
      .primaryKey(),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "restrict" }),
    productId: bigint("product_id", { mode: "number" })
      .notNull()
      .references(() => products.id, { onDelete: "restrict" }),
    movementType: text("movement_type").notNull(),
    quantityDelta: integer("quantity_delta").notNull(),
    stockAfter: integer("stock_after").notNull(),
    unitCostNet: integer("unit_cost_net"),
    referenceType: text("reference_type"),
    referenceId: bigint("reference_id", { mode: "number" }),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("idx_stock_movements_product_created").on(
      table.productId,
      table.createdAt
    ),
    index("idx_stock_movements_store_created").on(
      table.storeId,
      table.createdAt
    ),
    check(
      "chk_stock_movements_type",
      sql`${table.movementType} IN ('initial', 'sale', 'manual_entry', 'adjustment', 'invoice_entry', 'void_reversal')`
    ),
    check(
      "chk_stock_movements_delta_nonzero",
      sql`${table.quantityDelta} <> 0`
    ),
    check(
      "chk_stock_movements_stock_after_non_negative",
      sql`${table.stockAfter} >= 0`
    ),
    check(
      "chk_stock_movements_cost_non_negative",
      sql`${table.unitCostNet} IS NULL OR ${table.unitCostNet} >= 0`
    ),
  ]
);

// 6. Facturas de Proveedores (Ingesta IA Fase 2 — Revisión Humana Obligatoria)
export const supplierInvoices = pgTable(
  "supplier_invoices",
  {
    id: bigint("id", { mode: "number" })
      .generatedAlwaysAsIdentity()
      .primaryKey(),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "restrict" }),
    supplierName: text("supplier_name").notNull(),
    supplierRut: text("supplier_rut"),
    folioNumber: text("folio_number"),
    invoiceDate: text("invoice_date"),
    netTotal: integer("net_total").notNull().default(0),
    taxTotal: integer("tax_total").notNull().default(0),
    grossTotal: integer("gross_total").notNull().default(0),
    status: text("status").notNull().default("confirmed"),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("idx_supplier_invoices_store_created").on(
      table.storeId,
      table.createdAt
    ),
    check(
      "chk_supplier_invoices_name_not_empty",
      sql`length(trim(${table.supplierName})) > 0`
    ),
    check(
      "chk_supplier_invoices_status",
      sql`${table.status} IN ('draft', 'confirmed')`
    ),
    check("chk_supplier_invoices_net_non_negative", sql`${table.netTotal} >= 0`),
    check("chk_supplier_invoices_tax_non_negative", sql`${table.taxTotal} >= 0`),
    check(
      "chk_supplier_invoices_gross_non_negative",
      sql`${table.grossTotal} >= 0`
    ),
  ]
);

// 7. Detalle de Facturas de Proveedores confirmadas
export const supplierInvoiceItems = pgTable(
  "supplier_invoice_items",
  {
    id: bigint("id", { mode: "number" })
      .generatedAlwaysAsIdentity()
      .primaryKey(),
    invoiceId: bigint("invoice_id", { mode: "number" })
      .notNull()
      .references(() => supplierInvoices.id, { onDelete: "cascade" }),
    productId: bigint("product_id", { mode: "number" })
      .notNull()
      .references(() => products.id, { onDelete: "restrict" }),
    rawCode: text("raw_code"),
    rawDescription: text("raw_description").notNull(),
    quantity: integer("quantity").notNull(),
    unitCostNet: integer("unit_cost_net").notNull(),
    discountNet: integer("discount_net").notNull().default(0),
    lineTotalNet: integer("line_total_net").notNull(),
  },
  (table) => [
    index("idx_supplier_invoice_items_invoice_id").on(table.invoiceId),
    index("idx_supplier_invoice_items_product_id").on(table.productId),
    check("chk_supplier_invoice_items_qty_pos", sql`${table.quantity} > 0`),
    check(
      "chk_supplier_invoice_items_cost_non_neg",
      sql`${table.unitCostNet} >= 0`
    ),
    check(
      "chk_supplier_invoice_items_discount_non_neg",
      sql`${table.discountNet} >= 0`
    ),
    check(
      "chk_supplier_invoice_items_total_non_neg",
      sql`${table.lineTotalNet} >= 0`
    ),
  ]
);

// 8. Sesiones temporales QR para subir foto de factura desde el celular al PC
export const invoiceUploadSessions = pgTable(
  "invoice_upload_sessions",
  {
    token: uuid("token").defaultRandom().primaryKey(),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "restrict" }),
    status: text("status").notNull().default("waiting"),
    fileName: text("file_name"),
    mimeType: text("mime_type"),
    fileBase64: text("file_base64"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("idx_invoice_upload_sessions_store_created").on(
      table.storeId,
      table.createdAt
    ),
    index("idx_invoice_upload_sessions_expires_at").on(table.expiresAt),
    check(
      "chk_invoice_upload_sessions_status",
      sql`${table.status} IN ('waiting', 'uploaded', 'consumed', 'expired')`
    ),
  ]
);

// 9. Memoria de Proveedores (Aprendizaje automático SKU/descripción -> producto del catálogo)
export const supplierProductAliases = pgTable(
  "supplier_product_aliases",
  {
    id: bigint("id", { mode: "number" })
      .generatedAlwaysAsIdentity()
      .primaryKey(),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "restrict" }),
    supplierRut: text("supplier_rut"),
    supplierSku: text("supplier_sku"),
    supplierDescription: text("supplier_description").notNull(),
    productId: bigint("product_id", { mode: "number" })
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    unitsPerPack: integer("units_per_pack").notNull().default(1),
    unpackToUnits: boolean("unpack_to_units").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("idx_supplier_aliases_store_rut_sku").on(
      table.storeId,
      table.supplierRut,
      table.supplierSku
    ),
    index("idx_supplier_aliases_store_product").on(
      table.storeId,
      table.productId
    ),
    check(
      "chk_supplier_aliases_desc_not_empty",
      sql`length(trim(${table.supplierDescription})) > 0`
    ),
    check(
      "chk_supplier_aliases_units_per_pack_pos",
      sql`${table.unitsPerPack} >= 1`
    ),
  ]
);

// 10. Registro de Idempotencia para Mutaciones Offline de Inventario (inventoryOutbox -> Neon)
export const inventorySyncMutations = pgTable(
  "inventory_sync_mutations",
  {
    id: bigint("id", { mode: "number" })
      .generatedAlwaysAsIdentity()
      .primaryKey(),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "restrict" }),
    clientMutationId: uuid("client_mutation_id").notNull(),
    clientProductId: uuid("client_product_id"),
    mutationType: text("mutation_type").notNull(),
    productId: bigint("product_id", { mode: "number" })
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    syncedAt: timestamp("synced_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("uq_inventory_sync_store_mutation_id").on(
      table.storeId,
      table.clientMutationId
    ),
    index("idx_inventory_sync_store_client_product").on(
      table.storeId,
      table.clientProductId
    ),
    check(
      "chk_inventory_sync_mutation_type",
      sql`${table.mutationType} IN ('create_product', 'update_product', 'stock_entry')`
    ),
  ]
);

// 11. Control distribuido Anti-Fuerza Bruta para Login de Tiendas y Panel Maestro
export const authRateLimits = pgTable("auth_rate_limits", {
  scopeKey: text("scope_key").primaryKey(),
  failedCount: integer("failed_count").notNull().default(0),
  windowStartedAt: timestamp("window_started_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// 12. Registro de consumo mensual de escaneos de Facturas con IA (cuota por tienda)
export const invoiceAiScans = pgTable(
  "invoice_ai_scans",
  {
    id: bigint("id", { mode: "number" })
      .generatedAlwaysAsIdentity()
      .primaryKey(),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("idx_invoice_ai_scans_store_created").on(
      table.storeId,
      table.createdAt
    ),
  ]
);

// 13. Clientes del Cuaderno Digital de Fiados
export const creditCustomers = pgTable(
  "credit_customers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    phone: text("phone"),
    notes: text("notes"),
    creditLimit: integer("credit_limit").notNull().default(0),
    currentBalance: integer("current_balance").notNull().default(0),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("idx_credit_customers_store_active").on(
      table.storeId,
      table.isActive
    ),
    index("idx_credit_customers_store_updated").on(
      table.storeId,
      table.updatedAt
    ),
    check(
      "chk_credit_customers_name_not_empty",
      sql`length(trim(${table.name})) > 0`
    ),
    check("chk_credit_customers_limit_non_neg", sql`${table.creditLimit} >= 0`),
    check(
      "chk_credit_customers_balance_non_neg",
      sql`${table.currentBalance} >= 0`
    ),
  ]
);

// 14. Movimientos de Fiados (cargos por compras / deuda inicial y abonos / pagos)
export const creditTransactions = pgTable(
  "credit_transactions",
  {
    id: bigint("id", { mode: "number" })
      .generatedAlwaysAsIdentity()
      .primaryKey(),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "restrict" }),
    customerId: uuid("customer_id")
      .notNull()
      .references(() => creditCustomers.id, { onDelete: "restrict" }),
    type: text("type").notNull(),
    amount: integer("amount").notNull(),
    paymentMethod: text("payment_method"),
    cardType: text("card_type"),
    saleId: bigint("sale_id", { mode: "number" }).references(() => sales.id, {
      onDelete: "set null",
    }),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("idx_credit_tx_store_customer_created").on(
      table.storeId,
      table.customerId,
      table.createdAt
    ),
    index("idx_credit_tx_store_created").on(table.storeId, table.createdAt),
    check(
      "chk_credit_tx_type",
      sql`${table.type} IN ('charge', 'payment')`
    ),
    check("chk_credit_tx_amount_pos", sql`${table.amount} > 0`),
    check(
      "chk_credit_tx_payment_method",
      sql`${table.paymentMethod} IS NULL OR ${table.paymentMethod} IN ('cash', 'card')`
    ),
    check(
      "chk_credit_tx_card_type",
      sql`${table.cardType} IS NULL OR ${table.cardType} IN ('debit', 'credit')`
    ),
  ]
);

// 14. Movimientos de Egreso de Caja (Devoluciones de garantías / envases retornables, independientes de sales)
export const cashMovements = pgTable(
  "cash_movements",
  {
    id: bigint("id", { mode: "number" })
      .generatedAlwaysAsIdentity()
      .primaryKey(),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "restrict" }),
    clientMovementId: uuid("client_movement_id").notNull(),
    movementType: text("movement_type").notNull(),
    paymentMethod: text("payment_method").notNull().default("cash"),
    description: text("description").notNull(),
    quantity: integer("quantity").notNull().default(1),
    amount: integer("amount").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("uq_cash_movements_store_client_id").on(
      table.storeId,
      table.clientMovementId
    ),
    index("idx_cash_movements_store_occurred_at").on(
      table.storeId,
      table.occurredAt
    ),
    check(
      "chk_cash_movements_type",
      sql`${table.movementType} IN ('deposit_return')`
    ),
    check(
      "chk_cash_movements_payment_method",
      sql`${table.paymentMethod} IN ('cash')`
    ),
    check("chk_cash_movements_quantity_positive", sql`${table.quantity} > 0`),
    check("chk_cash_movements_amount_positive", sql`${table.amount} > 0`),
  ]
);

export type StoreRow = typeof stores.$inferSelect;
export type ProductRow = typeof products.$inferSelect;
export type SaleRow = typeof sales.$inferSelect;
export type SaleItemRow = typeof saleItems.$inferSelect;
export type StockMovementRow = typeof stockMovements.$inferSelect;
export type SupplierInvoiceRow = typeof supplierInvoices.$inferSelect;
export type SupplierInvoiceItemRow = typeof supplierInvoiceItems.$inferSelect;
export type InvoiceUploadSessionRow = typeof invoiceUploadSessions.$inferSelect;
export type SupplierProductAliasRow = typeof supplierProductAliases.$inferSelect;
export type InventorySyncMutationRow =
  typeof inventorySyncMutations.$inferSelect;
export type AuthRateLimitRow = typeof authRateLimits.$inferSelect;
export type InvoiceAiScanRow = typeof invoiceAiScans.$inferSelect;
export type CreditCustomerRow = typeof creditCustomers.$inferSelect;
export type CreditTransactionRow = typeof creditTransactions.$inferSelect;
export type CashMovementRow = typeof cashMovements.$inferSelect;
