-- ============================================================
-- 111_agent_bridge_phone
--
-- An agent's own phone number, for bridged outbound calling: when an
-- agent presses Call on a contact, Plivo now rings THIS number first,
-- and only dials the customer once the agent actually picks up (see
-- src/app/api/plivo/call/route.ts and the new
-- src/app/api/plivo/bridge/[id]/route.ts). That makes the call a real
-- phone call on the agent's own handset — hold, mute, and transfer all
-- come for free from the phone's own call screen, with no WebRTC/SIP
-- softphone needed.
--
-- Self-service, so no new RLS policy: the existing "Users can update
-- own profile" policy (001) already covers this column.
-- ============================================================

ALTER TABLE profiles ADD COLUMN IF NOT EXISTS bridge_phone_number TEXT;

COMMENT ON COLUMN profiles.bridge_phone_number IS
  'Agent''s own phone number (E.164), rung first when they place a manual call from the CRM so they are bridged in live instead of the AI voice agent answering.';
