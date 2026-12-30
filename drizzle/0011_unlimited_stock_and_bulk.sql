-- Migración 0011: Modo Stock Ilimitado (unlimited_stock) y Venta a Granel por Peso Decimal (is_bulk)
-- Soporta también cantidades decimales en kg (NUMERIC(10,3)) en sale_items.

ALTER TABLE products
  ADD COLUMN IF NOT EXISTS unlimited_stock BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_bulk BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_products_store_unlimited
  ON products (store_id, unlimited_stock)
  WHERE unlimited_stock = true;

-- Permitir cantidades decimales en kg (hasta 3 decimales, ej. 0.455 kg) en sale_items
ALTER TABLE sale_items
  DROP CONSTRAINT IF EXISTS chk_sale_items_line_total;

ALTER TABLE sale_items
  ALTER COLUMN quantity TYPE NUMERIC(10, 3) USING quantity::NUMERIC(10, 3);

ALTER TABLE sale_items
  DROP CONSTRAINT IF EXISTS chk_sale_items_line_total_positive;

ALTER TABLE sale_items
  ADD CONSTRAINT chk_sale_items_line_total_positive
  CHECK (line_total_gross > 0);
