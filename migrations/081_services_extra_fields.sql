-- ============================================================
-- MIGRATION 081: Service extra display fields
-- Adds secondary_image, button_text, description, notice to services
-- ============================================================

ALTER TABLE public.services
  ADD COLUMN IF NOT EXISTS secondary_image TEXT,
  ADD COLUMN IF NOT EXISTS button_text VARCHAR(100),
  ADD COLUMN IF NOT EXISTS description TEXT,
  ADD COLUMN IF NOT EXISTS notice TEXT;
