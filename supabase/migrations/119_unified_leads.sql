-- ============================================================
-- 119_unified_leads
--
-- One leads list for every channel, with the campaign that paid for
-- each lead.
--
--   * contacts gains the campaign, ad set and ad names for the ad the
--     person came from (115 kept only the ad id and headline), plus the
--     lead form they filled in. campaign_checked_at records the last
--     time we asked Meta, so an unanswered ad is retried once a day and
--     not on every run.
--   * facebook_leads_config.ads_token_encrypted keeps the token the
--     owner pasted. Saving the Page swaps it for the Page's own token,
--     which receives leads but is not told campaign names.
--   * facebook_leads.attribution_checked_at: same daily retry, for form
--     leads that arrived without their ad.
--   * lead_list() and lead_summary() read contacts plus Instagram and
--     Messenger chats that have no contact yet.
--   * funnel_report() and lost_leads() use the same channel and campaign,
--     so both pages agree.
--
-- Functions are SECURITY INVOKER: row-level security limits every caller
-- to their own account. Columns only, no new table, so no new table
-- GRANTs and no redeem_invitation change.
-- ============================================================

ALTER TABLE contacts
  ADD COLUMN IF NOT EXISTS campaign_id         TEXT,
  ADD COLUMN IF NOT EXISTS campaign_name       TEXT,
  ADD COLUMN IF NOT EXISTS adset_name          TEXT,
  ADD COLUMN IF NOT EXISTS ad_name             TEXT,
  ADD COLUMN IF NOT EXISTS lead_form_id        TEXT,
  ADD COLUMN IF NOT EXISTS campaign_checked_at TIMESTAMPTZ;

ALTER TABLE facebook_leads ADD COLUMN IF NOT EXISTS attribution_checked_at TIMESTAMPTZ;
ALTER TABLE facebook_leads_config ADD COLUMN IF NOT EXISTS ads_token_encrypted TEXT;

-- The cron looks for exactly these rows.
CREATE INDEX IF NOT EXISTS idx_contacts_campaign_missing
  ON contacts(campaign_checked_at) WHERE ad_id IS NOT NULL AND campaign_name IS NULL;
CREATE INDEX IF NOT EXISTS idx_facebook_leads_attribution_missing
  ON facebook_leads(attribution_checked_at) WHERE ad_id IS NULL AND form_id IS NOT NULL;

-- Back-fill what we already know: first from the person's own form lead...
UPDATE contacts c
   SET lead_form_id  = COALESCE(c.lead_form_id, f.form_id),
       ad_id         = COALESCE(c.ad_id, f.ad_id),
       campaign_id   = CASE WHEN c.ad_id IS NULL OR c.ad_id = f.ad_id THEN f.campaign_id END,
       campaign_name = CASE WHEN c.ad_id IS NULL OR c.ad_id = f.ad_id THEN f.campaign_name END,
       adset_name    = CASE WHEN c.ad_id IS NULL OR c.ad_id = f.ad_id THEN f.adset_name END,
       ad_name       = CASE WHEN c.ad_id IS NULL OR c.ad_id = f.ad_id THEN f.ad_name END
  FROM (
    SELECT DISTINCT ON (contact_id) contact_id, account_id, form_id, ad_id, campaign_id, campaign_name, adset_name, ad_name
      FROM facebook_leads
     WHERE contact_id IS NOT NULL
     ORDER BY contact_id, (campaign_name IS NULL), created_at DESC
  ) f
 WHERE f.contact_id = c.id AND f.account_id = c.account_id AND c.campaign_name IS NULL;

-- ...then from any other lead of the same account that came through the same ad.
UPDATE contacts c
   SET campaign_id = f.campaign_id, campaign_name = f.campaign_name, adset_name = f.adset_name, ad_name = f.ad_name
  FROM (
    SELECT DISTINCT ON (account_id, ad_id) account_id, ad_id, campaign_id, campaign_name, adset_name, ad_name
      FROM facebook_leads
     WHERE ad_id IS NOT NULL AND campaign_name IS NOT NULL
     ORDER BY account_id, ad_id, created_at DESC
  ) f
 WHERE f.account_id = c.account_id AND f.ad_id = c.ad_id AND c.campaign_name IS NULL;

