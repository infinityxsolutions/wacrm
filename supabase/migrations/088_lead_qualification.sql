-- ============================================================
-- 088_lead_qualification
--
-- Lead qualification for the AI agent.
--
--   * qualification_fields — the questions a business wants answered before
--                            a lead is worth a call or a booking (treatment,
--                            location, preferred time, ready to book, ...).
--                            Configured by account admins; the AI asks them
--                            one at a time and may only save an answer that
--                            matches the field's type.
--   * lead_qualification   — one row per contact: the answers so far, whether
--                            the person said they are ready to book, and the
--                            resulting score (0-100) and status. Written only
--                            by the server (service role) through
--                            save_lead_answer(), which merges atomically so
--                            two quick replies cannot overwrite each other.
--
-- Same rules as every tenant table: RLS by account membership, additive,
-- updated_at triggers, CHECK constraints.
-- ============================================================

CREATE TABLE IF NOT EXISTS qualification_fields (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  key         TEXT NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  label       TEXT NOT NULL CHECK (char_length(btrim(label)) BETWEEN 1 AND 60),
  question    TEXT NOT NULL DEFAULT '' CHECK (char_length(question) <= 200),
  kind        TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'choice', 'yesno')),
  choices     TEXT[] NOT NULL DEFAULT '{}'
              CHECK (cardinality(choices) <= 10),
  required    BOOLEAN NOT NULL DEFAULT TRUE,
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order  INTEGER NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 1000),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT qualification_fields_choice_has_choices
    CHECK (kind <> 'choice' OR cardinality(choices) >= 2)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_qualification_fields_key
  ON qualification_fields(account_id, key);
CREATE INDEX IF NOT EXISTS idx_qualification_fields_account
  ON qualification_fields(account_id, active, sort_order);

CREATE TABLE IF NOT EXISTS lead_qualification (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id     UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  contact_id     UUID NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  answers        JSONB NOT NULL DEFAULT '{}'::jsonb
                 CHECK (jsonb_typeof(answers) = 'object'),
  ready_to_book  BOOLEAN NOT NULL DEFAULT FALSE,
  score          INTEGER NOT NULL DEFAULT 0 CHECK (score BETWEEN 0 AND 100),
  status         TEXT NOT NULL DEFAULT 'new'
                 CHECK (status IN ('new', 'qualifying', 'qualified', 'ready')),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_lead_qualification_contact
  ON lead_qualification(contact_id);
CREATE INDEX IF NOT EXISTS idx_lead_qualification_account_status
  ON lead_qualification(account_id, status);

ALTER TABLE qualification_fields ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS qualification_fields_select ON qualification_fields;
CREATE POLICY qualification_fields_select ON qualification_fields
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));
DROP POLICY IF EXISTS qualification_fields_insert ON qualification_fields;
CREATE POLICY qualification_fields_insert ON qualification_fields
  FOR INSERT TO authenticated WITH CHECK (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS qualification_fields_update ON qualification_fields;
CREATE POLICY qualification_fields_update ON qualification_fields
  FOR UPDATE TO authenticated
  USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS qualification_fields_delete ON qualification_fields;
CREATE POLICY qualification_fields_delete ON qualification_fields
  FOR DELETE TO authenticated USING (is_account_member(account_id, 'admin'));

-- Members read answers; only the server writes them.
ALTER TABLE lead_qualification ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS lead_qualification_select ON lead_qualification;
CREATE POLICY lead_qualification_select ON lead_qualification
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));

DROP TRIGGER IF EXISTS qualification_fields_updated_at ON qualification_fields;
CREATE TRIGGER qualification_fields_updated_at
  BEFORE UPDATE ON qualification_fields
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS lead_qualification_updated_at ON lead_qualification;
CREATE TRIGGER lead_qualification_updated_at
  BEFORE UPDATE ON lead_qualification
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- Atomically merge one answer (and/or the ready flag) for a contact and store
-- the score and status the caller computed. Server-side only: the contact must
-- belong to the account, and the answer value is capped.
CREATE OR REPLACE FUNCTION public.save_lead_answer(
  p_account_id UUID,
  p_contact_id UUID,
  p_key        TEXT,
  p_value      TEXT,
  p_ready      BOOLEAN,
  p_score      INTEGER,
  p_status     TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_row lead_qualification%ROWTYPE;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM contacts WHERE id = p_contact_id AND account_id = p_account_id) THEN
    RAISE EXCEPTION 'contact does not belong to the account';
  END IF;
  IF p_key IS NOT NULL AND char_length(p_key) > 40 THEN
    RAISE EXCEPTION 'answer key too long';
  END IF;
  IF p_value IS NOT NULL AND char_length(p_value) > 200 THEN
    RAISE EXCEPTION 'answer too long';
  END IF;

  INSERT INTO lead_qualification (account_id, contact_id, answers, ready_to_book, score, status)
  VALUES (
    p_account_id, p_contact_id,
    CASE WHEN p_key IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(p_key, p_value) END,
    COALESCE(p_ready, FALSE), p_score, p_status
  )
  ON CONFLICT (contact_id) DO UPDATE SET
    answers       = CASE WHEN p_key IS NULL THEN lead_qualification.answers
                         ELSE lead_qualification.answers || jsonb_build_object(p_key, p_value) END,
    ready_to_book = COALESCE(p_ready, lead_qualification.ready_to_book),
    score         = p_score,
    status        = p_status
  RETURNING * INTO v_row;

  RETURN to_jsonb(v_row);
END;
$$;
REVOKE ALL ON FUNCTION public.save_lead_answer(UUID, UUID, TEXT, TEXT, BOOLEAN, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_lead_answer(UUID, UUID, TEXT, TEXT, BOOLEAN, INTEGER, TEXT) TO service_role;
