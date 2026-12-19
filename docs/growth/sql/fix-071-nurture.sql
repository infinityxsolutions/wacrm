-- Fix: create the nurture tables that migration 071 never created on production.
-- Safe to run more than once. Does NOT touch redeem_invitation.

CREATE TABLE IF NOT EXISTS nurture_contacts (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id              UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    channel                 TEXT NOT NULL CHECK (channel IN ('whatsapp', 'instagram')),
    conversation_id         UUID NOT NULL,
    contact_id              UUID REFERENCES contacts(id) ON DELETE SET NULL,
    stage                   TEXT NOT NULL DEFAULT 'cold' CHECK (stage IN ('cold', 'lead')),
    last_inbound_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_nudge_at           TIMESTAMPTZ,
    nudges_sent             INTEGER NOT NULL DEFAULT 0 CHECK (nudges_sent >= 0),
    last_nudge_kind         TEXT CHECK (last_nudge_kind IS NULL OR last_nudge_kind IN ('soft_check_in', 'value_content', 'offer', 'final_call')),
    engaged_since_last_nudge BOOLEAN NOT NULL DEFAULT FALSE,
    opted_out               BOOLEAN NOT NULL DEFAULT FALSE,
    opted_out_at            TIMESTAMPTZ,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (channel, conversation_id)
  );
CREATE INDEX IF NOT EXISTS idx_nurture_contacts_account ON nurture_contacts(account_id, stage);
CREATE INDEX IF NOT EXISTS idx_nurture_contacts_due ON nurture_contacts(account_id, opted_out, last_inbound_at)
  WHERE opted_out = FALSE;

CREATE TABLE IF NOT EXISTS nurture_sends (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id        UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    nurture_contact_id UUID NOT NULL REFERENCES nurture_contacts(id) ON DELETE CASCADE,
    kind              TEXT NOT NULL CHECK (kind IN ('soft_check_in', 'value_content', 'offer', 'final_call')),
    message            TEXT NOT NULL CHECK (char_length(message) <= 2000),
    sent_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
CREATE INDEX IF NOT EXISTS idx_nurture_sends_contact ON nurture_sends(nurture_contact_id, sent_at DESC);

ALTER TABLE nurture_contacts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS nurture_contacts_select ON nurture_contacts;
CREATE POLICY nurture_contacts_select ON nurture_contacts
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));
DROP POLICY IF EXISTS nurture_contacts_update ON nurture_contacts;
CREATE POLICY nurture_contacts_update ON nurture_contacts
  FOR UPDATE TO authenticated
  USING (is_account_member(account_id, 'agent')) WITH CHECK (is_account_member(account_id, 'agent'));
DROP POLICY IF EXISTS saas_writable_update ON nurture_contacts;
CREATE POLICY saas_writable_update ON nurture_contacts AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.account_is_writable(account_id)) WITH CHECK (public.account_is_writable(account_id));

REVOKE ALL ON nurture_contacts FROM authenticated;
GRANT SELECT ON nurture_contacts TO authenticated;
GRANT UPDATE (opted_out, opted_out_at) ON nurture_contacts TO authenticated;
GRANT ALL ON nurture_contacts TO service_role;

DROP TRIGGER IF EXISTS update_nurture_contacts_updated_at ON nurture_contacts;
CREATE TRIGGER update_nurture_contacts_updated_at
  BEFORE UPDATE ON nurture_contacts FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE nurture_sends ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS nurture_sends_select ON nurture_sends;
CREATE POLICY nurture_sends_select ON nurture_sends
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));
REVOKE ALL ON nurture_sends FROM authenticated;
GRANT SELECT ON nurture_sends TO authenticated;
GRANT ALL ON nurture_sends TO service_role;

ALTER TABLE ai_configs
  ADD COLUMN IF NOT EXISTS nurture_enabled BOOLEAN NOT NULL DEFAULT TRUE;

ALTER TABLE instagram_ai_settings
  ADD COLUMN IF NOT EXISTS nurture_enabled BOOLEAN NOT NULL DEFAULT TRUE;
