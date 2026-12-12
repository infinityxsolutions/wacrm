-- ============================================================
-- 099_ai_controls.sql
--
-- One account-wide pause switch for everything the AI does on its own
-- (WhatsApp and Instagram replies, first messages, follow-ups, call-backs),
-- plus one activity log for the actions that had no log of their own.
--
--   ai_controls  - one row per account; paused = TRUE stops every autonomous send.
--   ai_activity  - what the AI did and every pause or resume, newest first.
--
-- Admins pause and resume; every member can read. The log is written only by
-- the server (service role). Additive: no shipped migration is edited.
-- ============================================================

CREATE TABLE IF NOT EXISTS ai_controls (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  paused     BOOLEAN NOT NULL DEFAULT FALSE,
  paused_at  TIMESTAMPTZ,
  paused_by  UUID,
  reason     TEXT NOT NULL DEFAULT '' CHECK (char_length(reason) <= 300),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_controls_account ON ai_controls(account_id);

CREATE TABLE IF NOT EXISTS ai_activity (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  channel    TEXT NOT NULL CHECK (channel IN ('whatsapp', 'instagram', 'call', 'system')),
  kind       TEXT NOT NULL CHECK (kind IN ('reply', 'handoff', 'blocked', 'paused', 'resumed')),
  detail     TEXT NOT NULL DEFAULT '' CHECK (char_length(detail) <= 300),
  contact_id UUID REFERENCES contacts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ai_activity_account ON ai_activity(account_id, created_at DESC);

ALTER TABLE ai_controls ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ai_controls_select ON ai_controls;
CREATE POLICY ai_controls_select ON ai_controls
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));
DROP POLICY IF EXISTS ai_controls_insert ON ai_controls;
CREATE POLICY ai_controls_insert ON ai_controls
  FOR INSERT TO authenticated WITH CHECK (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS ai_controls_update ON ai_controls;
CREATE POLICY ai_controls_update ON ai_controls
  FOR UPDATE TO authenticated
  USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));

ALTER TABLE ai_activity ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ai_activity_select ON ai_activity;
CREATE POLICY ai_activity_select ON ai_activity
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));

DROP TRIGGER IF EXISTS update_ai_controls_updated_at ON ai_controls;
CREATE TRIGGER update_ai_controls_updated_at
  BEFORE UPDATE ON ai_controls FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

GRANT SELECT, INSERT, UPDATE ON ai_controls TO authenticated;
GRANT SELECT ON ai_activity TO authenticated;
GRANT ALL ON ai_controls, ai_activity TO service_role;
