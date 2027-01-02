-- 0017_cash_movements_deposit_returns.sql
-- Movimientos directos de efectivo independientes de `sales`:
--   - deposit_return: devolución de garantía / envase retornable (módulo commonProducts)
--   - cash_in / cash_out: entradas y salidas de efectivo con contexto (módulo cashMovements)
-- Preserva intactos los CHECK > 0 de `sales` y `sale_items` y soporta sincronización idempotente offline-first.

CREATE TABLE IF NOT EXISTS "cash_movements" (
  "id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "store_id" uuid NOT NULL REFERENCES "stores"("id") ON DELETE RESTRICT,
  "client_movement_id" uuid NOT NULL,
  "movement_type" text NOT NULL,
  "payment_method" text NOT NULL DEFAULT 'cash',
  "description" text NOT NULL,
  "quantity" integer NOT NULL DEFAULT 1,
  "amount" integer NOT NULL,
  "occurred_at" timestamp with time zone NOT NULL DEFAULT now(),
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "uq_cash_movements_store_client_id" UNIQUE ("store_id", "client_movement_id"),
  CONSTRAINT "chk_cash_movements_type" CHECK ("movement_type" IN ('deposit_return', 'cash_in', 'cash_out')),
  CONSTRAINT "chk_cash_movements_payment_method" CHECK ("payment_method" IN ('cash')),
  CONSTRAINT "chk_cash_movements_quantity_positive" CHECK ("quantity" > 0),
  CONSTRAINT "chk_cash_movements_amount_positive" CHECK ("amount" > 0)
);

-- Actualización idempotente del CHECK si la tabla ya existía con solo 'deposit_return'
ALTER TABLE "cash_movements"
  DROP CONSTRAINT IF EXISTS "chk_cash_movements_type";

ALTER TABLE "cash_movements"
  ADD CONSTRAINT "chk_cash_movements_type"
  CHECK ("movement_type" IN ('deposit_return', 'cash_in', 'cash_out'));

CREATE INDEX IF NOT EXISTS "idx_cash_movements_store_occurred_at"
  ON "cash_movements" ("store_id", "occurred_at");
