ALTER TABLE "supplier_product_aliases" ADD COLUMN "units_per_pack" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "supplier_product_aliases" ADD COLUMN "unpack_to_units" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "supplier_product_aliases" ADD CONSTRAINT "chk_supplier_aliases_units_per_pack_pos" CHECK ("supplier_product_aliases"."units_per_pack" >= 1);