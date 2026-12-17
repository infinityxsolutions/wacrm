-- ============================================================
-- 103_facebook_comment_replies.sql
--
-- The AI can answer comments on a connected Facebook Page's posts, in public, with a short
-- reply that points the person to a message for details. Off by default per Page.
--
--   facebook_leads_config.comments_ai_enabled - the owner's switch for this Page
--   facebook_comments                         - one row per comment seen (also the de-duplication
--                                               key, so a redelivered webhook never replies twice)
--   ai_activity.channel                       - adds 'facebook' for the activity feed
--
-- The log is written only by the server (service role). Additive: no shipped migration is edited.
-- ============================================================

ALTER TABLE facebook_leads_config
  ADD COLUMN IF NOT EXISTS comments_ai_enabled BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS facebook_comments (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id     UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  page_id        TEXT NOT NULL,
  comment_id     TEXT NOT NULL,
  post_id        TEXT NOT NULL DEFAULT '',
  commenter_id   TEXT NOT NULL DEFAULT '',
  commenter_name TEXT NOT NULL DEFAULT '' CHECK (char_length(commenter_name) <= 120),
  message        TEXT NOT NULL DEFAULT '' CHECK (char_length(message) <= 1000),
  status         TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'replied', 'held', 'skipped', 'failed')),
  reply_text     TEXT NOT NULL DEFAULT '' CHECK (char_length(reply_text) <= 500),
  detail         TEXT NOT NULL DEFAULT '' CHECK (char_length(detail) <= 300),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_facebook_comments_comment ON facebook_comments(comment_id);
CREATE INDEX IF NOT EXISTS idx_facebook_comments_account ON facebook_comments(account_id, created_at DESC);

ALTER TABLE facebook_comments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS facebook_comments_select ON facebook_comments;
CREATE POLICY facebook_comments_select ON facebook_comments
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));

DROP TRIGGER IF EXISTS update_facebook_comments_updated_at ON facebook_comments;
CREATE TRIGGER update_facebook_comments_updated_at
  BEFORE UPDATE ON facebook_comments FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

GRANT SELECT ON facebook_comments TO authenticated;
GRANT ALL ON facebook_comments TO service_role;

ALTER TABLE ai_activity DROP CONSTRAINT IF EXISTS ai_activity_channel_check;
ALTER TABLE ai_activity ADD CONSTRAINT ai_activity_channel_check
  CHECK (channel IN ('whatsapp', 'instagram', 'call', 'system', 'facebook'));
