-- ============================================================
-- 078_facebook_messenger
--
-- Facebook Messenger as a channel, reusing the same connected Page +
-- Page Access Token as Facebook Lead Ads (077) rather than asking the
-- owner to connect the same Page twice. Messenger needs the
-- `pages_messaging` permission on top of Lead Ads' `leads_retrieval`
-- — both are separate Meta App Review approvals, so a Page can have
-- one, both, or neither active at a time (`messenger_enabled` below).
--
-- Scope (v1, deliberately simpler than the Instagram DM integration
-- in 066-068): inbound/outbound text only, no story
-- replies/mentions/comments, no AI knowledge-base draft-review step
-- (reuses the direct generateReply() call the same way the Plivo
-- voice flow does), no CRM lead capture or tag/deal actions yet. Follow
-- the Instagram integration's pattern later if/when this needs that
-- depth.
--
--   * messenger_conversations — one per (account, PSFID) — Meta's
--     Page-Scoped ID for the Messenger user, the stable identifier for
--     a Messenger contact (there's no phone number to key on, unlike
--     WhatsApp).
--   * messenger_messages — one per inbound/outbound message.
--
-- Same rules as every tenant table: RLS by account membership; SaaS
-- read-only mode (062) applies to signed-in writes; webhook writes use
-- the service role. Additive only.
-- ============================================================

ALTER TABLE facebook_leads_config ADD COLUMN IF NOT EXISTS messenger_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE facebook_leads_config ADD COLUMN IF NOT EXISTS messenger_ai_enabled BOOLEAN NOT NULL DEFAULT FALSE;

-- Widen ai_knowledge_questions.channel (073, already widened by 076 for
-- voice_call) so a Messenger knowledge gap logs the same way.
ALTER TABLE ai_knowledge_questions DROP CONSTRAINT IF EXISTS ai_knowledge_questions_channel_check;
ALTER TABLE ai_knowledge_questions ADD CONSTRAINT ai_knowledge_questions_channel_check
  CHECK (channel IN ('whatsapp', 'instagram', 'voice_call', 'messenger'));

CREATE TABLE IF NOT EXISTS messenger_conversations (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id        UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  page_id           TEXT NOT NULL,
  -- Page-Scoped ID: Meta's stable per-Page identifier for the
  -- Messenger user. Unique per account+page, not globally — the same
  -- person gets a different PSID on a different Page.
  psid              TEXT NOT NULL,
  sender_name       TEXT,
  ai_autoreply_disabled BOOLEAN NOT NULL DEFAULT FALSE,
  last_message_at   TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_messenger_conversations_account_psid
  ON messenger_conversations(account_id, psid);
CREATE INDEX IF NOT EXISTS idx_messenger_conversations_account_last_message
  ON messenger_conversations(account_id, last_message_at DESC);

ALTER TABLE messenger_conversations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS messenger_conversations_select ON messenger_conversations;
CREATE POLICY messenger_conversations_select ON messenger_conversations
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));
DROP POLICY IF EXISTS messenger_conversations_update ON messenger_conversations;
CREATE POLICY messenger_conversations_update ON messenger_conversations
  FOR UPDATE TO authenticated
  USING (is_account_member(account_id, 'agent')) WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS saas_writable_update ON messenger_conversations;
CREATE POLICY saas_writable_update ON messenger_conversations
  AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.account_is_writable(account_id)) WITH CHECK (public.account_is_writable(account_id));

GRANT SELECT, UPDATE ON messenger_conversations TO authenticated;
GRANT ALL ON messenger_conversations TO service_role;

DROP TRIGGER IF EXISTS update_messenger_conversations_updated_at ON messenger_conversations;
CREATE TRIGGER update_messenger_conversations_updated_at
  BEFORE UPDATE ON messenger_conversations FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TABLE IF NOT EXISTS messenger_messages (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES messenger_conversations(id) ON DELETE CASCADE,
  account_id      UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  direction       TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  sender_type     TEXT NOT NULL DEFAULT 'customer' CHECK (sender_type IN ('customer', 'agent', 'bot')),
  text            TEXT,
  -- Meta's own message id (mid), for de-duplicating a redelivered
  -- webhook the same way the WhatsApp/Instagram webhooks already do.
  meta_message_id TEXT,
  sent_by         UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_messenger_messages_meta_message_id
  ON messenger_messages(meta_message_id) WHERE meta_message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_messenger_messages_conversation
  ON messenger_messages(conversation_id, created_at);

ALTER TABLE messenger_messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS messenger_messages_select ON messenger_messages;
CREATE POLICY messenger_messages_select ON messenger_messages
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));

GRANT SELECT ON messenger_messages TO authenticated;
GRANT ALL ON messenger_messages TO service_role;
