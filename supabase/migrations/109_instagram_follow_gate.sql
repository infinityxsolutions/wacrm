-- ============================================================
-- 109_instagram_follow_gate
--
-- "Follow us, then get it": an automation rule can require that the person
-- follows the business before it sends its message.
--
--   require_follow  the gate is on for this rule.
--   follow_prompt   what a non-follower is sent instead (empty = a default).
--
-- A conversation can now also be waiting for a follow, not only for a phone
-- number, so the awaiting check accepts 'follow'.
--
-- Additive and idempotent. The tables already carry their grants, and these
-- are only new columns, so no GRANT is needed.
-- ============================================================

ALTER TABLE instagram_automations
  ADD COLUMN IF NOT EXISTS require_follow BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS follow_prompt  TEXT    NOT NULL DEFAULT '' CHECK (char_length(follow_prompt) <= 500);

-- The gate sends a message, so a public-only rule cannot use it.
ALTER TABLE instagram_automations DROP CONSTRAINT IF EXISTS instagram_automations_follow_needs_dm;
ALTER TABLE instagram_automations ADD CONSTRAINT instagram_automations_follow_needs_dm
  CHECK (NOT require_follow OR reply_mode <> 'public_only');

ALTER TABLE instagram_conversations DROP CONSTRAINT IF EXISTS instagram_conversations_awaiting_check;
ALTER TABLE instagram_conversations ADD CONSTRAINT instagram_conversations_awaiting_check
  CHECK (awaiting IS NULL OR awaiting IN ('phone', 'follow'));
