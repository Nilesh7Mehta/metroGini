-- ============================================================
-- MIGRATION 076: Wash by Bucket service + orders.bucket_id
-- Service 1 = Wash by Kilo, 2 = Dry Clean, 3 = Wash by Bucket
-- ============================================================

INSERT INTO public.services (id, name, base_price_per_kg, is_active)
VALUES (3, 'Wash by Bucket', 0, true)
ON CONFLICT (id) DO UPDATE
SET name = EXCLUDED.name,
    is_active = true,
    updated_at = NOW();

SELECT setval(
  pg_get_serial_sequence('public.services', 'id'),
  GREATEST((SELECT COALESCE(MAX(id), 1) FROM public.services), 3)
);

INSERT INTO public.service_types (
  service_id, name, extra_price_per_kg, flat_fee, delivery_hours, is_active
)
SELECT 3, st.name, 0, 0, st.delivery_hours, true
FROM public.service_types st
WHERE st.service_id = 1
  AND st.is_active = true
  AND NOT EXISTS (
    SELECT 1 FROM public.service_types x
    WHERE x.service_id = 3 AND LOWER(x.name) = LOWER(st.name)
  )
ORDER BY st.id
LIMIT 1;

-- Fallback if service 1 has no types yet
INSERT INTO public.service_types (
  service_id, name, extra_price_per_kg, flat_fee, delivery_hours, is_active
)
SELECT 3, 'Standard', 0, 0, 72, true
WHERE NOT EXISTS (
  SELECT 1 FROM public.service_types WHERE service_id = 3
);

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS bucket_id INTEGER;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_orders_bucket'
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT fk_orders_bucket
      FOREIGN KEY (bucket_id)
      REFERENCES public.buckets(id)
      ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_orders_bucket_id
  ON public.orders (bucket_id);

UPDATE public.buckets
SET service_id = 3,
    updated_at = CURRENT_TIMESTAMP
WHERE service_id IS NULL;