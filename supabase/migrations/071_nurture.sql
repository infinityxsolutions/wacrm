-- ============================================================
-- 071_nurture
--
-- One shared "nurture" tracker across WhatsApp and Instagram, as asked for:
-- a silent cold lead (commented/DM'd, no phone yet) or lead (phone captured)
-- gets a bounded number of AI-generated follow-ups, decided by
-- src/lib/nurture/engine.ts (timing/cadence/content strategy), never a fixed
-- blast. One row per channel-conversation; channel + conversation id is a
-- loose reference (no FK) since the two source tables (instagram_conversations,
-- whatsapp conversations) live in different schemas and a contact can appear
-- on both channels as two independent nurture_contacts rows.
--
-- Same tenancy rules as prior migrations: RLS by account membership, the
-- scan job (service role) does all the writing; members may only mark a
-- contact as stopped (opt-out) by hand. Additive only.
-- ============================================================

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
