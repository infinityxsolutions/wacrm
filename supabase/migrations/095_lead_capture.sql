-- ============================================================
-- 095_lead_capture
--
-- Lead capture from a business's own website and from Google Ads lead
-- forms.
--
--   * lead_capture_config: one row per account. A public key for the
--     website form endpoint (it sits in the page, so it is not secret),
--     a separate secret key Google sends with every lead, an optional
--     list of allowed website origins, and the default country code
--     used for phone numbers typed without one.
--   * lead_captures: one row per lead received, for the owner's record
--     and for campaign attribution. Google's lead id is unique per
--     account, so Google retrying a delivery never creates a duplicate.
--   * funnel_report() and lost_leads() now also read the campaign off a
--     captured lead (UTM campaign for the website, Google campaign id).
--
-- Both tables are written by the server with the service role; only
-- account admins can read the keys.
-- ============================================================

CREATE TABLE IF NOT EXISTS lead_capture_config (
  account_id           UUID PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  enabled              BOOLEAN NOT NULL DEFAULT FALSE,
  public_key           TEXT NOT NULL UNIQUE CHECK (char_length(public_key) BETWEEN 16 AND 64),
  google_key           TEXT NOT NULL CHECK (char_length(google_key) BETWEEN 16 AND 128),
  allowed_origins      TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(allowed_origins) <= 10),
  default_country_code TEXT NOT NULL DEFAULT '91' CHECK (default_country_code ~ '^[1-9][0-9]{0,2}$'),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE lead_capture_config ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS lead_capture_config_admin ON lead_capture_config;
CREATE POLICY lead_capture_config_admin ON lead_capture_config
  FOR ALL TO authenticated
  USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));
GRANT SELECT, INSERT, UPDATE ON lead_capture_config TO authenticated;
GRANT ALL ON lead_capture_config TO service_role;

DROP TRIGGER IF EXISTS lead_capture_config_updated_at ON lead_capture_config;
CREATE TRIGGER lead_capture_config_updated_at
  BEFORE UPDATE ON lead_capture_config
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TABLE IF NOT EXISTS lead_captures (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  contact_id  UUID REFERENCES contacts(id) ON DELETE SET NULL,
  channel     TEXT NOT NULL CHECK (channel IN ('website', 'google')),
  external_id TEXT CHECK (external_id IS NULL OR char_length(external_id) BETWEEN 1 AND 200),
  name        TEXT CHECK (name IS NULL OR char_length(name) <= 200),
  phone       TEXT CHECK (phone IS NULL OR char_length(phone) <= 32),
  email       TEXT CHECK (email IS NULL OR char_length(email) <= 320),
  campaign    TEXT CHECK (campaign IS NULL OR char_length(campaign) <= 300),
  details     JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(details) = 'object'),
  is_test     BOOLEAN NOT NULL DEFAULT FALSE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_lead_captures_external
  ON lead_captures(account_id, channel, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_lead_captures_account_created
  ON lead_captures(account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_lead_captures_contact
  ON lead_captures(contact_id) WHERE contact_id IS NOT NULL;

ALTER TABLE lead_captures ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS lead_captures_select ON lead_captures;
CREATE POLICY lead_captures_select ON lead_captures
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));
GRANT SELECT ON lead_captures TO authenticated;
GRANT ALL ON lead_captures TO service_role;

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
    COALESCE(NULLIF(btrim(c.source), ''), 'unknown'),
    COALESCE(
      NULLIF(btrim(f.campaign_name), ''),
      CASE WHEN f.ad_id IS NOT NULL THEN 'Ad ' || f.ad_id END,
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
