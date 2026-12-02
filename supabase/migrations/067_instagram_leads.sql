-- ============================================================
-- 067_instagram_leads
--
-- Turns Instagram conversations into CRM leads (phase 2a).
--
--   * instagram_automations gain: lead capture (ask for a phone number after
--     the reply, thank them, create the contact and a deal), story triggers
--     (story reply, story mention) and where the lead should land
--     (pipeline stage, tag).
--   * instagram_conversations remember when we are waiting for a phone number.
--   * instagram_leads — one row per captured lead, linked to the CRM contact
--     and deal, with a status the team moves through (new -> contacted ->
--     booked -> won / lost). This is the table the funnel report reads.
--
-- Same tenancy rules as 066: RLS by account membership, SaaS read-only mode on
-- signed-in writes; the webhook (service role) creates leads. Additive only.
-- ============================================================

-- Story triggers: widen the allowed sources.
ALTER TABLE instagram_automations DROP CONSTRAINT IF EXISTS instagram_automations_trigger_source_check;
ALTER TABLE instagram_automations ADD CONSTRAINT instagram_automations_trigger_source_check
  CHECK (trigger_source IN ('dm', 'comment', 'story_reply', 'story_mention'));

ALTER TABLE instagram_automations
  ADD COLUMN IF NOT EXISTS capture_phone   BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS capture_prompt  TEXT NOT NULL DEFAULT '' CHECK (char_length(capture_prompt) <= 300),
  ADD COLUMN IF NOT EXISTS capture_thanks  TEXT NOT NULL DEFAULT '' CHECK (char_length(capture_thanks) <= 500),
  ADD COLUMN IF NOT EXISTS lead_pipeline_id UUID REFERENCES pipelines(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS lead_stage_id    UUID REFERENCES pipeline_stages(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS lead_tag_id      UUID REFERENCES tags(id) ON DELETE SET NULL;

-- A story mention has no text to match, so it always answers.
ALTER TABLE instagram_automations DROP CONSTRAINT IF EXISTS instagram_automations_mention_any;
ALTER TABLE instagram_automations ADD CONSTRAINT instagram_automations_mention_any
  CHECK (trigger_source <> 'story_mention' OR trigger_type = 'any');

-- Conversations: are we waiting for the customer's phone number?
ALTER TABLE instagram_conversations
  ADD COLUMN IF NOT EXISTS awaiting                TEXT CHECK (awaiting IS NULL OR awaiting = 'phone'),
  ADD COLUMN IF NOT EXISTS awaiting_automation_id  UUID REFERENCES instagram_automations(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS awaiting_attempts       INTEGER NOT NULL DEFAULT 0 CHECK (awaiting_attempts >= 0),
  ADD COLUMN IF NOT EXISTS awaiting_since          TIMESTAMPTZ;

-- ------------------------------------------------------------
-- Leads
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS instagram_leads (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  connection_id    UUID NOT NULL REFERENCES instagram_connections(id) ON DELETE CASCADE,
  conversation_id  UUID NOT NULL UNIQUE REFERENCES instagram_conversations(id) ON DELETE CASCADE,
  status           TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'booked', 'won', 'lost')),
  name             TEXT CHECK (name IS NULL OR char_length(name) <= 100),
  phone            TEXT NOT NULL CHECK (char_length(phone) BETWEEN 8 AND 20),
  source           TEXT NOT NULL CHECK (source IN ('dm', 'comment', 'story_reply', 'story_mention')),
  automation_id    UUID REFERENCES instagram_automations(id) ON DELETE SET NULL,
  contact_id       UUID REFERENCES contacts(id) ON DELETE SET NULL,
  deal_id          UUID REFERENCES deals(id) ON DELETE SET NULL,
  notes            TEXT CHECK (notes IS NULL OR char_length(notes) <= 1000),
  captured_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_instagram_leads_account ON instagram_leads(account_id, captured_at DESC);
CREATE INDEX IF NOT EXISTS idx_instagram_leads_status ON instagram_leads(account_id, status);

ALTER TABLE instagram_leads ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS instagram_leads_select ON instagram_leads;
CREATE POLICY instagram_leads_select ON instagram_leads
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));
-- The team moves a lead through its stages. Creating leads is the webhook's
-- job (service role), so there is no INSERT policy.
DROP POLICY IF EXISTS instagram_leads_update ON instagram_leads;
CREATE POLICY instagram_leads_update ON instagram_leads
  FOR UPDATE TO authenticated
  USING (is_account_member(account_id, 'agent')) WITH CHECK (is_account_member(account_id, 'agent'));
DROP POLICY IF EXISTS saas_writable_update ON instagram_leads;
CREATE POLICY saas_writable_update ON instagram_leads AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.account_is_writable(account_id)) WITH CHECK (public.account_is_writable(account_id));

-- Members may change status and notes only; everything else on a lead is
-- written by the system.
REVOKE ALL ON instagram_leads FROM authenticated;
GRANT SELECT ON instagram_leads TO authenticated;
GRANT UPDATE (status, notes) ON instagram_leads TO authenticated;
GRANT ALL ON instagram_leads TO service_role;

DROP TRIGGER IF EXISTS update_instagram_leads_updated_at ON instagram_leads;
CREATE TRIGGER update_instagram_leads_updated_at
  BEFORE UPDATE ON instagram_leads FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- An account with Instagram leads is not "empty": it must not be silently
-- deleted when its owner joins another account by invitation. Same function
-- as 066, with instagram_leads added.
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
