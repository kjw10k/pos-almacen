ALTER TABLE "stores" ADD COLUMN IF NOT EXISTS "access_code_hash" text;
--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN IF NOT EXISTS "access_code_hint" text;
--> statement-breakpoint
ALTER TABLE "stores" ALTER COLUMN "access_code_hash" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "stores" ALTER COLUMN "access_code_hint" SET NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_stores_access_code_hint" ON "stores" USING btree ("access_code_hint");
--> statement-breakpoint
ALTER TABLE "stores" DROP CONSTRAINT IF EXISTS "chk_stores_access_code_not_empty";
--> statement-breakpoint
ALTER TABLE "stores" DROP CONSTRAINT IF EXISTS "uq_stores_access_code";
--> statement-breakpoint
DROP INDEX IF EXISTS "idx_stores_access_code";
--> statement-breakpoint
ALTER TABLE "stores" DROP COLUMN IF EXISTS "access_code";
--> statement-breakpoint
ALTER TABLE "stores" ADD CONSTRAINT "chk_stores_access_code_hash_not_empty" CHECK (length(trim("stores"."access_code_hash")) > 0);
--> statement-breakpoint
ALTER TABLE "stores" ADD CONSTRAINT "chk_stores_access_code_hint_not_empty" CHECK (length(trim("stores"."access_code_hint")) > 0);
