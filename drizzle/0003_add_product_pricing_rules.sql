ALTER TABLE "products" ADD COLUMN "pricing_mode" text DEFAULT 'margin' NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "target_margin_percent" smallint DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "chk_products_pricing_mode" CHECK ("products"."pricing_mode" IN ('margin', 'fixed_suggested'));--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "chk_products_target_margin_range" CHECK ("products"."target_margin_percent" >= 0 AND "products"."target_margin_percent" <= 500);