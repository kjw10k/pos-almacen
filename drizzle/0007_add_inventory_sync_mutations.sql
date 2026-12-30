CREATE TABLE "inventory_sync_mutations" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "inventory_sync_mutations_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"store_id" uuid NOT NULL,
	"client_mutation_id" uuid NOT NULL,
	"client_product_id" uuid,
	"mutation_type" text NOT NULL,
	"product_id" bigint NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_inventory_sync_store_mutation_id" UNIQUE("store_id","client_mutation_id"),
	CONSTRAINT "chk_inventory_sync_mutation_type" CHECK ("inventory_sync_mutations"."mutation_type" IN ('create_product', 'update_product', 'stock_entry'))
);
--> statement-breakpoint
ALTER TABLE "inventory_sync_mutations" ADD CONSTRAINT "inventory_sync_mutations_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_sync_mutations" ADD CONSTRAINT "inventory_sync_mutations_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_inventory_sync_store_client_product" ON "inventory_sync_mutations" USING btree ("store_id","client_product_id");