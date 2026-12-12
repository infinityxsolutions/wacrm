-- ============================================================
-- 094_funnel_analytics
--
-- Powers the sales funnel report: leads -> qualified -> booked -> won,
-- split by source and campaign, plus a list of leads that never
-- converted.
--
--   * facebook_leads gains the campaign, ad set and ad names Meta
--     returns with a lead, so results can be grouped by campaign.
--   * Instagram contacts get source = 'instagram' (they had none);
--     existing ones are back-filled from instagram_leads.
--   * funnel_report() and lost_leads() do the counting in SQL so the
--     report stays fast and exact however many contacts there are.
--
-- Both functions are SECURITY INVOKER: they run with the caller's
-- row-level security, so a user only ever counts their own account's
-- rows, whatever account id they pass in.
-- ============================================================

ALTER TABLE facebook_leads
  ADD COLUMN IF NOT EXISTS campaign_id   TEXT,
  ADD COLUMN IF NOT EXISTS campaign_name TEXT CHECK (campaign_name IS NULL OR char_length(campaign_name) <= 300),
  ADD COLUMN IF NOT EXISTS adset_name    TEXT CHECK (adset_name IS NULL OR char_length(adset_name) <= 300),
  ADD COLUMN IF NOT EXISTS ad_name       TEXT CHECK (ad_name IS NULL OR char_length(ad_name) <= 300),
  ADD COLUMN IF NOT EXISTS platform      TEXT CHECK (platform IS NULL OR char_length(platform) <= 40);

-- Contacts captured from an Instagram conversation had no source.
UPDATE contacts c
   SET source = 'instagram'
 WHERE c.source IS NULL
   AND EXISTS (SELECT 1 FROM instagram_leads l WHERE l.contact_id = c.id);

CREATE INDEX IF NOT EXISTS idx_contacts_account_created
  ON contacts(account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_deals_contact
  ON deals(contact_id);
CREATE INDEX IF NOT EXISTS idx_facebook_leads_contact
  ON facebook_leads(contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_instagram_leads_contact
  ON instagram_leads(contact_id) WHERE contact_id IS NOT NULL;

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
      COALESCE(NULLIF(btrim(c.source), ''), 'unknown') AS src,
      COALESCE(
        NULLIF(btrim(f.campaign_name), ''),
        CASE WHEN f.ad_id IS NOT NULL THEN 'Ad ' || f.ad_id END,
        i.automation_name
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
    COALESCE(NULLIF(btrim(c.source), ''), 'unknown'),
    COALESCE(
      NULLIF(btrim(f.campaign_name), ''),
      CASE WHEN f.ad_id IS NOT NULL THEN 'Ad ' || f.ad_id END,
      i.automation_name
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
