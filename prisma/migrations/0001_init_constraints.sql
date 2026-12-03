-- Constraints SQL complementarios para PostgreSQL (no expresables declarativamente en Prisma 7)
-- Aplicar después de la migración inicial de tablas generada por Prisma.

-- 1. Índice único parcial de teléfono activo por organización (deduplicación de clientes / expo-contacts)
CREATE UNIQUE INDEX IF NOT EXISTS uq_customers_org_phone_active
  ON customers ("organizationId", "phoneNormalized")
  WHERE "deletedAt" IS NULL AND "phoneNormalized" IS NOT NULL;

-- 2. Unicidad de un solo plan SaaS predeterminado activo
CREATE UNIQUE INDEX IF NOT EXISTS uq_plans_single_default
  ON plans ("isDefault")
  WHERE "isDefault" = true AND "isActive" = true;

-- 3. Checks financieros positivos (idempotentes)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_ticket_items_bet_amount_positive'
  ) THEN
    ALTER TABLE ticket_items
      ADD CONSTRAINT chk_ticket_items_bet_amount_positive CHECK ("betAmount" > 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_customer_payments_amount_positive'
  ) THEN
    ALTER TABLE customer_payments
      ADD CONSTRAINT chk_customer_payments_amount_positive CHECK ("amount" > 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_capital_movements_amount_positive'
  ) THEN
    ALTER TABLE capital_movements
      ADD CONSTRAINT chk_capital_movements_amount_positive CHECK ("amount" > 0);
  END IF;
END
$$;
