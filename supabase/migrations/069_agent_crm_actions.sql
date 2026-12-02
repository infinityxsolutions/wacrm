-- ============================================================
-- 069_agent_crm_actions.sql — the AI may tag contacts and move deals
--
-- The owner decides exactly which tags the AI may apply and which pipeline
-- stages it may move a deal into. The AI picks from that short menu by name;
-- it can never name an id of its own. Both lists default to empty, so nothing
-- changes for existing businesses until the owner opts in.
-- Additive: no shipped migration is edited.
-- ============================================================

ALTER TABLE instagram_ai_settings
  ADD COLUMN IF NOT EXISTS allow_tag_ids   UUID[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS allow_stage_ids UUID[] NOT NULL DEFAULT '{}';

ALTER TABLE instagram_ai_settings
  DROP CONSTRAINT IF EXISTS instagram_ai_settings_allow_tag_ids_size,
  DROP CONSTRAINT IF EXISTS instagram_ai_settings_allow_stage_ids_size;
ALTER TABLE instagram_ai_settings
  ADD CONSTRAINT instagram_ai_settings_allow_tag_ids_size
    CHECK (cardinality(allow_tag_ids) <= 10),
  ADD CONSTRAINT instagram_ai_settings_allow_stage_ids_size
    CHECK (cardinality(allow_stage_ids) <= 10);

-- The action log gains the two new kinds of action.
ALTER TABLE instagram_ai_actions
  DROP CONSTRAINT IF EXISTS instagram_ai_actions_action_check;
ALTER TABLE instagram_ai_actions
  ADD CONSTRAINT instagram_ai_actions_action_check
    CHECK (action IN ('reply', 'capture_phone', 'add_note', 'handoff', 'blocked', 'tag_contact', 'move_deal'));
