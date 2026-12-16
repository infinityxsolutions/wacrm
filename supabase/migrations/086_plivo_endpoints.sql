-- ============================================================
-- 086_plivo_endpoints
--
-- One Plivo SIP Endpoint per agent per account — lets an agent answer
-- calls in their browser (Plivo's Web SDK registers against this
-- Endpoint) instead of every inbound WhatsApp-voice call going
-- straight to the AI. The Endpoint's password is Plivo-generated at
-- creation time (POST /Account/{id}/Endpoint/) and never typed by
-- anyone — stored encrypted the moment Plivo returns it, same
-- AES-256-GCM helper as plivo_config.auth_token_encrypted.
--
-- Same rules as every tenant table: RLS by account membership; SaaS
-- read-only mode (062) applies to signed-in writes; webhook/API writes
-- use the service role. Additive only.
-- ============================================================

CREATE TABLE IF NOT EXISTS plivo_endpoints (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id           UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id              UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  -- Plivo's own Endpoint resource id, needed to delete/update it later.
  plivo_endpoint_id    TEXT NOT NULL,
  -- SIP username, e.g. "agent_<short id>" — not secret, shown in the UI.
  endpoint_username    TEXT NOT NULL,
  -- Plivo-generated password, encrypted at rest. Never selected to the
  -- browser; the Web SDK registration call happens server-side via a
  -- short-lived token endpoint, not by shipping this to the client.
  endpoint_password_encrypted TEXT NOT NULL,
  is_active            BOOLEAN NOT NULL DEFAULT TRUE,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, user_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_plivo_endpoints_username ON plivo_endpoints(endpoint_username);

ALTER TABLE plivo_endpoints ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS plivo_endpoints_select ON plivo_endpoints;
CREATE POLICY plivo_endpoints_select ON plivo_endpoints
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));

-- Only a row's own agent (or an admin) can create/retire their own
-- Endpoint — this is tied to one person's browser/device, not something
-- another agent should be able to provision on their behalf.
DROP POLICY IF EXISTS plivo_endpoints_insert ON plivo_endpoints;
CREATE POLICY plivo_endpoints_insert ON plivo_endpoints
  FOR INSERT TO authenticated
  WITH CHECK (
    is_account_member(account_id, 'agent')
    AND (user_id = auth.uid() OR is_account_member(account_id, 'admin'))
  );

DROP POLICY IF EXISTS plivo_endpoints_update ON plivo_endpoints;
CREATE POLICY plivo_endpoints_update ON plivo_endpoints
  FOR UPDATE TO authenticated
  USING (is_account_member(account_id, 'agent') AND (user_id = auth.uid() OR is_account_member(account_id, 'admin')))
  WITH CHECK (is_account_member(account_id, 'agent') AND (user_id = auth.uid() OR is_account_member(account_id, 'admin')));

DROP POLICY IF EXISTS plivo_endpoints_delete ON plivo_endpoints;
CREATE POLICY plivo_endpoints_delete ON plivo_endpoints
  FOR DELETE TO authenticated
  USING (is_account_member(account_id, 'agent') AND (user_id = auth.uid() OR is_account_member(account_id, 'admin')));

DROP POLICY IF EXISTS saas_writable_insert ON plivo_endpoints;
CREATE POLICY saas_writable_insert ON plivo_endpoints
  AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (public.account_is_writable(account_id));
DROP POLICY IF EXISTS saas_writable_update ON plivo_endpoints;
CREATE POLICY saas_writable_update ON plivo_endpoints
  AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.account_is_writable(account_id)) WITH CHECK (public.account_is_writable(account_id));

GRANT SELECT, INSERT, UPDATE, DELETE ON plivo_endpoints TO authenticated;
GRANT ALL ON plivo_endpoints TO service_role;

DROP TRIGGER IF EXISTS update_plivo_endpoints_updated_at ON plivo_endpoints;
CREATE TRIGGER update_plivo_endpoints_updated_at
  BEFORE UPDATE ON plivo_endpoints FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
