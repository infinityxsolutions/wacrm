-- ============================================================
-- 118_facebook_leads_sync
--
-- Lead form ads that never reach the CRM. Meta sends a `leadgen`
-- webhook once; if fetching the lead failed (expired token, Meta
-- hiccup) or the webhook never arrived, the lead was lost for good.
-- Now:
--   * facebook_leads.fetch_error: a lead whose details could not be
--     fetched is still recorded, so it shows up and is completed later.
--   * facebook_leads_config.last_synced_at / last_sync_error: the
--     background check that pulls recent leads straight from the Page's
--     lead forms (and the Settings "Pull missed leads" button) records
--     when it last ran and why it failed, if it did.
--
-- Additive only. No new table, so no new grants or redeem_invitation
-- change: existing grants cover new columns.
-- ============================================================

ALTER TABLE facebook_leads ADD COLUMN IF NOT EXISTS fetch_error TEXT;

ALTER TABLE facebook_leads_config ADD COLUMN IF NOT EXISTS last_synced_at TIMESTAMPTZ;
ALTER TABLE facebook_leads_config ADD COLUMN IF NOT EXISTS last_sync_error TEXT;
