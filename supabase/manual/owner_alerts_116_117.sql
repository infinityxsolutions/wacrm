-- GrowthXAi owner alerts: database update (migrations 116 and 117), for the Supabase SQL Editor.
-- Safe to run more than once.
BEGIN;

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

-- ============================================================
-- 117_redeem_invitation_owner_alerts.sql
--
-- An account that holds owner alert numbers, their send log or owner replies (116) is not
-- "empty": it must not be silently deleted when its owner joins another
-- account by invitation.
-- Same function as 104 with owner_alert_recipients, owner_alert_log and
-- owner_alert_replies added to the data check. Additive: no shipped migration is edited.
-- ============================================================

CREATE OR REPLACE FUNCTION public.redeem_invitation(
    p_token_hash TEXT
  ) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_inv account_invitations%ROWTYPE;
  v_old_account_id UUID;
  v_old_account_owner UUID;
  v_has_other_members BOOLEAN;
  v_has_data BOOLEAN;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_inv
  FROM account_invitations
  WHERE token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation not found' USING ERRCODE = '22023';
  END IF;
  IF v_inv.accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Invitation has already been redeemed'
      USING ERRCODE = '22023';
  END IF;
  IF v_inv.expires_at <= NOW() THEN
    RAISE EXCEPTION 'Invitation has expired' USING ERRCODE = '22023';
  END IF;

  SELECT p.account_id, a.owner_user_id
  INTO v_old_account_id, v_old_account_owner
  FROM profiles p
  JOIN accounts a ON a.id = p.account_id
  WHERE p.user_id = v_caller_id
  FOR UPDATE OF p, a;

  IF v_old_account_id IS NULL THEN
    RAISE EXCEPTION 'Caller has no profile' USING ERRCODE = '42501';
  END IF;

  IF v_old_account_id = v_inv.account_id THEN
    RAISE EXCEPTION 'You are already a member of this account'
      USING ERRCODE = '23505';
  END IF;

  IF v_old_account_owner <> v_caller_id THEN
    RAISE EXCEPTION 'You are already in a shared account; sign up with a different email to join this one'
      USING ERRCODE = '23505';
  END IF;

  SELECT EXISTS (
        SELECT 1 FROM profiles
        WHERE account_id = v_old_account_id
          AND user_id <> v_caller_id
      ) INTO v_has_other_members;

  IF v_has_other_members THEN
    RAISE EXCEPTION 'Your account has other members; remove them or transfer ownership before joining another account'
      USING ERRCODE = '23505';
  END IF;

  SELECT EXISTS (
        SELECT 1 FROM contacts WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM conversations WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM broadcasts WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM automations WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM automation_logs WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM automation_pending_executions WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM flows WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM flow_runs WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM pipelines WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM deals WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM message_templates WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM tags WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM custom_fields WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM contact_notes WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM whatsapp_config WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM api_keys WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM webhook_endpoints WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM quick_replies WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM notifications WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM ai_configs WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM ai_knowledge_documents WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM ai_knowledge_chunks WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM ai_usage_log WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM business_profiles WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM email_settings WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM email_campaigns WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM email_recipients WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM instagram_connections WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM instagram_automations WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM instagram_conversations WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM instagram_messages WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM instagram_leads WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM instagram_ai_settings WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM instagram_ai_actions WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM instagram_ai_drafts WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM nurture_contacts WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM nurture_sends WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM ai_knowledge_questions WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM calls WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM tasks WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM plivo_config WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM facebook_leads_config WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM facebook_leads WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM messenger_conversations WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM messenger_messages WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM social_posts WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM price_items WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM bolna_config WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM qualification_fields WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM lead_qualification WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM appointment_settings WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM appointments WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM first_touch_settings WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM first_touch_log WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM lead_capture_config WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM lead_captures WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM callback_settings WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM callback_attempts WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM ai_controls WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM ai_activity WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM facebook_comments WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM owner_alert_recipients WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM owner_alert_log WHERE account_id = v_old_account_id
        UNION ALL SELECT 1 FROM owner_alert_replies WHERE account_id = v_old_account_id
        LIMIT 1
      ) INTO v_has_data;

  IF v_has_data THEN
    RAISE EXCEPTION 'Your account already contains data; sign up with a different email to join this one'
      USING ERRCODE = '23505';
  END IF;

  UPDATE profiles
  SET account_id = v_inv.account_id,
      account_role = v_inv.role
  WHERE user_id = v_caller_id;

  UPDATE account_invitations
  SET accepted_at = NOW(),
      accepted_by_user_id = v_caller_id
  WHERE id = v_inv.id;

  DELETE FROM accounts WHERE id = v_old_account_id;

  RETURN v_inv.account_id;
END;
$$;

ALTER FUNCTION public.redeem_invitation(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.redeem_invitation(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.redeem_invitation(TEXT) TO authenticated;

-- Record both migrations so a later `supabase db push` knows they are applied.
DO $$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    INSERT INTO supabase_migrations.schema_migrations (version, name)
    VALUES ('116', 'owner_alerts'), ('117', 'redeem_invitation_owner_alerts')
    ON CONFLICT (version) DO NOTHING;
  END IF;
END $$;

COMMIT;