-- The channel a lead is shown under. A WhatsApp chat that started from an ad is
-- its own channel. A known offer without an ad id also counts: before 115 the ad
-- id was dropped.
CREATE OR REPLACE FUNCTION lead_channel(p_source TEXT, p_ad_id TEXT, p_ad_headline TEXT)
RETURNS TEXT
LANGUAGE sql IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN COALESCE(NULLIF(btrim(p_source), ''), 'whatsapp') = 'whatsapp'
         AND (p_ad_id IS NOT NULL OR p_ad_headline IS NOT NULL) THEN 'whatsapp_ad'
    ELSE COALESCE(NULLIF(btrim(p_source), ''), 'unknown')
  END;
$$;

-- Every lead of an account in [p_since, p_until), one row each.
CREATE OR REPLACE FUNCTION lead_rows(p_account_id UUID, p_since TIMESTAMPTZ, p_until TIMESTAMPTZ)
RETURNS TABLE (
  kind            TEXT,
  id              UUID,
  conversation_id UUID,
  name            TEXT,
  phone           TEXT,
  channel         TEXT,
  campaign        TEXT,
  adset_name      TEXT,
  ad_name         TEXT,
  ad_id           TEXT,
  offer           TEXT,
  created_at      TIMESTAMPTZ,
  last_message_at TIMESTAMPTZ,
  stage           TEXT,
  won_value       NUMERIC
)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = public
AS $$
  SELECT
    'contact'::TEXT,
    c.id,
    v.id,
    c.name,
    c.phone,
    lead_channel(c.source, c.ad_id, c.ad_headline),
    COALESCE(NULLIF(btrim(c.campaign_name), ''), NULLIF(btrim(f.campaign_name), ''), i.automation_name, w.campaign),
    COALESCE(c.adset_name, f.adset_name),
    COALESCE(c.ad_name, f.ad_name),
    COALESCE(c.ad_id, f.ad_id),
    c.ad_headline,
    c.created_at,
    v.last_message_at,
    CASE
      WHEN EXISTS (SELECT 1 FROM deals d WHERE d.contact_id = c.id AND d.status = 'won') THEN 'won'
      WHEN EXISTS (SELECT 1 FROM appointments a WHERE a.contact_id = c.id AND a.status <> 'cancelled') THEN 'booked'
      WHEN EXISTS (SELECT 1 FROM lead_qualification q WHERE q.contact_id = c.id AND q.status IN ('qualified', 'ready')) THEN 'qualified'
      ELSE 'new'
    END,
    COALESCE((SELECT SUM(d.value) FROM deals d WHERE d.contact_id = c.id AND d.status = 'won'), 0)
  FROM contacts c
  LEFT JOIN LATERAL (
    SELECT cv.id, cv.last_message_at FROM conversations cv
     WHERE cv.contact_id = c.id
     ORDER BY cv.last_message_at DESC NULLS LAST, cv.created_at DESC LIMIT 1
  ) v ON TRUE
  LEFT JOIN LATERAL (
    SELECT fl.campaign_name, fl.adset_name, fl.ad_name, fl.ad_id FROM facebook_leads fl
     WHERE fl.contact_id = c.id ORDER BY fl.created_at LIMIT 1
  ) f ON TRUE
  LEFT JOIN LATERAL (
    SELECT a.name AS automation_name FROM instagram_leads il
      JOIN instagram_automations a ON a.id = il.automation_id
     WHERE il.contact_id = c.id ORDER BY il.captured_at LIMIT 1
  ) i ON TRUE
  LEFT JOIN LATERAL (
    SELECT lc.campaign FROM lead_captures lc
     WHERE lc.contact_id = c.id AND lc.campaign IS NOT NULL ORDER BY lc.created_at LIMIT 1
  ) w ON TRUE
  WHERE c.account_id = p_account_id AND c.created_at >= p_since AND c.created_at < p_until

  UNION ALL
  -- Instagram chats from people who have not become a contact yet.
  SELECT 'instagram', ic.id, ic.id, ic.sender_username, NULL, 'instagram', NULL, NULL, NULL, NULL, NULL,
         ic.created_at, ic.last_message_at, 'new', 0
    FROM instagram_conversations ic
   WHERE ic.account_id = p_account_id AND ic.created_at >= p_since AND ic.created_at < p_until
     AND NOT EXISTS (SELECT 1 FROM instagram_leads il WHERE il.conversation_id = ic.id AND il.contact_id IS NOT NULL)

  UNION ALL
  -- The same for Messenger.
  SELECT 'messenger', mc.id, mc.id, mc.sender_name, NULL, 'facebook_messenger', NULL, NULL, NULL, NULL, NULL,
         mc.created_at, mc.last_message_at, 'new', 0
    FROM messenger_conversations mc
   WHERE mc.account_id = p_account_id AND mc.created_at >= p_since AND mc.created_at < p_until
     AND mc.contact_id IS NULL;
