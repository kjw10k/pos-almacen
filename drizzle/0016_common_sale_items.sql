-- 0016_common_sale_items.sql
-- Soporte contable completo para Producto Común / Ítems no inventariados en sale_items:
--   - product_id nullable (mantiene ON DELETE RESTRICT para productos del catálogo)
--   - item_type: 'CATALOG' | 'AD_HOC' | 'DEPOSIT' | 'SERVICE'
--   - unit_cost_net_snapshot nullable (NULL = costo desconocido en AD_HOC; 0 = costo cero real)
--   - commission_amount nullable (ganancia neta en CLP enteros para SERVICE / recargas)

ALTER TABLE "sale_items"
  ALTER COLUMN "product_id" DROP NOT NULL;

ALTER TABLE "sale_items"
  ALTER COLUMN "unit_cost_net_snapshot" DROP NOT NULL;

ALTER TABLE "sale_items"
  ADD COLUMN IF NOT EXISTS "item_type" text NOT NULL DEFAULT 'CATALOG',
  ADD COLUMN IF NOT EXISTS "commission_amount" integer;

-- Backfill de ítems comunes previos (si ya existían filas con product_id IS NULL)
UPDATE "sale_items"
  SET "item_type" = 'AD_HOC',
      "unit_cost_net_snapshot" = NULL
  WHERE "product_id" IS NULL
    AND "item_type" = 'CATALOG';

-- Actualizar check de costo para permitir NULL (costo desconocido) o >= 0
ALTER TABLE "sale_items"
  DROP CONSTRAINT IF EXISTS "chk_sale_items_cost_non_negative";

ALTER TABLE "sale_items"
  ADD CONSTRAINT "chk_sale_items_cost_non_negative"
  CHECK ("unit_cost_net_snapshot" IS NULL OR "unit_cost_net_snapshot" >= 0);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_sale_items_item_type'
  ) THEN
    ALTER TABLE "sale_items"
      ADD CONSTRAINT "chk_sale_items_item_type"
      CHECK ("item_type" IN ('CATALOG', 'AD_HOC', 'DEPOSIT', 'SERVICE'));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_sale_items_commission_non_negative'
  ) THEN
    ALTER TABLE "sale_items"
      ADD CONSTRAINT "chk_sale_items_commission_non_negative"
      CHECK ("commission_amount" IS NULL OR "commission_amount" >= 0);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "idx_sale_items_item_type"
  ON "sale_items" ("item_type");
