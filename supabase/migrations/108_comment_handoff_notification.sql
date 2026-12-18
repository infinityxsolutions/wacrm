-- ============================================================
-- 108_comment_handoff_notification
--
-- A public Facebook comment the AI hands to a person (a complaint, a price
-- question it may not answer in public) used to appear only in the AI control
-- feed, so nobody was told. This widens notifications.type (last widened in
-- 075) with 'comment_handoff' so the owner gets an alert. Additive: every
-- existing type stays valid.
-- ============================================================
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('conversation_assigned', 'ai_knowledge_gap', 'call_task_created', 'comment_handoff'));
