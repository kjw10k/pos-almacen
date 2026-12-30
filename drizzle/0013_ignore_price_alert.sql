-- Migración 0013: Opción para ignorar alertas de precios desfasados por familia en productos
ALTER TABLE products
  ADD COLUMN IF NOT EXISTS ignore_price_alert BOOLEAN NOT NULL DEFAULT false;
