-- Migración 0015: Configuración multi-rubro extensible, feature flags y metadata JSONB
-- SQL aditivo 100% idempotente. Ejecutar sobre DATABASE_URL_UNPOOLED.

-- 1. Configuración multi-rubro extensible y parámetros modulares por tienda
ALTER TABLE "stores"
  ADD COLUMN IF NOT EXISTS "business_type" text NOT NULL DEFAULT 'almacen',
  ADD COLUMN IF NOT EXISTS "feature_overrides" jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS "ui_overrides" jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS "module_configs" jsonb NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_stores_business_type'
  ) THEN
    ALTER TABLE "stores"
      ADD CONSTRAINT "chk_stores_business_type"
      CHECK ("business_type" ~ '^[a-z0-9_-]{2,32}$');
  END IF;
END $$;

-- 2. Bolsillo tipado de extensión en catálogo y ventas
ALTER TABLE "products"
  ADD COLUMN IF NOT EXISTS "metadata" jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE "sales"
  ADD COLUMN IF NOT EXISTS "metadata" jsonb NOT NULL DEFAULT '{}'::jsonb;
