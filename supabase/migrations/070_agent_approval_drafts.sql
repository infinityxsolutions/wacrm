-- ============================================================
-- 070_agent_approval_drafts.sql — approve-first mode for the Instagram AI
--
-- mode = 'auto'    : the AI sends its replies itself (the existing behaviour).
-- mode = 'approve' : the AI writes the reply as a draft; a person sends,
--                    edits or dismisses it from the Inbox. Nothing reaches the
--                    customer until someone approves it.
-- Additive: no shipped migration is edited.
-- ============================================================

ALTER TABLE instagram_ai_settings
  ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'auto';
ALTER TABLE instagram_ai_settings
  DROP CONSTRAINT IF EXISTS instagram_ai_settings_mode_check;
ALTER TABLE instagram_ai_settings
  ADD CONSTRAINT instagram_ai_settings_mode_check CHECK (mode IN ('auto', 'approve'));

-- The action log gains "draft" (the AI wrote a reply for approval).
ALTER TABLE instagram_ai_actions
  DROP CONSTRAINT IF EXISTS instagram_ai_actions_action_check;
ALTER TABLE instagram_ai_actions
  ADD CONSTRAINT instagram_ai_actions_action_check
    CHECK (action IN ('reply', 'capture_phone', 'add_note', 'handoff', 'blocked', 'tag_contact', 'move_deal', 'draft'));

-- ------------------------------------------------------------
-- Replies the AI wrote and is waiting for a person to approve.
-- At most one pending draft per conversation: a newer customer message
-- replaces it (the old one becomes 'superseded').
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS instagram_ai_drafts (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  conversation_id  UUID NOT NULL REFERENCES instagram_conversations(id) ON DELETE CASCADE,
  content          TEXT NOT NULL CHECK (char_length(content) BETWEEN 1 AND 1000),
  status           TEXT NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending', 'sent', 'dismissed', 'superseded', 'expired')),
  decided_by       UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  decided_at       TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_instagram_ai_drafts_pending
  ON instagram_ai_drafts(conversation_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_instagram_ai_drafts_account
  ON instagram_ai_drafts(account_id, status, created_at DESC);

ALTER TABLE instagram_ai_drafts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS instagram_ai_drafts_select ON instagram_ai_drafts;
CREATE POLICY instagram_ai_drafts_select ON instagram_ai_drafts
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));
-- Drafts are created by the webhook (service role). A team member decides one.
DROP POLICY IF EXISTS instagram_ai_drafts_update ON instagram_ai_drafts;
CREATE POLICY instagram_ai_drafts_update ON instagram_ai_drafts
  FOR UPDATE TO authenticated
  USING (is_account_member(account_id, 'agent')) WITH CHECK (is_account_member(account_id, 'agent'));
DROP POLICY IF EXISTS saas_writable_update ON instagram_ai_drafts;
CREATE POLICY saas_writable_update ON instagram_ai_drafts AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.account_is_writable(account_id)) WITH CHECK (public.account_is_writable(account_id));

GRANT SELECT, UPDATE ON instagram_ai_drafts TO authenticated;
GRANT ALL ON instagram_ai_drafts TO service_role;

DROP TRIGGER IF EXISTS update_instagram_ai_drafts_updated_at ON instagram_ai_drafts;
CREATE TRIGGER update_instagram_ai_drafts_updated_at
  BEFORE UPDATE ON instagram_ai_drafts FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- An account holding AI drafts is not "empty": it must not be silently deleted
-- when its owner joins another account by invitation. Same function as 068,
-- with instagram_ai_drafts added.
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
