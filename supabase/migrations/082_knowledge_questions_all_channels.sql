-- ============================================================
-- 082_knowledge_questions_all_channels.sql -- widen the knowledge-gap
-- channel check to cover every channel that actually logs one.
--
-- Migration 073 created `ai_knowledge_questions.channel` with
-- `CHECK (channel IN ('whatsapp', 'instagram'))`. Since then:
--   - migration 078 (Facebook Messenger auto-reply) started inserting
--     channel = 'messenger'
--   - the Plivo AI voice flow started inserting channel = 'voice_call'
--
-- Both inserts were silently rejected by this constraint (the
-- Supabase JS client doesn't throw on a PostgrestError unless the
-- caller checks `.error`, and neither call site did) -- so every
-- knowledge gap the AI hit on Messenger or on a voice call was lost:
-- never logged, never surfaced to the business owner, never folded
-- back into the knowledge base. The underlying knowledge base itself
-- (ai_knowledge_documents / ai_knowledge_chunks, migration 030) was
-- already account-wide and shared across all channels -- this was the
-- one piece that wasn't.
--
-- Idempotent -- safe to run multiple times.
-- ============================================================

ALTER TABLE ai_knowledge_questions DROP CONSTRAINT IF EXISTS ai_knowledge_questions_channel_check;
ALTER TABLE ai_knowledge_questions ADD CONSTRAINT ai_knowledge_questions_channel_check
  CHECK (channel IN ('whatsapp', 'instagram', 'messenger', 'voice_call'));
