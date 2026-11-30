-- ============================================================
-- MIGRATION 075: Buckets (flat-price clothes packages)
-- e.g. 5 clothes for ₹250, 7 clothes for ₹300
-- ============================================================

CREATE TABLE IF NOT EXISTS public.buckets (
    id                SERIAL PRIMARY KEY,
    name              VARCHAR(150) NOT NULL,
    clothes_count     INTEGER NOT NULL CHECK (clothes_count > 0),
    price             NUMERIC(10, 2) NOT NULL CHECK (price >= 0),
    compare_at_price  NUMERIC(10, 2) NULL CHECK (compare_at_price IS NULL OR compare_at_price >= 0),
    image             TEXT NOT NULL,
    description       TEXT NULL,
    sort_order        INTEGER NOT NULL DEFAULT 0,
    status            BOOLEAN NOT NULL DEFAULT TRUE,
    service_id        INTEGER NULL REFERENCES public.services(id) ON DELETE SET NULL,
    created_at        TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at        TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_buckets_clothes_count_no_service
    ON public.buckets (clothes_count)
    WHERE service_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_buckets_service_clothes_count
    ON public.buckets (service_id, clothes_count)
    WHERE service_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_buckets_status_sort
    ON public.buckets (status, sort_order, clothes_count);
