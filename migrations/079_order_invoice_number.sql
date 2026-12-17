-- ============================================================
-- MIGRATION 079: Sequential user invoice numbers (payment order)
-- Alters: orders (invoice_number)
-- Tables: order_invoice_counters
-- Format stays INV-ORD-{n}. Existing paid invoices keep INV-ORD-{order.id}.
-- New invoices allocate the next number after MAX(existing suffix).
-- Run after: 006_orders.sql
-- ============================================================

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS invoice_number VARCHAR(40);

COMMENT ON COLUMN public.orders.invoice_number IS
  'User invoice id e.g. INV-ORD-1001 — assigned once when payment becomes paid, in payment order';

-- Preserve already-issued style for paid orders (do not rewrite history).
UPDATE public.orders
SET invoice_number = 'INV-ORD-' || id::text
WHERE payment_status = 'paid'
  AND (invoice_number IS NULL OR TRIM(invoice_number) = '');

CREATE UNIQUE INDEX IF NOT EXISTS uq_orders_invoice_number
  ON public.orders (invoice_number)
  WHERE invoice_number IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.order_invoice_counters (
    series     VARCHAR(32) PRIMARY KEY,
    last_value BIGINT NOT NULL DEFAULT 0,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Start after the highest suffix already used (paid backfill / any set number).
INSERT INTO public.order_invoice_counters (series, last_value)
SELECT
  'ORD',
  COALESCE(
    (
      SELECT MAX(
        CASE
          WHEN invoice_number ~ '^INV-ORD-[0-9]+$'
            THEN SUBSTRING(invoice_number FROM '([0-9]+)$')::bigint
          ELSE NULL
        END
      )
      FROM public.orders
      WHERE invoice_number IS NOT NULL
    ),
    0
  )
ON CONFLICT (series) DO UPDATE
SET last_value = GREATEST(
      order_invoice_counters.last_value,
      EXCLUDED.last_value
    ),
    updated_at = CURRENT_TIMESTAMP;
