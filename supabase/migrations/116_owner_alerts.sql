-- ============================================================
-- 116_owner_alerts
--
-- Owner alerts on WhatsApp: the people who run a business (owner,
-- manager, front desk) get a WhatsApp message on their own phone for
-- each new lead, each lead who needs a person, each booking, and one
-- summary in the evening. Sent from the business's own WhatsApp number
-- with approved utility templates (owner_new_lead, owner_lead_attention,
-- owner_new_booking, owner_daily_summary).
--
--   * owner_alert_recipients — per account, up to 5 numbers. Each row
--                              picks which alerts it gets. Admins edit;
--                              every member can see the list.
--   * owner_alert_log        — one row per alert sent (or skipped) to
--                              one number. The unique (recipient_id,
--                              dedupe_key) index makes each alert go out
--                              once, even when Meta retries a webhook.
--                              Written only by the server.
--   * owner_alert_replies    — what an owner sends back on an alert: a
--                              tap on Booked / Call back / Not interested,
--                              a typed note, or a voice note (transcribed
--                              when a transcription key is set). One row
--                              per WhatsApp message (unique wa_message_id),
--                              so a retried webhook is saved once.
--   * contacts.owner_outcome — the owner's last word on a lead from those
--                              buttons, with when it was set.
--
-- Same rules as every tenant table: RLS by membership, explicit grants
-- (this project does not auto-grant), updated_at trigger, CHECK
-- constraints. Additive; never edits a shipped migration.
-- ============================================================

CREATE TABLE IF NOT EXISTS owner_alert_recipients (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id   UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name         TEXT NOT NULL DEFAULT '' CHECK (char_length(name) <= 60),
  -- Digits only, with country code (the form Meta wants), e.g. 919876543210.
  phone        TEXT NOT NULL CHECK (phone ~ '^[1-9][0-9]{7,14}$'),
  events       TEXT[] NOT NULL DEFAULT ARRAY['new_lead', 'needs_reply', 'booking', 'daily_summary']::TEXT[]
               CHECK (events <@ ARRAY['new_lead', 'needs_reply', 'booking', 'daily_summary']::TEXT[]),
  enabled      BOOLEAN NOT NULL DEFAULT TRUE,
  created_by   UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_owner_alert_recipients_phone
  ON owner_alert_recipients(account_id, phone);
CREATE INDEX IF NOT EXISTS idx_owner_alert_recipients_account
  ON owner_alert_recipients(account_id) WHERE enabled;

-- At most 5 numbers per business, so a typo can't fan out costs.
CREATE OR REPLACE FUNCTION public.enforce_owner_alert_recipient_limit()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF (SELECT COUNT(*) FROM owner_alert_recipients WHERE account_id = NEW.account_id) >= 5 THEN
    RAISE EXCEPTION 'A business can have at most 5 owner alert numbers'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION public.enforce_owner_alert_recipient_limit() OWNER TO postgres;

DROP TRIGGER IF EXISTS owner_alert_recipient_limit ON owner_alert_recipients;
CREATE TRIGGER owner_alert_recipient_limit
  BEFORE INSERT ON owner_alert_recipients
  FOR EACH ROW EXECUTE FUNCTION public.enforce_owner_alert_recipient_limit();

CREATE TABLE IF NOT EXISTS owner_alert_log (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  recipient_id    UUID NOT NULL REFERENCES owner_alert_recipients(id) ON DELETE CASCADE,
  event           TEXT NOT NULL CHECK (event IN ('new_lead', 'needs_reply', 'booking', 'daily_summary', 'test')),
  dedupe_key      TEXT NOT NULL CHECK (char_length(dedupe_key) BETWEEN 1 AND 200),
  contact_id      UUID REFERENCES contacts(id) ON DELETE SET NULL,
  status          TEXT NOT NULL DEFAULT 'sending' CHECK (status IN ('sending', 'sent', 'failed', 'skipped')),
  detail          TEXT NOT NULL DEFAULT '' CHECK (char_length(detail) <= 300),
  wa_message_id   TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_owner_alert_log_once
  ON owner_alert_log(recipient_id, dedupe_key);
CREATE INDEX IF NOT EXISTS idx_owner_alert_log_account
  ON owner_alert_log(account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS owner_alert_replies (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  recipient_id    UUID REFERENCES owner_alert_recipients(id) ON DELETE SET NULL,
  alert_log_id    UUID REFERENCES owner_alert_log(id) ON DELETE SET NULL,
  contact_id      UUID REFERENCES contacts(id) ON DELETE SET NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('button', 'text', 'voice', 'other')),
  outcome         TEXT CHECK (outcome IS NULL OR outcome IN ('booked', 'call_back', 'not_interested')),
  body            TEXT NOT NULL DEFAULT '' CHECK (char_length(body) <= 4000),
  wa_message_id   TEXT NOT NULL CHECK (char_length(wa_message_id) BETWEEN 1 AND 200),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_owner_alert_replies_message
  ON owner_alert_replies(account_id, wa_message_id);
CREATE INDEX IF NOT EXISTS idx_owner_alert_replies_account
  ON owner_alert_replies(account_id, created_at DESC);

ALTER TABLE contacts ADD COLUMN IF NOT EXISTS owner_outcome TEXT;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS owner_outcome_at TIMESTAMPTZ;
ALTER TABLE contacts DROP CONSTRAINT IF EXISTS contacts_owner_outcome_check;
ALTER TABLE contacts ADD CONSTRAINT contacts_owner_outcome_check
  CHECK (owner_outcome IS NULL OR owner_outcome IN ('booked', 'call_back', 'not_interested'));

ALTER TABLE owner_alert_recipients ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS owner_alert_recipients_select ON owner_alert_recipients;
CREATE POLICY owner_alert_recipients_select ON owner_alert_recipients
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));
DROP POLICY IF EXISTS owner_alert_recipients_insert ON owner_alert_recipients;
CREATE POLICY owner_alert_recipients_insert ON owner_alert_recipients
  FOR INSERT TO authenticated WITH CHECK (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS owner_alert_recipients_update ON owner_alert_recipients;
CREATE POLICY owner_alert_recipients_update ON owner_alert_recipients
  FOR UPDATE TO authenticated
  USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS owner_alert_recipients_delete ON owner_alert_recipients;
CREATE POLICY owner_alert_recipients_delete ON owner_alert_recipients
  FOR DELETE TO authenticated USING (is_account_member(account_id, 'admin'));

ALTER TABLE owner_alert_log ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS owner_alert_log_select ON owner_alert_log;
CREATE POLICY owner_alert_log_select ON owner_alert_log
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));

ALTER TABLE owner_alert_replies ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS owner_alert_replies_select ON owner_alert_replies;
CREATE POLICY owner_alert_replies_select ON owner_alert_replies
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));

DROP TRIGGER IF EXISTS owner_alert_recipients_updated_at ON owner_alert_recipients;
CREATE TRIGGER owner_alert_recipients_updated_at
  BEFORE UPDATE ON owner_alert_recipients
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

GRANT SELECT, INSERT, UPDATE, DELETE ON owner_alert_recipients TO authenticated;
GRANT SELECT ON owner_alert_log TO authenticated;
GRANT ALL ON owner_alert_recipients TO service_role;
GRANT ALL ON owner_alert_log TO service_role;
GRANT SELECT ON owner_alert_replies TO authenticated;
GRANT ALL ON owner_alert_replies TO service_role;
