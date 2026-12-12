-- ============================================================
-- 092_first_touch
--
-- Instant first message to a new lead.
--
--   * first_touch_settings — per account: whether a new lead gets an
--                            immediate WhatsApp message, and which approved
--                            template carries it. Off by default.
--   * first_touch_log      — one row per attempt. A partial unique index
--                            allows only one live ('sending' or 'sent')
--                            row per contact, so the same lead is never
--                            messaged twice, even if Meta delivers the
--                            lead event twice. A failed attempt does not
--                            block a later retry; neither does a skipped one.
--
-- Written only by the server (service role); members read their own
-- account's rows. Same rules as every tenant table: RLS by membership,
-- additive, updated_at triggers, CHECK constraints.
-- ============================================================

CREATE TABLE IF NOT EXISTS first_touch_settings (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  enabled       BOOLEAN NOT NULL DEFAULT FALSE,
  template_name TEXT NOT NULL DEFAULT 'lead_welcome'
                CHECK (template_name ~ '^[a-z0-9_]{1,60}$'),
  language      TEXT NOT NULL DEFAULT 'en' CHECK (char_length(language) BETWEEN 2 AND 10),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_first_touch_settings_account
  ON first_touch_settings(account_id);

CREATE TABLE IF NOT EXISTS first_touch_log (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  contact_id  UUID NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  source      TEXT NOT NULL DEFAULT '' CHECK (char_length(source) <= 40),
  status      TEXT NOT NULL DEFAULT 'sending' CHECK (status IN ('sending', 'sent', 'failed', 'skipped')),
  detail      TEXT NOT NULL DEFAULT '' CHECK (char_length(detail) <= 300),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_first_touch_log_live
  ON first_touch_log(contact_id) WHERE status IN ('sending', 'sent');
CREATE INDEX IF NOT EXISTS idx_first_touch_log_account
  ON first_touch_log(account_id, created_at DESC);

ALTER TABLE first_touch_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS first_touch_settings_select ON first_touch_settings;
CREATE POLICY first_touch_settings_select ON first_touch_settings
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));
DROP POLICY IF EXISTS first_touch_settings_insert ON first_touch_settings;
CREATE POLICY first_touch_settings_insert ON first_touch_settings
  FOR INSERT TO authenticated WITH CHECK (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS first_touch_settings_update ON first_touch_settings;
CREATE POLICY first_touch_settings_update ON first_touch_settings
  FOR UPDATE TO authenticated
  USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));

ALTER TABLE first_touch_log ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS first_touch_log_select ON first_touch_log;
CREATE POLICY first_touch_log_select ON first_touch_log
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));

DROP TRIGGER IF EXISTS first_touch_settings_updated_at ON first_touch_settings;
CREATE TRIGGER first_touch_settings_updated_at
  BEFORE UPDATE ON first_touch_settings
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS first_touch_log_updated_at ON first_touch_log;
CREATE TRIGGER first_touch_log_updated_at
  BEFORE UPDATE ON first_touch_log
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