$$;

-- One page of leads, newest first. A NULL filter means "any"; an empty campaign
-- means "campaign not known". total is the count before paging.
CREATE OR REPLACE FUNCTION lead_list(
  p_account_id UUID,
  p_since      TIMESTAMPTZ,
  p_until      TIMESTAMPTZ,
  p_channel    TEXT DEFAULT NULL,
  p_campaign   TEXT DEFAULT NULL,
  p_tag_id     UUID DEFAULT NULL,
  p_search     TEXT DEFAULT NULL,
  p_limit      INTEGER DEFAULT 50,
  p_offset     INTEGER DEFAULT 0
)
RETURNS TABLE (
  kind TEXT, id UUID, conversation_id UUID, name TEXT, phone TEXT, channel TEXT, campaign TEXT,
  adset_name TEXT, ad_name TEXT, ad_id TEXT, offer TEXT, created_at TIMESTAMPTZ,
  last_message_at TIMESTAMPTZ, stage TEXT, tags JSONB, total BIGINT
)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = public
AS $$
  WITH page AS (
    SELECT l.*, COUNT(*) OVER () AS total
      FROM lead_rows(p_account_id, p_since, p_until) l
     WHERE (p_channel IS NULL OR l.channel = p_channel)
       AND (p_campaign IS NULL OR COALESCE(l.campaign, '') = p_campaign)
       AND (p_tag_id IS NULL OR (l.kind = 'contact' AND EXISTS (
             SELECT 1 FROM contact_tags ct WHERE ct.contact_id = l.id AND ct.tag_id = p_tag_id)))
       AND (p_search IS NULL
            OR position(lower(p_search) IN lower(COALESCE(l.name, ''))) > 0
            OR position(lower(p_search) IN lower(COALESCE(l.phone, ''))) > 0)
     ORDER BY l.created_at DESC, l.id
     LIMIT LEAST(GREATEST(p_limit, 1), 200) OFFSET GREATEST(p_offset, 0)
  )
  SELECT p.kind, p.id, p.conversation_id, p.name, p.phone, p.channel, p.campaign, p.adset_name, p.ad_name,
         p.ad_id, p.offer, p.created_at, p.last_message_at, p.stage,
         COALESCE((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'color', t.color) ORDER BY t.name)
                     FROM contact_tags ct JOIN tags t ON t.id = ct.tag_id
                    WHERE p.kind = 'contact' AND ct.contact_id = p.id), '[]'::jsonb),
         p.total
    FROM page p
   ORDER BY p.created_at DESC, p.id;
$$;

-- Counts per channel and campaign. Nested like funnel_report: won counts as
-- booked, booked counts as qualified.
CREATE OR REPLACE FUNCTION lead_summary(p_account_id UUID, p_since TIMESTAMPTZ, p_until TIMESTAMPTZ)
RETURNS TABLE (channel TEXT, campaign TEXT, leads INTEGER, qualified INTEGER, booked INTEGER, won INTEGER, won_value NUMERIC)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = public
AS $$
  SELECT l.channel, l.campaign, COUNT(*)::INTEGER,
         COUNT(*) FILTER (WHERE l.stage IN ('qualified', 'booked', 'won'))::INTEGER,
         COUNT(*) FILTER (WHERE l.stage IN ('booked', 'won'))::INTEGER,
         COUNT(*) FILTER (WHERE l.stage = 'won')::INTEGER,
         COALESCE(SUM(l.won_value), 0)
    FROM lead_rows(p_account_id, p_since, p_until) l
   GROUP BY 1, 2
   ORDER BY 3 DESC, 1, 2;
