-- ============================================================
-- 102_callback_crm_actions.sql
--
-- Lets the AI call-back agent tag a contact and move that contact's open deal,
-- but only to the tags and stages the owner chose on the call-backs page.
--
--   callback_settings.allow_tag_ids   - tags the AI may put on a contact after a call
--   callback_settings.allow_stage_ids - pipeline stages the AI may move an open deal to
--   ai_activity.kind                  - two new kinds for the activity feed: tag, deal_move
--
-- Empty lists (the default) mean the AI changes nothing in the CRM. Additive:
-- no shipped migration is edited, and no new table, so redeem_invitation is unchanged.
-- ============================================================

ALTER TABLE callback_settings
  ADD COLUMN IF NOT EXISTS allow_tag_ids   UUID[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS allow_stage_ids UUID[] NOT NULL DEFAULT '{}';

ALTER TABLE callback_settings DROP CONSTRAINT IF EXISTS callback_settings_allow_tags_len;
ALTER TABLE callback_settings ADD CONSTRAINT callback_settings_allow_tags_len
  CHECK (cardinality(allow_tag_ids) <= 10);
ALTER TABLE callback_settings DROP CONSTRAINT IF EXISTS callback_settings_allow_stages_len;
ALTER TABLE callback_settings ADD CONSTRAINT callback_settings_allow_stages_len
  CHECK (cardinality(allow_stage_ids) <= 10);

ALTER TABLE ai_activity DROP CONSTRAINT IF EXISTS ai_activity_kind_check;
ALTER TABLE ai_activity ADD CONSTRAINT ai_activity_kind_check
  CHECK (kind IN ('reply', 'handoff', 'blocked', 'paused', 'resumed', 'tag', 'deal_move'));
