-- ============================================================
-- 097_ai_callbacks
--
-- AI call-backs: a person who leaves their number asking for information gets a
-- message first (the reason and the benefit), then a call from the AI.
--
--   * callback_settings — per account: on/off (the kill switch), calling hours and
--                         time zone, the wait between the message and the call,
--                         how many tries, which lead sources start a call-back and
--                         which approved template carries the message. Off by default.
--   * callback_attempts — one row per lead being called back. A partial unique index
--                         allows one live row per contact, so a lead delivered twice
--                         is never called twice. Written only by the server.
--   * contacts.call_opt_out — "don't call me". Set by the AI when the person says so,
--                         or by staff. A contact with it set is never called again.
--   * calls.callback_attempt_id / calls.ai_state — links a call to its attempt and
--                         holds the negotiation state (concessions made so far).
--
-- Same rules as every tenant table: RLS by membership, additive, updated_at triggers,
-- CHECK constraints. Never edits a shipped migration.
-- ============================================================

CREATE TABLE IF NOT EXISTS callback_settings (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id            UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  enabled               BOOLEAN NOT NULL DEFAULT FALSE,
  timezone              TEXT NOT NULL DEFAULT 'Asia/Kolkata' CHECK (char_length(timezone) BETWEEN 3 AND 60),
  hours_start_min       SMALLINT NOT NULL DEFAULT 540 CHECK (hours_start_min BETWEEN 0 AND 1439),
  hours_end_min         SMALLINT NOT NULL DEFAULT 1200 CHECK (hours_end_min BETWEEN 1 AND 1440),
  delay_minutes         SMALLINT NOT NULL DEFAULT 5 CHECK (delay_minutes BETWEEN 1 AND 120),
  max_attempts          SMALLINT NOT NULL DEFAULT 2 CHECK (max_attempts BETWEEN 1 AND 3),
  retry_after_minutes   SMALLINT NOT NULL DEFAULT 180 CHECK (retry_after_minutes BETWEEN 30 AND 1440),
  notice_template       TEXT NOT NULL DEFAULT 'callback_notice' CHECK (notice_template ~ '^[a-z0-9_]{1,60}$'),
  notice_language       TEXT NOT NULL DEFAULT 'en' CHECK (char_length(notice_language) BETWEEN 2 AND 10),
  sources               TEXT[] NOT NULL DEFAULT ARRAY['facebook_lead_ad', 'website', 'google_lead_form', 'instagram']::TEXT[]
                        CHECK (sources <@ ARRAY['facebook_lead_ad', 'website', 'google_lead_form', 'instagram']::TEXT[]),
  business_name         TEXT NOT NULL DEFAULT '' CHECK (char_length(business_name) <= 60),
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT callback_hours_order CHECK (hours_start_min < hours_end_min)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_callback_settings_account ON callback_settings(account_id);

CREATE TABLE IF NOT EXISTS callback_attempts (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  contact_id       UUID NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  source           TEXT NOT NULL DEFAULT '' CHECK (char_length(source) <= 40),
  service          TEXT NOT NULL DEFAULT '' CHECK (char_length(service) <= 80),
  status           TEXT NOT NULL DEFAULT 'queued'
                   CHECK (status IN ('queued', 'notice_sent', 'calling', 'completed', 'no_answer', 'skipped', 'failed', 'opted_out')),
  attempt_no       SMALLINT NOT NULL DEFAULT 1 CHECK (attempt_no BETWEEN 1 AND 3),
  run_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  notice_sent_at   TIMESTAMPTZ,
  call_id          UUID REFERENCES calls(id) ON DELETE SET NULL,
  detail           TEXT NOT NULL DEFAULT '' CHECK (char_length(detail) <= 300),
  summary          TEXT NOT NULL DEFAULT '' CHECK (char_length(summary) <= 800),
  quote_service    TEXT NOT NULL DEFAULT '' CHECK (char_length(quote_service) <= 80),
  quote_minor      BIGINT CHECK (quote_minor IS NULL OR quote_minor > 0),
  handed_over      BOOLEAN NOT NULL DEFAULT FALSE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- One live call-back per contact: a lead delivered twice is never called twice.
CREATE UNIQUE INDEX IF NOT EXISTS idx_callback_attempts_live
  ON callback_attempts(contact_id) WHERE status IN ('queued', 'notice_sent', 'calling');
CREATE INDEX IF NOT EXISTS idx_callback_attempts_due
  ON callback_attempts(run_at) WHERE status IN ('queued', 'notice_sent');
CREATE INDEX IF NOT EXISTS idx_callback_attempts_account
  ON callback_attempts(account_id, created_at DESC);

ALTER TABLE contacts ADD COLUMN IF NOT EXISTS call_opt_out BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS call_opt_out_at TIMESTAMPTZ;

ALTER TABLE calls ADD COLUMN IF NOT EXISTS callback_attempt_id UUID REFERENCES callback_attempts(id) ON DELETE SET NULL;
ALTER TABLE calls ADD COLUMN IF NOT EXISTS ai_state JSONB NOT NULL DEFAULT '{}'::JSONB;
CREATE INDEX IF NOT EXISTS idx_calls_callback_attempt ON calls(callback_attempt_id) WHERE callback_attempt_id IS NOT NULL;

ALTER TABLE callback_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS callback_settings_select ON callback_settings;
CREATE POLICY callback_settings_select ON callback_settings
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));
DROP POLICY IF EXISTS callback_settings_insert ON callback_settings;
CREATE POLICY callback_settings_insert ON callback_settings
  FOR INSERT TO authenticated WITH CHECK (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS callback_settings_update ON callback_settings;
CREATE POLICY callback_settings_update ON callback_settings
  FOR UPDATE TO authenticated
  USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));

ALTER TABLE callback_attempts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS callback_attempts_select ON callback_attempts;
CREATE POLICY callback_attempts_select ON callback_attempts
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));

DROP TRIGGER IF EXISTS callback_settings_updated_at ON callback_settings;
CREATE TRIGGER callback_settings_updated_at
  BEFORE UPDATE ON callback_settings
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS callback_attempts_updated_at ON callback_attempts;
CREATE TRIGGER callback_attempts_updated_at
  BEFORE UPDATE ON callback_attempts
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
