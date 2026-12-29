CREATE TABLE "invoice_upload_sessions" (
	"token" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"store_id" uuid NOT NULL,
	"status" text DEFAULT 'waiting' NOT NULL,
	"file_name" text,
	"mime_type" text,
	"file_base64" text,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_invoice_upload_sessions_status" CHECK ("invoice_upload_sessions"."status" IN ('waiting', 'uploaded', 'consumed', 'expired'))
);
--> statement-breakpoint
CREATE TABLE "supplier_invoice_items" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "supplier_invoice_items_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"invoice_id" bigint NOT NULL,
	"product_id" bigint NOT NULL,
	"raw_code" text,
	"raw_description" text NOT NULL,
	"quantity" integer NOT NULL,
	"unit_cost_net" integer NOT NULL,
	"discount_net" integer DEFAULT 0 NOT NULL,
	"line_total_net" integer NOT NULL,
	CONSTRAINT "chk_supplier_invoice_items_qty_pos" CHECK ("supplier_invoice_items"."quantity" > 0),
	CONSTRAINT "chk_supplier_invoice_items_cost_non_neg" CHECK ("supplier_invoice_items"."unit_cost_net" >= 0),
	CONSTRAINT "chk_supplier_invoice_items_discount_non_neg" CHECK ("supplier_invoice_items"."discount_net" >= 0),
	CONSTRAINT "chk_supplier_invoice_items_total_non_neg" CHECK ("supplier_invoice_items"."line_total_net" >= 0)
);
--> statement-breakpoint
CREATE TABLE "supplier_invoices" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "supplier_invoices_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"store_id" uuid NOT NULL,
	"supplier_name" text NOT NULL,
	"supplier_rut" text,
	"folio_number" text,
	"invoice_date" text,
	"net_total" integer DEFAULT 0 NOT NULL,
	"tax_total" integer DEFAULT 0 NOT NULL,
	"gross_total" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'confirmed' NOT NULL,
	"confirmed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_supplier_invoices_name_not_empty" CHECK (length(trim("supplier_invoices"."supplier_name")) > 0),
	CONSTRAINT "chk_supplier_invoices_status" CHECK ("supplier_invoices"."status" IN ('draft', 'confirmed')),
	CONSTRAINT "chk_supplier_invoices_net_non_negative" CHECK ("supplier_invoices"."net_total" >= 0),
	CONSTRAINT "chk_supplier_invoices_tax_non_negative" CHECK ("supplier_invoices"."tax_total" >= 0),
	CONSTRAINT "chk_supplier_invoices_gross_non_negative" CHECK ("supplier_invoices"."gross_total" >= 0)
);
--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "address" text;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "ticket_footer" text;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "ticket_width_mm" smallint DEFAULT 80 NOT NULL;--> statement-breakpoint
ALTER TABLE "invoice_upload_sessions" ADD CONSTRAINT "invoice_upload_sessions_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_invoice_items" ADD CONSTRAINT "supplier_invoice_items_invoice_id_supplier_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."supplier_invoices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_invoice_items" ADD CONSTRAINT "supplier_invoice_items_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_invoices" ADD CONSTRAINT "supplier_invoices_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_invoice_upload_sessions_store_created" ON "invoice_upload_sessions" USING btree ("store_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_invoice_upload_sessions_expires_at" ON "invoice_upload_sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "idx_supplier_invoice_items_invoice_id" ON "supplier_invoice_items" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX "idx_supplier_invoice_items_product_id" ON "supplier_invoice_items" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "idx_supplier_invoices_store_created" ON "supplier_invoices" USING btree ("store_id","created_at");--> statement-breakpoint
ALTER TABLE "stores" ADD CONSTRAINT "chk_stores_ticket_width" CHECK ("stores"."ticket_width_mm" IN (58, 80));