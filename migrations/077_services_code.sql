-- ============================================================
-- MIGRATION 077: Dynamic service codes (no hardcoded service ids in app logic)
-- ============================================================

ALTER TABLE public.services
  ADD COLUMN IF NOT EXISTS code VARCHAR(50);

UPDATE public.services
SET code = 'wash_by_kilo',
    updated_at = NOW()
WHERE code IS NULL
  AND (
    id = 1
    OR LOWER(name) LIKE '%wash by kilo%'
    OR LOWER(name) LIKE '%wash_by_kilo%'
  );

UPDATE public.services
SET code = 'dry_clean',
    updated_at = NOW()
WHERE code IS NULL
  AND (
    id = 2
    OR LOWER(name) LIKE '%dry clean%'
    OR LOWER(name) LIKE '%dry_clean%'
  );

UPDATE public.services
SET code = 'wash_by_bucket',
    updated_at = NOW()
WHERE code IS NULL
  AND (
    id = 3
    OR LOWER(name) LIKE '%wash by bucket%'
    OR LOWER(name) LIKE '%wash_by_bucket%'
    OR LOWER(name) LIKE '%bucket%'
  );

CREATE UNIQUE INDEX IF NOT EXISTS uq_services_code
  ON public.services (code)
  WHERE code IS NOT NULL;