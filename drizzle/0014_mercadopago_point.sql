-- Integración multi-tienda con terminales Mercado Pago Point Smart (Modo PDV / Standalone)
ALTER TABLE "stores"
  ADD COLUMN IF NOT EXISTS "mp_access_token" text,
  ADD COLUMN IF NOT EXISTS "mp_terminal_id" text,
  ADD COLUMN IF NOT EXISTS "mp_operating_mode" text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_stores_mp_operating_mode'
  ) THEN
    ALTER TABLE "stores"
      ADD CONSTRAINT "chk_stores_mp_operating_mode"
      CHECK ("mp_operating_mode" IS NULL OR "mp_operating_mode" IN ('PDV', 'STANDALONE'));
  END IF;
END $$;
