-- ============================================================
-- 076_plivo_voice
--
-- PSTN / regular-phone voice calling via Plivo, separate from the
-- WhatsApp Business Calling API (074/075, VoIP over WhatsApp only).
-- This is the "normal calls + AI voice calling" track from the
-- roadmap.
--
--   * plivo_config — one row per account: Plivo Auth ID (public) and
--                     Auth Token (encrypted at rest, same AES-256-GCM
--                     helper as whatsapp_config), the purchased Plivo
--                     number, and an `ai_voice_enabled` switch so a
--                     business can turn the AI answering flow on/off
--                     per number without touching code.
--   * calls.provider — widens the existing `calls` table (074) so the
--                     same table holds both WhatsApp-call and
--                     Plivo-call rows, distinguished by provider.
--                     Nothing else about 074/075 changes: the missed-
--                     call trigger (075) fires regardless of provider,
--                     so a missed Plivo call creates a follow-up task
--                     exactly like a missed WhatsApp call already does.
--
-- Same rules as every tenant table: RLS by account membership; SaaS
-- read-only mode (062) applies to signed-in writes; webhook writes use
-- the service role. Additive only.
-- ============================================================

-- ------------------------------------------------------------
-- calls.provider
-- ------------------------------------------------------------
ALTER TABLE calls ADD COLUMN IF NOT EXISTS provider TEXT NOT NULL DEFAULT 'whatsapp'
  CHECK (provider IN ('whatsapp', 'plivo'));

-- Plivo's call UUID, distinct from Meta's call id (meta_call_id, 074).
ALTER TABLE calls ADD COLUMN IF NOT EXISTS plivo_call_uuid TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_calls_plivo_call_uuid
  ON calls(plivo_call_uuid) WHERE plivo_call_uuid IS NOT NULL;

-- The caller/callee PSTN number for a Plivo leg (E.164). Meta-call rows
-- identify the other party via contact_id/phone_number_id instead, so
-- this is nullable and Plivo-only.
ALTER TABLE calls ADD COLUMN IF NOT EXISTS pstn_number TEXT;

-- Plain-text turn-by-turn transcript of an AI-handled voice call
-- (caller speech -> recognized text -> AI reply -> spoken text), for
-- the inbox/call-detail view and for building a knowledge-gap question
-- the same way the WhatsApp AI agent already does. Nullable: only
-- populated for AI-answered Plivo calls.
ALTER TABLE calls ADD COLUMN IF NOT EXISTS ai_transcript JSONB;

-- ------------------------------------------------------------
-- Widen ai_knowledge_questions.channel (073) so a voice-call knowledge
-- gap can be logged the same way a WhatsApp one already is (see
-- src/lib/plivo/ai-voice.ts). conversation_id stays NULL for these —
-- calls aren't `conversations` rows — which the column already allows.
-- ------------------------------------------------------------
ALTER TABLE ai_knowledge_questions DROP CONSTRAINT IF EXISTS ai_knowledge_questions_channel_check;
ALTER TABLE ai_knowledge_questions ADD CONSTRAINT ai_knowledge_questions_channel_check
  CHECK (channel IN ('whatsapp', 'instagram', 'voice_call'));

-- ------------------------------------------------------------
-- plivo_config
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS plivo_config (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id         UUID NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
  -- Plivo Auth ID is not a secret (it's the account identifier, shown
  -- in the Plivo console URL) — stored in plain text like
  -- whatsapp_config.phone_number_id.
  auth_id            TEXT NOT NULL,
  -- AES-256-GCM encrypted, same format/helper as whatsapp_config's
  -- access_token (src/lib/whatsapp/encryption.ts). Never selected back
  -- to the browser in plain text.
  auth_token_encrypted TEXT NOT NULL,
  -- E.164 purchased Plivo number this account answers/dials from.
  plivo_phone_number TEXT,
  -- Answer URL / Hangup URL point at /api/plivo/webhook?account=<id>;
  -- kept here too so the settings UI can show "copy this into Plivo"
  -- without re-deriving it, and so a future multi-number setup has
  -- somewhere to diverge from the default.
  webhook_configured BOOLEAN NOT NULL DEFAULT FALSE,
  -- Master switch: when false, inbound calls ring through to a human
  -- (Dial) instead of the AI answering flow. Independent of whether a
  -- WhatsApp AI agent (ai_configs) is active, though in practice the
  -- same ai_configs row's provider/model/key/knowledge base is reused
  -- for voice — see src/lib/plivo/ai-voice.ts.
  ai_voice_enabled   BOOLEAN NOT NULL DEFAULT FALSE,
  is_active          BOOLEAN NOT NULL DEFAULT TRUE,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE plivo_config ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS plivo_config_select ON plivo_config;
CREATE POLICY plivo_config_select ON plivo_config
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));

DROP POLICY IF EXISTS plivo_config_insert ON plivo_config;
CREATE POLICY plivo_config_insert ON plivo_config
  FOR INSERT TO authenticated WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS plivo_config_update ON plivo_config;
CREATE POLICY plivo_config_update ON plivo_config
  FOR UPDATE TO authenticated
  USING (is_account_member(account_id, 'admin')) WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS plivo_config_delete ON plivo_config;
CREATE POLICY plivo_config_delete ON plivo_config
  FOR DELETE TO authenticated USING (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS saas_writable_insert ON plivo_config;
CREATE POLICY saas_writable_insert ON plivo_config
  AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (public.account_is_writable(account_id));
DROP POLICY IF EXISTS saas_writable_update ON plivo_config;
CREATE POLICY saas_writable_update ON plivo_config
  AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.account_is_writable(account_id)) WITH CHECK (public.account_is_writable(account_id));

GRANT SELECT, INSERT, UPDATE, DELETE ON plivo_config TO authenticated;
GRANT ALL ON plivo_config TO service_role;

DROP TRIGGER IF EXISTS update_plivo_config_updated_at ON plivo_config;
CREATE TRIGGER update_plivo_config_updated_at
  BEFORE UPDATE ON plivo_config FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
