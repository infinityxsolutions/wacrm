-- ============================================================
-- 068_instagram_ai_and_ice_breakers
--
-- Instagram phase 2b.
--
--   * Ice breakers: the tappable question buttons on a new chat. Each one is
--     an automation with trigger_source 'ice_breaker' (the button text is
--     stored in trigger_value, 80 characters at most).
--   * AI replies: instagram_ai_settings switches the business's existing AI
--     agent on for Instagram DMs. Per-conversation counters let the AI stop
--     after N replies or hand over to a person.
--   * instagram_ai_actions: a log of everything the AI did, for review.
--   * claim_instagram_ai_reply(): atomically takes one AI reply slot, so
--     two messages arriving together can never overshoot the cap.
--   * instagram_messages.source gains 'ai'.
--
-- Same tenancy rules as 066/067. Additive only.
-- ============================================================

-- Ice breakers are automations.
ALTER TABLE instagram_automations DROP CONSTRAINT IF EXISTS instagram_automations_trigger_source_check;
ALTER TABLE instagram_automations ADD CONSTRAINT instagram_automations_trigger_source_check
  CHECK (trigger_source IN ('dm', 'comment', 'story_reply', 'story_mention', 'ice_breaker'));
ALTER TABLE instagram_automations DROP CONSTRAINT IF EXISTS instagram_automations_ice_breaker_text;
ALTER TABLE instagram_automations ADD CONSTRAINT instagram_automations_ice_breaker_text
  CHECK (trigger_source <> 'ice_breaker'
         OR (trigger_type = 'any' AND char_length(btrim(trigger_value)) BETWEEN 1 AND 80));

ALTER TABLE instagram_leads DROP CONSTRAINT IF EXISTS instagram_leads_source_check;
ALTER TABLE instagram_leads ADD CONSTRAINT instagram_leads_source_check
  CHECK (source IN ('dm', 'comment', 'story_reply', 'story_mention', 'ice_breaker'));

ALTER TABLE instagram_messages DROP CONSTRAINT IF EXISTS instagram_messages_source_check;
ALTER TABLE instagram_messages ADD CONSTRAINT instagram_messages_source_check
  CHECK (source IN ('user', 'automation', 'inbox', 'ai'));

-- Per-conversation AI state.
ALTER TABLE instagram_conversations
  ADD COLUMN IF NOT EXISTS ai_reply_count     INTEGER NOT NULL DEFAULT 0 CHECK (ai_reply_count >= 0),
  ADD COLUMN IF NOT EXISTS ai_disabled        BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS ai_handoff_summary TEXT CHECK (ai_handoff_summary IS NULL OR char_length(ai_handoff_summary) <= 500),
  ADD COLUMN IF NOT EXISTS ai_handoff_at      TIMESTAMPTZ;

-- ------------------------------------------------------------
-- AI settings (one row per connected account)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS instagram_ai_settings (
  connection_id     UUID PRIMARY KEY REFERENCES instagram_connections(id) ON DELETE CASCADE,
  account_id        UUID NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
  enabled           BOOLEAN NOT NULL DEFAULT FALSE,
  max_replies       INTEGER NOT NULL DEFAULT 6 CHECK (max_replies BETWEEN 1 AND 20),
  -- Invite people to share a phone number so they become leads.
  ask_phone         BOOLEAN NOT NULL DEFAULT TRUE,
  -- What the owner wants the AI to achieve, and what it must never do.
  goal              TEXT NOT NULL DEFAULT '' CHECK (char_length(goal) <= 500),
  guardrails        TEXT NOT NULL DEFAULT '' CHECK (char_length(guardrails) <= 800),
  lead_pipeline_id  UUID REFERENCES pipelines(id) ON DELETE SET NULL,
  lead_stage_id     UUID REFERENCES pipeline_stages(id) ON DELETE SET NULL,
  lead_tag_id       UUID REFERENCES tags(id) ON DELETE SET NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE instagram_ai_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS instagram_ai_settings_select ON instagram_ai_settings;
CREATE POLICY instagram_ai_settings_select ON instagram_ai_settings
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));
DROP POLICY IF EXISTS instagram_ai_settings_insert ON instagram_ai_settings;
CREATE POLICY instagram_ai_settings_insert ON instagram_ai_settings
  FOR INSERT TO authenticated WITH CHECK (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS instagram_ai_settings_update ON instagram_ai_settings;
CREATE POLICY instagram_ai_settings_update ON instagram_ai_settings
  FOR UPDATE TO authenticated
  USING (is_account_member(account_id, 'admin')) WITH CHECK (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS saas_writable_insert ON instagram_ai_settings;
CREATE POLICY saas_writable_insert ON instagram_ai_settings AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (public.account_is_writable(account_id));
DROP POLICY IF EXISTS saas_writable_update ON instagram_ai_settings;
CREATE POLICY saas_writable_update ON instagram_ai_settings AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.account_is_writable(account_id)) WITH CHECK (public.account_is_writable(account_id));

GRANT SELECT, INSERT, UPDATE ON instagram_ai_settings TO authenticated;
GRANT ALL ON instagram_ai_settings TO service_role;

DROP TRIGGER IF EXISTS update_instagram_ai_settings_updated_at ON instagram_ai_settings;
CREATE TRIGGER update_instagram_ai_settings_updated_at
  BEFORE UPDATE ON instagram_ai_settings FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- ------------------------------------------------------------
-- Everything the AI did, for the owner to review (service role writes).
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS instagram_ai_actions (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  conversation_id  UUID NOT NULL REFERENCES instagram_conversations(id) ON DELETE CASCADE,
  action           TEXT NOT NULL CHECK (action IN ('reply', 'capture_phone', 'add_note', 'handoff', 'blocked')),
  detail           TEXT CHECK (detail IS NULL OR char_length(detail) <= 500),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_instagram_ai_actions_account ON instagram_ai_actions(account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_instagram_ai_actions_conversation ON instagram_ai_actions(conversation_id, created_at);
ALTER TABLE instagram_ai_actions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS instagram_ai_actions_select ON instagram_ai_actions;
CREATE POLICY instagram_ai_actions_select ON instagram_ai_actions
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));
GRANT SELECT ON instagram_ai_actions TO authenticated;
GRANT ALL ON instagram_ai_actions TO service_role;

-- ------------------------------------------------------------
-- Atomically take one AI reply slot for a conversation.
-- True = go ahead and reply; false = the AI is off here or the cap is reached.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_instagram_ai_reply(p_conversation UUID, p_max INTEGER)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_claimed UUID;
BEGIN
  UPDATE instagram_conversations
     SET ai_reply_count = ai_reply_count + 1
   WHERE id = p_conversation
     AND NOT ai_disabled
     AND ai_reply_count < p_max
  RETURNING id INTO v_claimed;
  RETURN v_claimed IS NOT NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.claim_instagram_ai_reply(UUID, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.claim_instagram_ai_reply(UUID, INTEGER) TO service_role;

-- An account with Instagram AI settings is not "empty": it must not be silently
-- deleted when its owner joins another account by invitation. Same function as
-- 067, with instagram_ai_settings added.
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
