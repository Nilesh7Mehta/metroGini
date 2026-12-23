-- ============================================================
-- MIGRATION 083: Rider-reported clothes count + weight
-- Rider pickup values are stored separately so actual_* stay
-- vendor-confirmed only (confirm-clothes / confirm-weight).
-- ============================================================

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS rider_clothes_count INTEGER,
  ADD COLUMN IF NOT EXISTS rider_weight NUMERIC(10, 2);

-- Orders where the rider pre-filled actual_* but the vendor has not
-- confirmed weight yet: move values to rider_* so vendor flow resumes.
UPDATE public.orders
SET rider_clothes_count = actual_clothes_count,
    rider_weight = actual_weight,
    actual_clothes_count = NULL,
    actual_weight = NULL,
    updated_at = NOW()
WHERE status IN ('out_for_pickup', 'pickup_in_progress', 'picked_up', 'in_process')
  AND vendor_revenue IS NULL
  AND (actual_weight IS NOT NULL OR actual_clothes_count IS NOT NULL);
