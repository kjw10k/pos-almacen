ALTER TABLE "stores" ADD COLUMN "access_code" text;--> statement-breakpoint
UPDATE "stores" SET "access_code" = CASE WHEN id = (SELECT id FROM "stores" ORDER BY created_at ASC LIMIT 1) THEN 'pruebas2026' ELSE 'store-' || left(id::text, 8) END WHERE "access_code" IS NULL;--> statement-breakpoint
ALTER TABLE "stores" ALTER COLUMN "access_code" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "logo_url" text;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "primary_color" text DEFAULT '#10b981' NOT NULL;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "is_active" boolean DEFAULT true NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_stores_access_code" ON "stores" USING btree ("access_code");--> statement-breakpoint
ALTER TABLE "stores" ADD CONSTRAINT "uq_stores_access_code" UNIQUE("access_code");--> statement-breakpoint
ALTER TABLE "stores" ADD CONSTRAINT "chk_stores_access_code_not_empty" CHECK (length(trim("stores"."access_code")) > 0);