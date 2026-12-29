CREATE TABLE "supplier_product_aliases" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "supplier_product_aliases_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"store_id" uuid NOT NULL,
	"supplier_rut" text,
	"supplier_sku" text,
	"supplier_description" text NOT NULL,
	"product_id" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_supplier_aliases_desc_not_empty" CHECK (length(trim("supplier_product_aliases"."supplier_description")) > 0)
);
--> statement-breakpoint
ALTER TABLE "supplier_product_aliases" ADD CONSTRAINT "supplier_product_aliases_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_product_aliases" ADD CONSTRAINT "supplier_product_aliases_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_supplier_aliases_store_rut_sku" ON "supplier_product_aliases" USING btree ("store_id","supplier_rut","supplier_sku");--> statement-breakpoint
CREATE INDEX "idx_supplier_aliases_store_product" ON "supplier_product_aliases" USING btree ("store_id","product_id");