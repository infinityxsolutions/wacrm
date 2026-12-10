-- ============================================================
-- 085_bolna_voice
--
-- AI outbound calling via Bolna, as an automation step
-- ("call_bolna_agent") rather than a channel of its own: an account
-- builds and configures its voice agent entirely in Bolna's own
-- dashboard (prompt, telephony provider, caller-id number), and only
-- hands this app an API key plus which agent_id to call. Mirrors
-- plivo_config (076) for the per-account credential pattern, but
-- stores no phone number / webhook config here — Bolna owns the
-- call's whole lifecycle once triggered.
--
--   * bolna_config — one row per account: Bolna API key (encrypted at
--                     rest, same AES-256-GCM helper as whatsapp_config
--                     and plivo_config).
--
-- Same rules as every tenant table: RLS by account membership; SaaS
-- read-only mode (062) applies to signed-in writes; the automation
-- engine reads this through the service role. Additive only.
-- ============================================================

CREATE TABLE IF NOT EXISTS bolna_config (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id         UUID NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
  -- AES-256-GCM encrypted, same format/helper as whatsapp_config's
  -- access_token / plivo_config's auth_token_encrypted
  -- (src/lib/whatsapp/encryption.ts). Never selected back to the
  -- browser in plain text.
  api_key_encrypted  TEXT NOT NULL,
  is_active          BOOLEAN NOT NULL DEFAULT TRUE,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE bolna_config ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS bolna_config_select ON bolna_config;
CREATE POLICY bolna_config_select ON bolna_config
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));

DROP POLICY IF EXISTS bolna_config_insert ON bolna_config;
CREATE POLICY bolna_config_insert ON bolna_config
  FOR INSERT TO authenticated WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS bolna_config_update ON bolna_config;
CREATE POLICY bolna_config_update ON bolna_config
  FOR UPDATE TO authenticated
  USING (is_account_member(account_id, 'admin')) WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS bolna_config_delete ON bolna_config;
CREATE POLICY bolna_config_delete ON bolna_config
  FOR DELETE TO authenticated USING (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS saas_writable_insert ON bolna_config;
CREATE POLICY saas_writable_insert ON bolna_config
  AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (public.account_is_writable(account_id));
DROP POLICY IF EXISTS saas_writable_update ON bolna_config;
CREATE POLICY saas_writable_update ON bolna_config
  AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.account_is_writable(account_id)) WITH CHECK (public.account_is_writable(account_id));

GRANT SELECT, INSERT, UPDATE, DELETE ON bolna_config TO authenticated;
GRANT ALL ON bolna_config TO service_role;

DROP TRIGGER IF EXISTS update_bolna_config_updated_at ON bolna_config;
CREATE TRIGGER update_bolna_config_updated_at
  BEFORE UPDATE ON bolna_config FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
