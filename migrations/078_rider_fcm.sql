-- ============================================================
-- MIGRATION 078: Rider FCM token columns
-- Alters: riders (fcm_token, fcm_platform, push_notification, fcm_updated_at)
-- Run after: 003_riders.sql
-- ============================================================

ALTER TABLE public.riders
  ADD COLUMN IF NOT EXISTS fcm_token TEXT,
  ADD COLUMN IF NOT EXISTS fcm_platform VARCHAR(20),
  ADD COLUMN IF NOT EXISTS push_notification BOOLEAN DEFAULT true,
  ADD COLUMN IF NOT EXISTS fcm_updated_at TIMESTAMP;

COMMENT ON COLUMN public.riders.fcm_token IS 'Latest FCM device token for rider push';
COMMENT ON COLUMN public.riders.fcm_platform IS 'android | ios | web';
COMMENT ON COLUMN public.riders.push_notification IS 'Rider push preference (default true)';
COMMENT ON COLUMN public.riders.fcm_updated_at IS 'When fcm_token was last registered/cleared';
