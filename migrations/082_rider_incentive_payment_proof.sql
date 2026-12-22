-- ============================================================
-- MIGRATION 082: Add payment_proof image path to rider_incentive_payouts
-- ============================================================

ALTER TABLE public.rider_incentive_payouts
  ADD COLUMN IF NOT EXISTS payment_proof VARCHAR(500);
