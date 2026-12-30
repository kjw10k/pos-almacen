-- Migración 0012: Departamento en Productos + Cuaderno Digital de Fiados (credit_customers & credit_transactions)

-- 1. Departamento en products y snapshot en sale_items
ALTER TABLE products
  ADD COLUMN IF NOT EXISTS department TEXT;

CREATE INDEX IF NOT EXISTS idx_products_store_department
  ON products (store_id, department);

ALTER TABLE sale_items
  ADD COLUMN IF NOT EXISTS department_snapshot TEXT;

-- 2. Clientes de Fiados (UUID permite creación 100% offline sin remapeo de IDs)
CREATE TABLE IF NOT EXISTS credit_customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id UUID NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  phone TEXT,
  notes TEXT,
  credit_limit INTEGER NOT NULL DEFAULT 0,
  current_balance INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_credit_customers_name_not_empty CHECK (length(trim(name)) > 0),
  CONSTRAINT chk_credit_customers_limit_non_neg CHECK (credit_limit >= 0),
  CONSTRAINT chk_credit_customers_balance_non_neg CHECK (current_balance >= 0)
);

CREATE INDEX IF NOT EXISTS idx_credit_customers_store_active
  ON credit_customers (store_id, is_active);

CREATE INDEX IF NOT EXISTS idx_credit_customers_store_updated
  ON credit_customers (store_id, updated_at);

-- 3. Extender sales para medio de pago 'credit' (Fiado)
ALTER TABLE sales
  ADD COLUMN IF NOT EXISTS credit_customer_id UUID REFERENCES credit_customers(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS credit_amount INTEGER NOT NULL DEFAULT 0;

ALTER TABLE sales
  DROP CONSTRAINT IF EXISTS chk_sales_payment_method;

ALTER TABLE sales
  ADD CONSTRAINT chk_sales_payment_method
  CHECK (payment_method IN ('cash', 'card', 'mixed', 'credit'));

ALTER TABLE sales
  DROP CONSTRAINT IF EXISTS chk_sales_amounts_balance;

ALTER TABLE sales
  ADD CONSTRAINT chk_sales_amounts_balance
  CHECK (
    cash_amount >= 0
    AND card_amount >= 0
    AND credit_amount >= 0
    AND cash_amount + card_amount + credit_amount = total_amount
  );

-- 4. Movimientos de Fiados (cargos por compras/deuda inicial y abonos/pagos)
CREATE TABLE IF NOT EXISTS credit_transactions (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  store_id UUID NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
  customer_id UUID NOT NULL REFERENCES credit_customers(id) ON DELETE RESTRICT,
  type TEXT NOT NULL,
  amount INTEGER NOT NULL,
  payment_method TEXT,
  card_type TEXT,
  sale_id BIGINT REFERENCES sales(id) ON DELETE SET NULL,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_credit_tx_type CHECK (type IN ('charge', 'payment')),
  CONSTRAINT chk_credit_tx_amount_pos CHECK (amount > 0),
  CONSTRAINT chk_credit_tx_payment_method CHECK (
    payment_method IS NULL OR payment_method IN ('cash', 'card')
  ),
  CONSTRAINT chk_credit_tx_card_type CHECK (
    card_type IS NULL OR card_type IN ('debit', 'credit')
  )
);

CREATE INDEX IF NOT EXISTS idx_credit_tx_store_customer_created
  ON credit_transactions (store_id, customer_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_credit_tx_store_created
  ON credit_transactions (store_id, created_at DESC);
