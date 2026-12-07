-- ============================================================
-- 073_ai_knowledge_questions.sql -- Q&A knowledge-gap loop
--
-- When the AI auto-reply bot can't confidently answer a customer's
-- question because the knowledge base doesn't cover it, it hands the
-- thread off to a human AND logs the exact question here. The account
-- owner gets notified, answers once from Settings, and the answer is
-- folded into the knowledge base (as a new ai_knowledge_documents
-- entry) so the same question is answered automatically next time.
--
-- Idempotent -- safe to run multiple times.
-- ============================================================

CREATE TABLE IF NOT EXISTS ai_knowledge_questions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    channel text NOT NULL DEFAULT 'whatsapp' CHECK (channel IN ('whatsapp', 'instagram')),
    conversation_id uuid REFERENCES conversations(id) ON DELETE SET NULL,
    contact_id uuid REFERENCES contacts(id) ON DELETE SET NULL,
    question text NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'answered', 'dismissed')),
    answer text,
    answered_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
    answered_at timestamptz,
    -- Set once answered and folded into the knowledge base, so the UI
  -- can link back to the resulting document.
  document_id uuid REFERENCES ai_knowledge_documents(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  );

CREATE INDEX IF NOT EXISTS ai_knowledge_questions_account_status_idx
  ON ai_knowledge_questions (account_id, status, created_at DESC);

ALTER TABLE ai_knowledge_questions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_knowledge_questions_select ON ai_knowledge_questions;
CREATE POLICY ai_knowledge_questions_select ON ai_knowledge_questions FOR SELECT
  USING (is_account_member(account_id));

-- Only admin+ can answer/dismiss. No INSERT/DELETE policy for
-- `authenticated` -- rows are created exclusively by the service-role
-- auto-reply path, mirroring `notifications`.
DROP POLICY IF EXISTS ai_knowledge_questions_update ON ai_knowledge_questions;
CREATE POLICY ai_knowledge_questions_update ON ai_knowledge_questions FOR UPDATE
  USING (is_account_member(account_id, 'admin'));

-- Table-level grants -- RLS policies alone don't let `authenticated`
-- touch the table without these. No INSERT/DELETE for `authenticated`,
-- matching the comment above: rows are created exclusively by the
-- service-role auto-reply path.
GRANT SELECT, UPDATE ON ai_knowledge_questions TO authenticated;
GRANT ALL ON ai_knowledge_questions TO service_role;

-- ============================================================
-- Let the auto-reply bot's notifications reach the account owner.
-- ============================================================
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('conversation_assigned', 'ai_knowledge_gap'));

DO $$
BEGIN
  IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND tablename = 'ai_knowledge_questions'
    ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE ai_knowledge_questions;
  END IF;
END $$;
