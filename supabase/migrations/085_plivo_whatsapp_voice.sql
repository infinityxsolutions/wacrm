-- ============================================================
-- 085_plivo_whatsapp_voice
--
-- Routes WhatsApp Business Calling (074/075) through Plivo instead of
-- a hand-built WebRTC/SIP media stack. Plivo is Meta's "calling
-- partner" here: it runs the real-time media side of the WhatsApp
-- call, and we drive it with the same Call API / Answer-URL XML
-- already used for PSTN calls (076), just with call_type=whatsapp_voice.
--
--   * calls.provider — widened with 'plivo_whatsapp' alongside the
--                     existing 'whatsapp' (raw Meta webhook logging,
--                     no audio) and 'plivo' (PSTN) values. A
--                     'plivo_whatsapp' row is a WhatsApp VoIP call
--                     whose audio Plivo is actually carrying.
--   * calls.pstn_number — reused (not renamed) to hold the destination
--                     WhatsApp user's E.164 number for a plivo_whatsapp
--                     row, same column PSTN rows already use; the name
--                     predates this provider but the shape is identical.
--   * calls.routed_to — 'agent' | 'ai' | NULL. Which leg actually
--                     picked up: the agent's browser softphone
--                     (Endpoint dial) or the AI voice turn-loop
--                     fallback. NULL until the Answer URL flow resolves
--                     it. Lets the calls list show who/what handled it
--                     without re-deriving it from ai_transcript presence.
--
-- Same rules as every tenant table: RLS by account membership; SaaS
-- read-only mode (062) applies to signed-in writes; webhook writes use
-- the service role. Additive only.
-- ============================================================

ALTER TABLE calls DROP CONSTRAINT IF EXISTS calls_provider_check;
ALTER TABLE calls ADD CONSTRAINT calls_provider_check
  CHECK (provider IN ('whatsapp', 'plivo', 'plivo_whatsapp'));

ALTER TABLE calls ADD COLUMN IF NOT EXISTS routed_to TEXT
  CHECK (routed_to IN ('agent', 'ai'));

COMMENT ON COLUMN calls.pstn_number IS
  'E.164 number of the other party. For provider=plivo this is a PSTN number; for provider=plivo_whatsapp it is the WhatsApp user''s number (the call itself is VoIP, only the field name is historical).';
