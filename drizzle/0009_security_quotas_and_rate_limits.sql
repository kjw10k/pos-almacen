ALTER TABLE "stores" ADD COLUMN IF NOT EXISTS "monthly_invoice_limit" integer DEFAULT 200 NOT NULL;
--> statement-breakpoint
ALTER TABLE "stores" DROP CONSTRAINT IF EXISTS "chk_stores_monthly_invoice_limit_non_neg";
--> statement-breakpoint
ALTER TABLE "stores" ADD CONSTRAINT "chk_stores_monthly_invoice_limit_non_neg" CHECK ("stores"."monthly_invoice_limit" >= 0);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "auth_rate_limits" (
	"scope_key" text PRIMARY KEY NOT NULL,
	"failed_count" integer DEFAULT 0 NOT NULL,
	"window_started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "invoice_ai_scans" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "invoice_ai_scans_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"store_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "invoice_ai_scans" ADD CONSTRAINT "invoice_ai_scans_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_invoice_ai_scans_store_created" ON "invoice_ai_scans" USING btree ("store_id","created_at");
