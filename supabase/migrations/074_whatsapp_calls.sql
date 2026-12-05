-- ============================================================
-- 074_whatsapp_calls
--
-- WhatsApp Business Calling API (VoIP voice calls over WhatsApp, not PSTN).
-- Stage 1 of 5 (click-to-call/inbound, outbound calling, callback
-- requests — SIP routing is a later, separate decision):
--
--   * calls — one row per call leg, inbound or outbound, linked to the
--             contact/conversation it belongs to. Webhook writes (service
--             role) create and update rows as a call progresses through
--             ringing -> in_progress -> completed/missed/rejected/failed.
--             Outbound calls also pass through permission_status, since
--             Meta requires a call-permission template be accepted before
--             a business-initiated call can be placed.
--
-- Same rules as every tenant table: RLS by account membership; SaaS
-- read-only mode (062) applies to signed-in writes; webhook/API writes use
-- the service role. Additive only.
-- ============================================================

CREATE TABLE IF NOT EXISTS calls (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id              UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  contact_id              UUID REFERENCES contacts(id) ON DELETE SET NULL,
  conversation_id         UUID REFERENCES conversations(id) ON DELETE SET NULL,
  -- Which business number this call is on (matches whatsapp_config.phone_number_id).
  -- Kept even though it's derivable via account_id, since an account could
  -- in principle hold more than one connected number over time.
  phone_number_id         TEXT NOT NULL,
  direction               TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  status                  TEXT NOT NULL DEFAULT 'ringing'
                            CHECK (status IN (
                              'ringing', 'connecting', 'in_progress',
                              'completed', 'missed', 'rejected', 'failed'
                            )),
  -- Meta's call id from the webhook payload. Nullable because an outbound
  -- call's local row is created the moment we place it (before Meta's
  -- webhook confirms), then this is filled in once Meta echoes it back.
  meta_call_id            TEXT,
  -- Wall-clock call timing, separate from created_at/updated_at (row
  -- bookkeeping) so duration can be computed even if a status update
  -- arrives out of order.
  started_at              TIMESTAMPTZ,
  ended_at                TIMESTAMPTZ,
  duration_seconds        INTEGER NOT NULL DEFAULT 0 CHECK (duration_seconds >= 0),
  -- Meta bills in 6-second pulses, fractional pulses rounded up. Stored
  -- separately from duration_seconds so cost reporting doesn't have to
  -- re-derive the rounding rule every time it's displayed.
  billed_pulses           INTEGER NOT NULL DEFAULT 0 CHECK (billed_pulses >= 0),
  -- Outbound-only: Meta requires a call-permission template be sent and
  -- accepted before a business-initiated call can be placed. NULL for
  -- inbound calls, which need no permission.
  permission_status       TEXT CHECK (permission_status IN ('pending', 'accepted', 'rejected', 'expired')),
  permission_requested_at TIMESTAMPTZ,
  -- Set only when a user (not the webhook/service role) placed an outbound
  -- call from the CRM UI.
  initiated_by            UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  -- Stage 5 (callback requests): true when this row represents a
  -- "customer asked to be called back" event rather than an actual call leg.
  is_callback_request      BOOLEAN NOT NULL DEFAULT FALSE,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_calls_account_created
  ON calls(account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_calls_contact
  ON calls(contact_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_calls_meta_call_id
  ON calls(meta_call_id) WHERE meta_call_id IS NOT NULL;

-- ------------------------------------------------------------
-- RLS
-- ------------------------------------------------------------
ALTER TABLE calls ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS calls_select ON calls;
CREATE POLICY calls_select ON calls
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));

DROP POLICY IF EXISTS calls_insert ON calls;
CREATE POLICY calls_insert ON calls
  FOR INSERT TO authenticated WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS calls_update ON calls;
CREATE POLICY calls_update ON calls
  FOR UPDATE TO authenticated
  USING (is_account_member(account_id, 'agent')) WITH CHECK (is_account_member(account_id, 'agent'));

-- SaaS read-only mode (062) on the only signed-in writable path.
DROP POLICY IF EXISTS saas_writable_insert ON calls;
CREATE POLICY saas_writable_insert ON calls
  AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (public.account_is_writable(account_id));
DROP POLICY IF EXISTS saas_writable_update ON calls;
CREATE POLICY saas_writable_update ON calls
  AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.account_is_writable(account_id)) WITH CHECK (public.account_is_writable(account_id));

-- Grants.
GRANT SELECT, INSERT, UPDATE ON calls TO authenticated;
GRANT ALL ON calls TO service_role;

DROP TRIGGER IF EXISTS update_calls_updated_at ON calls;
CREATE TRIGGER update_calls_updated_at
  BEFORE UPDATE ON calls FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