$$;

-- Same two reports as 095, now with the shared channel and the contact's own campaign.
-- One row per (source, campaign) for contacts created in [p_since, p_until).
-- The funnel is nested on purpose: a won contact counts as booked and
-- qualified, and a booked contact counts as qualified, so each step is
-- never larger than the one before it.
CREATE OR REPLACE FUNCTION funnel_report(
  p_account_id UUID,
  p_since      TIMESTAMPTZ,
  p_until      TIMESTAMPTZ
)
RETURNS TABLE (
  source     TEXT,
  campaign   TEXT,
  leads      INTEGER,
  qualified  INTEGER,
  booked     INTEGER,
  won        INTEGER,
  won_value  NUMERIC,
  open_value NUMERIC
)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = public
AS $$
  WITH base AS (
    SELECT
      c.id,
      lead_channel(c.source, c.ad_id, c.ad_headline) AS src,
      COALESCE(
        NULLIF(btrim(c.campaign_name), ''),
        NULLIF(btrim(f.campaign_name), ''),
        i.automation_name,
        w.campaign
      ) AS camp,
      EXISTS (SELECT 1 FROM lead_qualification q
               WHERE q.contact_id = c.id AND q.status IN ('qualified', 'ready')) AS is_q,
      EXISTS (SELECT 1 FROM appointments a
               WHERE a.contact_id = c.id AND a.status <> 'cancelled') AS is_b,
      EXISTS (SELECT 1 FROM deals d
               WHERE d.contact_id = c.id AND d.status = 'won') AS is_w,
      COALESCE((SELECT SUM(d.value) FROM deals d
                 WHERE d.contact_id = c.id AND d.status = 'won'), 0) AS wv,
      COALESCE((SELECT SUM(d.value) FROM deals d
                 WHERE d.contact_id = c.id AND d.status = 'open'), 0) AS ov
    FROM contacts c
    LEFT JOIN LATERAL (
      SELECT fl.campaign_name, fl.ad_id
        FROM facebook_leads fl
       WHERE fl.contact_id = c.id
       ORDER BY fl.created_at
       LIMIT 1
    ) f ON TRUE
    LEFT JOIN LATERAL (
      SELECT a.name AS automation_name
        FROM instagram_leads il
        JOIN instagram_automations a ON a.id = il.automation_id
       WHERE il.contact_id = c.id
       ORDER BY il.captured_at
       LIMIT 1
    ) i ON TRUE
    LEFT JOIN LATERAL (
      SELECT lc.campaign
        FROM lead_captures lc
       WHERE lc.contact_id = c.id AND lc.campaign IS NOT NULL
       ORDER BY lc.created_at
       LIMIT 1
    ) w ON TRUE
    WHERE c.account_id = p_account_id
      AND c.created_at >= p_since
      AND c.created_at <  p_until
  )
  SELECT
    src,
    camp,
    COUNT(*)::INTEGER,
    COUNT(*) FILTER (WHERE is_q OR is_b OR is_w)::INTEGER,
    COUNT(*) FILTER (WHERE is_b OR is_w)::INTEGER,
    COUNT(*) FILTER (WHERE is_w)::INTEGER,
    COALESCE(SUM(wv), 0),
    COALESCE(SUM(ov), 0)
  FROM base
  GROUP BY src, camp
  ORDER BY COUNT(*) DESC, src, camp;
$$;

