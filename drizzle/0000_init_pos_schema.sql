CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
CREATE TABLE "products" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "products_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"store_id" uuid NOT NULL,
	"barcode" text,
	"name" text NOT NULL,
	"cost_net" integer DEFAULT 0 NOT NULL,
	"sale_price_gross" integer NOT NULL,
	"stock" integer DEFAULT 0 NOT NULL,
	"min_stock" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_products_store_barcode" UNIQUE("store_id","barcode"),
	CONSTRAINT "chk_products_barcode_valid" CHECK ("products"."barcode" IS NULL OR length(trim("products"."barcode")) > 0),
	CONSTRAINT "chk_products_name_not_empty" CHECK (length(trim("products"."name")) > 0),
	CONSTRAINT "chk_products_cost_net_non_negative" CHECK ("products"."cost_net" >= 0),
	CONSTRAINT "chk_products_sale_price_non_negative" CHECK ("products"."sale_price_gross" >= 0),
	CONSTRAINT "chk_products_stock_non_negative" CHECK ("products"."stock" >= 0),
	CONSTRAINT "chk_products_min_stock_non_negative" CHECK ("products"."min_stock" >= 0)
);
--> statement-breakpoint
CREATE TABLE "sale_items" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sale_items_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"sale_id" bigint NOT NULL,
	"product_id" bigint NOT NULL,
	"product_name_snapshot" text NOT NULL,
	"barcode_snapshot" text,
	"unit_cost_net_snapshot" integer NOT NULL,
	"unit_price_gross" integer NOT NULL,
	"quantity" integer NOT NULL,
	"line_total_gross" integer NOT NULL,
	CONSTRAINT "chk_sale_items_cost_non_negative" CHECK ("sale_items"."unit_cost_net_snapshot" >= 0),
	CONSTRAINT "chk_sale_items_price_non_negative" CHECK ("sale_items"."unit_price_gross" >= 0),
	CONSTRAINT "chk_sale_items_quantity_positive" CHECK ("sale_items"."quantity" > 0),
	CONSTRAINT "chk_sale_items_line_total" CHECK ("sale_items"."line_total_gross" = "sale_items"."unit_price_gross" * "sale_items"."quantity")
);
--> statement-breakpoint
CREATE TABLE "sales" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sales_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"store_id" uuid NOT NULL,
	"client_sale_id" uuid NOT NULL,
	"net_amount" integer NOT NULL,
	"tax_amount" integer NOT NULL,
	"total_amount" integer NOT NULL,
	"tax_rate" smallint DEFAULT 19 NOT NULL,
	"payment_method" text NOT NULL,
	"cash_received" integer,
	"change_given" integer,
	"status" text DEFAULT 'completed' NOT NULL,
	"sold_at" timestamp with time zone DEFAULT now() NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_sales_store_client_sale_id" UNIQUE("store_id","client_sale_id"),
	CONSTRAINT "chk_sales_net_non_negative" CHECK ("sales"."net_amount" >= 0),
	CONSTRAINT "chk_sales_tax_non_negative" CHECK ("sales"."tax_amount" >= 0),
	CONSTRAINT "chk_sales_total_non_negative" CHECK ("sales"."total_amount" >= 0),
	CONSTRAINT "chk_sales_payment_method" CHECK ("sales"."payment_method" IN ('cash', 'debit', 'credit', 'transfer')),
	CONSTRAINT "chk_sales_status" CHECK ("sales"."status" IN ('completed', 'voided')),
	CONSTRAINT "chk_sales_tax_balance" CHECK ("sales"."net_amount" + "sales"."tax_amount" = "sales"."total_amount"),
	CONSTRAINT "chk_sales_cash_change" CHECK (("sales"."payment_method" <> 'cash') OR ("sales"."cash_received" IS NOT NULL AND "sales"."cash_received" >= "sales"."total_amount" AND "sales"."change_given" = "sales"."cash_received" - "sales"."total_amount"))
);
--> statement-breakpoint
CREATE TABLE "stock_movements" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "stock_movements_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"store_id" uuid NOT NULL,
	"product_id" bigint NOT NULL,
	"movement_type" text NOT NULL,
	"quantity_delta" integer NOT NULL,
	"stock_after" integer NOT NULL,
	"unit_cost_net" integer,
	"reference_type" text,
	"reference_id" bigint,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_stock_movements_type" CHECK ("stock_movements"."movement_type" IN ('initial', 'sale', 'manual_entry', 'adjustment', 'invoice_entry', 'void_reversal')),
	CONSTRAINT "chk_stock_movements_delta_nonzero" CHECK ("stock_movements"."quantity_delta" <> 0),
	CONSTRAINT "chk_stock_movements_stock_after_non_negative" CHECK ("stock_movements"."stock_after" >= 0),
	CONSTRAINT "chk_stock_movements_cost_non_negative" CHECK ("stock_movements"."unit_cost_net" IS NULL OR "stock_movements"."unit_cost_net" >= 0)
);
--> statement-breakpoint
CREATE TABLE "stores" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"rut" text,
	"tax_rate" smallint DEFAULT 19 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_stores_name_not_empty" CHECK (length(trim("stores"."name")) > 0),
	CONSTRAINT "chk_stores_tax_rate_range" CHECK ("stores"."tax_rate" >= 0 AND "stores"."tax_rate" <= 100)
);
--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_sale_id_sales_id_fk" FOREIGN KEY ("sale_id") REFERENCES "public"."sales"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_products_store_active" ON "products" USING btree ("store_id","is_active");--> statement-breakpoint
CREATE INDEX "idx_products_store_updated_at" ON "products" USING btree ("store_id","updated_at");--> statement-breakpoint
CREATE INDEX "idx_sale_items_sale_id" ON "sale_items" USING btree ("sale_id");--> statement-breakpoint
CREATE INDEX "idx_sale_items_product_id" ON "sale_items" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "idx_sales_store_sold_at" ON "sales" USING btree ("store_id","sold_at" DESC);--> statement-breakpoint
CREATE INDEX "idx_stock_movements_product_created" ON "stock_movements" USING btree ("product_id","created_at" DESC);--> statement-breakpoint
CREATE INDEX "idx_stock_movements_store_created" ON "stock_movements" USING btree ("store_id","created_at" DESC);--> statement-breakpoint
CREATE INDEX "idx_products_name_trgm" ON "products" USING gin ("name" gin_trgm_ops);