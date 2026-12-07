-- ============================================================
-- MIGRATION 076: Bucket zone (pincode group) prices
-- Tables: bucket_zone_prices
-- Run after: 075_buckets.sql, 015_pincode_groups.sql
-- Seeds current buckets.price into every zone so behaviour is
-- unchanged until admin sets zone-specific rates.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.bucket_zone_prices (
    id                  BIGSERIAL PRIMARY KEY,
    bucket_id           INTEGER        NOT NULL,
    pincode_group_id    BIGINT         NOT NULL,
    price               NUMERIC(10,2)  NOT NULL,
    compare_at_price    NUMERIC(10,2)  NULL,
    created_at          TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at          TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_bzp_price_non_negative CHECK (price >= 0),
    CONSTRAINT chk_bzp_compare_at_non_negative
      CHECK (compare_at_price IS NULL OR compare_at_price >= 0),
    CONSTRAINT uq_bzp_bucket_zone UNIQUE (bucket_id, pincode_group_id),
    CONSTRAINT fk_bzp_bucket
      FOREIGN KEY (bucket_id) REFERENCES public.buckets(id) ON DELETE CASCADE,
    CONSTRAINT fk_bzp_pincode_group
      FOREIGN KEY (pincode_group_id) REFERENCES public.pincode_groups(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_bzp_pincode_group
  ON public.bucket_zone_prices (pincode_group_id);

INSERT INTO public.bucket_zone_prices (bucket_id, pincode_group_id, price, compare_at_price)
SELECT b.id, pg.id, b.price, b.compare_at_price
FROM public.buckets b
CROSS JOIN public.pincode_groups pg
ON CONFLICT (bucket_id, pincode_group_id) DO NOTHING;
