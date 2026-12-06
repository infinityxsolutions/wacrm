-- ============================================================
-- 077_facebook_lead_ads
--
-- Facebook/Instagram Lead Ads integration: a customer fills in a Meta
-- "Instant Form" on a lead-gen ad -> Meta's `leadgen` webhook fires on
-- the connected Facebook Page -> we fetch the full lead (name,
-- phone, etc.) via the Graph API and create a contact, same as any
-- other inbound channel. From there the existing automation engine
-- (new_contact_created trigger) takes over exactly like a manually
-- added or CSV-imported contact already does — no separate "lead ads"
-- automation logic needed.
--
--   * facebook_leads_config — one row per account: the connected Page
--                             id and a long-lived Page Access Token
--                             (encrypted at rest, same helper as
--                             whatsapp_config/plivo_config).
--   * facebook_leads        — one row per captured lead, for the
--                             "where did this contact come from" trail
--                             and so a retried webhook delivery is a
--                             no-op (unique on leadgen_id).
--
-- Same rules as every tenant table: RLS by account membership; SaaS
-- read-only mode (062) applies to signed-in writes; webhook writes use
-- the service role. Additive only.
-- ============================================================

-- Free-text provenance on contacts ("facebook_lead_ad", "csv_import",
-- "manual", etc.) — no CHECK constraint so new sources never need a
-- migration of their own. Nullable/no default: existing contacts and
-- every other creation path are unaffected.
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS source TEXT;

CREATE TABLE IF NOT EXISTS facebook_leads_config (
  id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id                UUID NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
  -- Facebook Page id — not a secret, shown in the Page's own URL.
  page_id                   TEXT NOT NULL,
  -- AES-256-GCM encrypted, same format/helper as every other provider
  -- token in this app. A long-lived Page Access Token with the
  -- `leads_retrieval` permission (requires Meta App Review).
  page_access_token_encrypted TEXT NOT NULL,
  is_active                 BOOLEAN NOT NULL DEFAULT TRUE,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE facebook_leads_config ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS facebook_leads_config_select ON facebook_leads_config;
CREATE POLICY facebook_leads_config_select ON facebook_leads_config
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));
DROP POLICY IF EXISTS facebook_leads_config_insert ON facebook_leads_config;
CREATE POLICY facebook_leads_config_insert ON facebook_leads_config
  FOR INSERT TO authenticated WITH CHECK (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS facebook_leads_config_update ON facebook_leads_config;
CREATE POLICY facebook_leads_config_update ON facebook_leads_config
  FOR UPDATE TO authenticated
  USING (is_account_member(account_id, 'admin')) WITH CHECK (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS facebook_leads_config_delete ON facebook_leads_config;
CREATE POLICY facebook_leads_config_delete ON facebook_leads_config
  FOR DELETE TO authenticated USING (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS saas_writable_insert ON facebook_leads_config;
CREATE POLICY saas_writable_insert ON facebook_leads_config
  AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (public.account_is_writable(account_id));
DROP POLICY IF EXISTS saas_writable_update ON facebook_leads_config;
CREATE POLICY saas_writable_update ON facebook_leads_config
  AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.account_is_writable(account_id)) WITH CHECK (public.account_is_writable(account_id));

GRANT SELECT, INSERT, UPDATE, DELETE ON facebook_leads_config TO authenticated;
GRANT ALL ON facebook_leads_config TO service_role;

DROP TRIGGER IF EXISTS update_facebook_leads_config_updated_at ON facebook_leads_config;
CREATE TRIGGER update_facebook_leads_config_updated_at
  BEFORE UPDATE ON facebook_leads_config FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TABLE IF NOT EXISTS facebook_leads (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  contact_id      UUID REFERENCES contacts(id) ON DELETE SET NULL,
  leadgen_id      TEXT NOT NULL,
  form_id         TEXT,
  ad_id           TEXT,
  page_id         TEXT,
  -- Raw field_data from the Graph API lead-retrieval call (name/email/
  -- phone/custom questions) — kept verbatim as a trail even though the
  -- common fields are also lifted onto the new contact.
  field_data      JSONB,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_facebook_leads_leadgen_id ON facebook_leads(leadgen_id);
CREATE INDEX IF NOT EXISTS idx_facebook_leads_account_created
  ON facebook_leads(account_id, created_at DESC);

ALTER TABLE facebook_leads ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS facebook_leads_select ON facebook_leads;
CREATE POLICY facebook_leads_select ON facebook_leads
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));

GRANT SELECT ON facebook_leads TO authenticated;
GRANT ALL ON facebook_leads TO service_role;
