-- ============================================================
-- 072_nurture_toggle
--
-- Owner-facing on/off switch for the nurture feature (071_nurture.sql),
-- one per channel: ai_configs.nurture_enabled for WhatsApp,
-- instagram_ai_settings.nurture_enabled for Instagram. Defaults to true
-- so an existing business keeps nurturing silent leads after this ships;
-- the settings UI lets them turn it off per channel. The scan job
-- (src/app/api/nurture/cron/route.ts) checks this before acting on a
-- candidate on that channel — it is a feature flag, not tenancy data, so
-- no new RLS: it rides on each table's existing policies.
-- ============================================================

ALTER TABLE ai_configs
  ADD COLUMN IF NOT EXISTS nurture_enabled BOOLEAN NOT NULL DEFAULT TRUE;

ALTER TABLE instagram_ai_settings
  ADD COLUMN IF NOT EXISTS nurture_enabled BOOLEAN NOT NULL DEFAULT TRUE;
