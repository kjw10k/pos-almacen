ALTER TABLE "products" ADD COLUMN "family_group" text;--> statement-breakpoint
CREATE INDEX "idx_products_store_family" ON "products" USING btree ("store_id","family_group");