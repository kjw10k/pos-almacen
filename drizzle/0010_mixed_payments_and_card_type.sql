ALTER TABLE "sales" DROP CONSTRAINT IF EXISTS "chk_sales_payment_method";
--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN IF NOT EXISTS "card_type" text;
--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN IF NOT EXISTS "cash_amount" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN IF NOT EXISTS "card_amount" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
UPDATE "sales"
SET "cash_amount" = "total_amount", "card_amount" = 0, "card_type" = NULL
WHERE "payment_method" = 'cash';
--> statement-breakpoint
UPDATE "sales"
SET "payment_method" = 'card', "card_type" = 'debit', "cash_amount" = 0, "card_amount" = "total_amount"
WHERE "payment_method" IN ('debit', 'transfer');
--> statement-breakpoint
UPDATE "sales"
SET "payment_method" = 'card', "card_type" = 'credit', "cash_amount" = 0, "card_amount" = "total_amount"
WHERE "payment_method" = 'credit';
--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "chk_sales_payment_method" CHECK ("sales"."payment_method" IN ('cash', 'card', 'mixed'));
--> statement-breakpoint
ALTER TABLE "sales" DROP CONSTRAINT IF EXISTS "chk_sales_card_type";
--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "chk_sales_card_type" CHECK ("sales"."card_type" IS NULL OR "sales"."card_type" IN ('debit', 'credit'));
--> statement-breakpoint
ALTER TABLE "sales" DROP CONSTRAINT IF EXISTS "chk_sales_amounts_balance";
--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "chk_sales_amounts_balance" CHECK ("sales"."cash_amount" >= 0 AND "sales"."card_amount" >= 0 AND "sales"."cash_amount" + "sales"."card_amount" = "sales"."total_amount");
