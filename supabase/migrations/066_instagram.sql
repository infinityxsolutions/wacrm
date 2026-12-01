-- ============================================================
-- 066_instagram
--
-- Instagram DMs and comments next to WhatsApp (phase 1).
--
--   * instagram_connections   — one connected Instagram professional account
--                               per business. The access token is stored
--                               ENCRYPTED, and members can read every column
--                               EXCEPT the token (column-level grant), so a
--                               browser can never get it.
--   * instagram_automations   — keyword / "any message" rules for DMs and for
--                               comments (reply publicly and/or DM the
--                               commenter privately).
--   * instagram_conversations / instagram_messages — the Instagram inbox.
--   * instagram_event_log     — webhook events already handled, so a
--                               redelivered event can never send a second DM.
--
-- Same rules as every tenant table: RLS by account membership; SaaS read-only
-- mode (062) applies to signed-in writes; webhook writes use the service role.
-- Additive only.
-- ============================================================

-- ------------------------------------------------------------
-- Connection (one per business)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS instagram_connections (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id            UUID NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
  -- The professional account id Instagram puts in webhook `entry.id`.
  -- Unique across ALL businesses: one Instagram account belongs to one tenant.
  ig_user_id            TEXT NOT NULL UNIQUE CHECK (char_length(ig_user_id) BETWEEN 1 AND 64),
  username              TEXT NOT NULL CHECK (char_length(username) BETWEEN 1 AND 100),
  profile_picture_url   TEXT,
  access_token_enc      TEXT NOT NULL,
  token_expires_at      TIMESTAMPTZ,
  status                TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired', 'disconnected')),
  connected_by          UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ------------------------------------------------------------
-- Automations
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS instagram_automations (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  connection_id   UUID NOT NULL REFERENCES instagram_connections(id) ON DELETE CASCADE,
  name            TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  trigger_source  TEXT NOT NULL CHECK (trigger_source IN ('dm', 'comment')),
  trigger_type    TEXT NOT NULL DEFAULT 'keyword' CHECK (trigger_type IN ('keyword', 'any')),
  -- Comma-separated keywords, lower-cased. Required for keyword rules.
  trigger_value   TEXT NOT NULL DEFAULT '' CHECK (char_length(trigger_value) <= 500),
  -- Comments only: restrict to one post/reel (NULL = every post).
  media_id        TEXT CHECK (media_id IS NULL OR char_length(media_id) <= 64),
  -- Comments only: both (default) | dm_only | public_only.
  reply_mode      TEXT NOT NULL DEFAULT 'both' CHECK (reply_mode IN ('both', 'dm_only', 'public_only')),
  dm_message      TEXT NOT NULL DEFAULT '' CHECK (char_length(dm_message) <= 1000),
  public_replies  TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(public_replies) <= 10),
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  hit_count       INTEGER NOT NULL DEFAULT 0 CHECK (hit_count >= 0),
  created_by      UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT instagram_automations_keyword_required
    CHECK (trigger_type <> 'keyword' OR char_length(btrim(trigger_value)) > 0),
  CONSTRAINT instagram_automations_comment_any_needs_post
    CHECK (NOT (trigger_source = 'comment' AND trigger_type = 'any') OR media_id IS NOT NULL),
  CONSTRAINT instagram_automations_dm_text_needed
    CHECK (reply_mode = 'public_only' OR char_length(btrim(dm_message)) > 0)
);
CREATE INDEX IF NOT EXISTS idx_instagram_automations_connection
  ON instagram_automations(connection_id, is_active);

-- ------------------------------------------------------------
-- Inbox
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS instagram_conversations (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id            UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  connection_id         UUID NOT NULL REFERENCES instagram_connections(id) ON DELETE CASCADE,
  ig_sender_id          TEXT NOT NULL CHECK (char_length(ig_sender_id) BETWEEN 1 AND 64),
  sender_username       TEXT,
  last_message_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_message_preview  TEXT,
  -- When the customer last wrote to us: Instagram only allows a free-form
  -- reply within 24 hours of this.
  last_inbound_at       TIMESTAMPTZ,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (connection_id, ig_sender_id)
);
CREATE INDEX IF NOT EXISTS idx_instagram_conversations_account
  ON instagram_conversations(account_id, last_message_at DESC);

