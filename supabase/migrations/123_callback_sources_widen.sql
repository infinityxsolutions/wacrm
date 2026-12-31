-- ============================================================
-- 123_callback_sources_widen
--
-- callback_settings.sources was limited (097) to the four original lead
-- sources. Two sources were added in the app since: 'flow_qualified' (a
-- WhatsApp flow ends in a call-back, migration 110) and 'whatsapp_ctwa'
-- (a brand-new Click-to-WhatsApp ad lead). Saving either one in
-- Settings > Call-backs failed on the old CHECK. Widen it.
--
-- Idempotent: safe to re-run. Existing rows keep passing the wider check.
-- ============================================================

ALTER TABLE callback_settings DROP CONSTRAINT IF EXISTS callback_settings_sources_check;
ALTER TABLE callback_settings ADD CONSTRAINT callback_settings_sources_check
  CHECK (sources <@ ARRAY[
    'facebook_lead_ad', 'website', 'google_lead_form', 'instagram', 'flow_qualified', 'whatsapp_ctwa'
  ]::TEXT[]);
