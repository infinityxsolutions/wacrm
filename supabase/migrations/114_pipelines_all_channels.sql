-- 114: every channel can open a deal, and the WhatsApp/Messenger AI can move it.
--
--  * facebook_leads_config.lead_pipeline_id / lead_stage_id: where a new lead
--    from a Facebook lead ad, a Messenger chat or a Facebook comment opens its
--    deal. Both null = no deal (the old behaviour).
--  * ai_configs.allow_stage_ids: the pipeline stages the WhatsApp and Messenger
--    AI may move a lead's open deal into (same idea as Instagram's own list).
--    Empty = the AI never moves deals (the old behaviour).
--  * messenger_conversations.contact_id: the CRM contact a Messenger chat became
--    once the person gave a phone number.
--
-- Columns only, no new tables, so no new GRANTs and no redeem_invitation change.

ALTER TABLE facebook_leads_config
  ADD COLUMN IF NOT EXISTS lead_pipeline_id uuid REFERENCES pipelines(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS lead_stage_id uuid REFERENCES pipeline_stages(id) ON DELETE SET NULL;

ALTER TABLE ai_configs
  ADD COLUMN IF NOT EXISTS allow_stage_ids uuid[] NOT NULL DEFAULT '{}';

ALTER TABLE messenger_conversations
  ADD COLUMN IF NOT EXISTS contact_id uuid REFERENCES contacts(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_messenger_conversations_contact
  ON messenger_conversations(contact_id) WHERE contact_id IS NOT NULL;