-- Leads that went cold: created at least p_min_age_hours ago, with no
-- booking and no won deal. Best prospects first (qualification score,
-- then newest), so the owner knows who to call.
CREATE OR REPLACE FUNCTION lost_leads(
  p_account_id    UUID,
  p_since         TIMESTAMPTZ,
  p_until         TIMESTAMPTZ,
  p_min_age_hours INTEGER,
  p_limit         INTEGER
)
RETURNS TABLE (
  contact_id      UUID,
  name            TEXT,
  phone           TEXT,
  source          TEXT,
  campaign        TEXT,
  created_at      TIMESTAMPTZ,
  score           INTEGER,
  qualification   TEXT,
  deal_lost       BOOLEAN,
  opted_out       BOOLEAN,
  conversation_id UUID
)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = public
AS $$
  SELECT
    c.id,
    c.name,
    c.phone,
    lead_channel(c.source, c.ad_id, c.ad_headline),
    COALESCE(
      NULLIF(btrim(c.campaign_name), ''),
        NULLIF(btrim(f.campaign_name), ''),
      i.automation_name,
      w.campaign
    ),
    c.created_at,
    COALESCE(q.score, 0),
    COALESCE(q.status, 'new'),
    EXISTS (SELECT 1 FROM deals d WHERE d.contact_id = c.id AND d.status = 'lost'),
    COALESCE((SELECT bool_or(nc.opted_out) FROM nurture_contacts nc WHERE nc.contact_id = c.id), FALSE),
    (SELECT v.id FROM conversations v WHERE v.contact_id = c.id
      ORDER BY v.last_message_at DESC NULLS LAST, v.created_at DESC LIMIT 1)
  FROM contacts c
  LEFT JOIN lead_qualification q ON q.contact_id = c.id
  LEFT JOIN LATERAL (
    SELECT fl.campaign_name, fl.ad_id
      FROM facebook_leads fl
     WHERE fl.contact_id = c.id
     ORDER BY fl.created_at
     LIMIT 1
  ) f ON TRUE
  LEFT JOIN LATERAL (
    SELECT a.name AS automation_name
      FROM instagram_leads il
      JOIN instagram_automations a ON a.id = il.automation_id
     WHERE il.contact_id = c.id
     ORDER BY il.captured_at
     LIMIT 1
  ) i ON TRUE
  LEFT JOIN LATERAL (
    SELECT lc.campaign
      FROM lead_captures lc
     WHERE lc.contact_id = c.id AND lc.campaign IS NOT NULL
     ORDER BY lc.created_at
     LIMIT 1
  ) w ON TRUE
  WHERE c.account_id = p_account_id
    AND c.created_at >= p_since
    AND c.created_at <  p_until
    AND c.created_at <= NOW() - make_interval(hours => GREATEST(p_min_age_hours, 0))
    AND NOT EXISTS (SELECT 1 FROM appointments a
                     WHERE a.contact_id = c.id AND a.status <> 'cancelled')
    AND NOT EXISTS (SELECT 1 FROM deals d
                     WHERE d.contact_id = c.id AND d.status = 'won')
  ORDER BY COALESCE(q.score, 0) DESC, c.created_at DESC
  LIMIT LEAST(GREATEST(p_limit, 1), 200);
$$;

REVOKE ALL ON FUNCTION funnel_report(UUID, TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION lost_leads(UUID, TIMESTAMPTZ, TIMESTAMPTZ, INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION funnel_report(UUID, TIMESTAMPTZ, TIMESTAMPTZ) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION lost_leads(UUID, TIMESTAMPTZ, TIMESTAMPTZ, INTEGER, INTEGER) TO authenticated, service_role;
REVOKE ALL ON FUNCTION lead_channel(TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION lead_channel(TEXT, TEXT, TEXT) TO authenticated, service_role;
REVOKE ALL ON FUNCTION lead_rows(UUID, TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION lead_rows(UUID, TIMESTAMPTZ, TIMESTAMPTZ) TO authenticated, service_role;
REVOKE ALL ON FUNCTION lead_list(UUID, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, TEXT, UUID, TEXT, INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION lead_list(UUID, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, TEXT, UUID, TEXT, INTEGER, INTEGER) TO authenticated, service_role;
REVOKE ALL ON FUNCTION lead_summary(UUID, TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION lead_summary(UUID, TIMESTAMPTZ, TIMESTAMPTZ) TO authenticated, service_role;