CREATE TABLE IF NOT EXISTS instagram_messages (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  conversation_id  UUID NOT NULL REFERENCES instagram_conversations(id) ON DELETE CASCADE,
  direction        TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  source           TEXT NOT NULL CHECK (source IN ('user', 'automation', 'inbox')),
  content          TEXT NOT NULL CHECK (char_length(content) <= 4000),
  ig_message_id    TEXT,
  automation_id    UUID REFERENCES instagram_automations(id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_instagram_messages_conversation
  ON instagram_messages(conversation_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS uq_instagram_messages_ig_id
  ON instagram_messages(ig_message_id) WHERE ig_message_id IS NOT NULL;

-- ------------------------------------------------------------
-- Webhook dedupe (service role only)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS instagram_event_log (
  event_key   TEXT PRIMARY KEY,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_instagram_event_log_created ON instagram_event_log(created_at);

-- Atomic counter bump for the webhook (service role only).
CREATE OR REPLACE FUNCTION public.bump_instagram_automation(p_id UUID)
RETURNS VOID
LANGUAGE sql
SECURITY INVOKER
SET search_path = public
AS $$
  UPDATE instagram_automations SET hit_count = hit_count + 1 WHERE id = p_id;
$$;
REVOKE ALL ON FUNCTION public.bump_instagram_automation(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.bump_instagram_automation(UUID) TO service_role;

-- ------------------------------------------------------------
-- RLS
-- ------------------------------------------------------------
ALTER TABLE instagram_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE instagram_automations ENABLE ROW LEVEL SECURITY;
ALTER TABLE instagram_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE instagram_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE instagram_event_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS instagram_connections_select ON instagram_connections;
CREATE POLICY instagram_connections_select ON instagram_connections
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));
-- No write policies: connecting / disconnecting runs on the service role
-- after an admin check in the API.

DROP POLICY IF EXISTS instagram_automations_select ON instagram_automations;
CREATE POLICY instagram_automations_select ON instagram_automations
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));
DROP POLICY IF EXISTS instagram_automations_insert ON instagram_automations;
CREATE POLICY instagram_automations_insert ON instagram_automations
  FOR INSERT TO authenticated WITH CHECK (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS instagram_automations_update ON instagram_automations;
CREATE POLICY instagram_automations_update ON instagram_automations
  FOR UPDATE TO authenticated
  USING (is_account_member(account_id, 'admin')) WITH CHECK (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS instagram_automations_delete ON instagram_automations;
CREATE POLICY instagram_automations_delete ON instagram_automations
  FOR DELETE TO authenticated USING (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS instagram_conversations_select ON instagram_conversations;
CREATE POLICY instagram_conversations_select ON instagram_conversations
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));
DROP POLICY IF EXISTS instagram_conversations_update ON instagram_conversations;
CREATE POLICY instagram_conversations_update ON instagram_conversations
  FOR UPDATE TO authenticated
  USING (is_account_member(account_id, 'agent')) WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS instagram_messages_select ON instagram_messages;
CREATE POLICY instagram_messages_select ON instagram_messages
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));
DROP POLICY IF EXISTS instagram_messages_insert ON instagram_messages;
CREATE POLICY instagram_messages_insert ON instagram_messages
  FOR INSERT TO authenticated WITH CHECK (is_account_member(account_id, 'agent'));

-- SaaS read-only mode (062) on every table signed-in users can write.
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['instagram_automations', 'instagram_conversations', 'instagram_messages'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS saas_writable_insert ON %I', t);
    EXECUTE format('CREATE POLICY saas_writable_insert ON %I AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (public.account_is_writable(account_id))', t);
    EXECUTE format('DROP POLICY IF EXISTS saas_writable_update ON %I', t);
    EXECUTE format('CREATE POLICY saas_writable_update ON %I AS RESTRICTIVE FOR UPDATE TO authenticated USING (public.account_is_writable(account_id)) WITH CHECK (public.account_is_writable(account_id))', t);
  END LOOP;
END $$;

-- Grants. The connections table is readable by members EXCEPT the token column.
REVOKE ALL ON instagram_connections FROM authenticated;
GRANT SELECT (id, account_id, ig_user_id, username, profile_picture_url, token_expires_at, status,
              connected_by, created_at, updated_at) ON instagram_connections TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON instagram_automations TO authenticated;
GRANT SELECT, UPDATE ON instagram_conversations TO authenticated;
GRANT SELECT, INSERT ON instagram_messages TO authenticated;
GRANT ALL ON instagram_connections, instagram_automations, instagram_conversations,
             instagram_messages, instagram_event_log TO service_role;

DROP TRIGGER IF EXISTS update_instagram_connections_updated_at ON instagram_connections;
CREATE TRIGGER update_instagram_connections_updated_at
  BEFORE UPDATE ON instagram_connections FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS update_instagram_automations_updated_at ON instagram_automations;
CREATE TRIGGER update_instagram_automations_updated_at
  BEFORE UPDATE ON instagram_automations FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS update_instagram_conversations_updated_at ON instagram_conversations;
CREATE TRIGGER update_instagram_conversations_updated_at
  BEFORE UPDATE ON instagram_conversations FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- An account with a connected Instagram or any Instagram history is not
-- "empty": it must not be silently deleted when its owner joins another
-- account by invitation. Same function as 065, with the Instagram tables added.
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
