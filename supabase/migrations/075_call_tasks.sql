-- ============================================================
-- 075_call_tasks
--
-- Auto follow-up for missed inbound WhatsApp voice calls (074):
--
--   * tasks            — generic account-scoped follow-up/to-do, reusable
--                        beyond calls (manual tasks, future triggers).
--   * notifications    — widened with a 'call_task_created' type so the
--                        assigned agent gets an immediate heads-up
--                        ("reminder") in addition to the task itself.
--   * trigger on calls — the moment an inbound call's status becomes
--                        'missed', create exactly one open task + one
--                        notification for it (idempotent: a unique index
--                        on tasks(source_call_id) stops a webhook retry
--                        from creating a second task for the same call).
--
-- Scope note: only MISSED inbound calls create a task. An answered
-- inbound call is already handled live by whoever picked up, so it
-- doesn't need a follow-up — tell me if every inbound call (answered or
-- not) should get one instead and I'll widen the trigger condition.
--
-- Same rules as every tenant table: RLS by account membership; SaaS
-- read-only mode (062) applies to signed-in writes; webhook writes use
-- the service role. Additive only.
-- ============================================================

-- ------------------------------------------------------------
-- Tasks
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tasks (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  contact_id      UUID REFERENCES contacts(id) ON DELETE CASCADE,
  conversation_id UUID REFERENCES conversations(id) ON DELETE SET NULL,
  title           TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  description     TEXT CHECK (description IS NULL OR char_length(description) <= 2000),
  due_at          TIMESTAMPTZ,
  status          TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'snoozed')),
  -- NULL = unassigned; visible to the whole account, any agent can claim it.
  assigned_to     UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  source          TEXT NOT NULL DEFAULT 'manual'
                    CHECK (source IN ('manual', 'call_missed', 'call_inbound', 'call_callback_request')),
  -- Set only when `source` is one of the call_* values. The unique index
  -- below is what makes the auto-create trigger idempotent.
  source_call_id  UUID REFERENCES calls(id) ON DELETE SET NULL,
  completed_at    TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tasks_account_status_due
  ON tasks(account_id, status, due_at);
CREATE INDEX IF NOT EXISTS idx_tasks_assigned
  ON tasks(assigned_to, status) WHERE assigned_to IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_tasks_source_call
  ON tasks(source_call_id) WHERE source_call_id IS NOT NULL;

ALTER TABLE tasks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tasks_select ON tasks;
CREATE POLICY tasks_select ON tasks
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));
DROP POLICY IF EXISTS tasks_insert ON tasks;
CREATE POLICY tasks_insert ON tasks
  FOR INSERT TO authenticated WITH CHECK (is_account_member(account_id, 'agent'));
DROP POLICY IF EXISTS tasks_update ON tasks;
CREATE POLICY tasks_update ON tasks
  FOR UPDATE TO authenticated
  USING (is_account_member(account_id, 'agent')) WITH CHECK (is_account_member(account_id, 'agent'));
DROP POLICY IF EXISTS tasks_delete ON tasks;
CREATE POLICY tasks_delete ON tasks
  FOR DELETE TO authenticated USING (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS saas_writable_insert ON tasks;
CREATE POLICY saas_writable_insert ON tasks
  AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (public.account_is_writable(account_id));
DROP POLICY IF EXISTS saas_writable_update ON tasks;
CREATE POLICY saas_writable_update ON tasks
  AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.account_is_writable(account_id)) WITH CHECK (public.account_is_writable(account_id));

GRANT SELECT, INSERT, UPDATE, DELETE ON tasks TO authenticated;
GRANT ALL ON tasks TO service_role;

DROP TRIGGER IF EXISTS update_tasks_updated_at ON tasks;
CREATE TRIGGER update_tasks_updated_at
  BEFORE UPDATE ON tasks FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- ------------------------------------------------------------
-- Widen notifications.type (last widened in 073) to add the
-- "reminder" notification for an auto-created call task.
-- ------------------------------------------------------------
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('conversation_assigned', 'ai_knowledge_gap', 'call_task_created'));

-- ------------------------------------------------------------
-- Trigger: missed inbound call -> one task + one notification.
-- SECURITY DEFINER because the webhook path runs as service_role,
-- which (correctly) has no notifications/tasks INSERT policy of its
-- own beyond the blanket service_role grant — this keeps the logic in
-- one place rather than duplicating it in the webhook route.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_missed_call()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_contact_name   TEXT;
  v_assigned_agent UUID;
  v_task_id        UUID;
BEGIN
  IF NEW.direction <> 'inbound' OR NEW.status <> 'missed' THEN
    RETURN NEW;
  END IF;
  -- Only fire on the transition INTO missed, not every subsequent
  -- webhook retry that re-delivers the same status.
  IF TG_OP = 'UPDATE' AND OLD.status = 'missed' THEN
    RETURN NEW;
  END IF;

  SELECT name INTO v_contact_name FROM contacts WHERE id = NEW.contact_id;
  IF NEW.conversation_id IS NOT NULL THEN
    SELECT assigned_agent_id INTO v_assigned_agent
    FROM conversations WHERE id = NEW.conversation_id;
  END IF;

  INSERT INTO tasks (
    account_id, contact_id, conversation_id, title, description,
    due_at, assigned_to, source, source_call_id
  ) VALUES (
    NEW.account_id, NEW.contact_id, NEW.conversation_id,
    'Call back ' || COALESCE(v_contact_name, 'contact'),
    'Missed WhatsApp voice call.',
    NOW(), v_assigned_agent, 'call_missed', NEW.id
  )
  ON CONFLICT (source_call_id) WHERE source_call_id IS NOT NULL DO NOTHING
  RETURNING id INTO v_task_id;

  -- v_task_id is NULL on a conflict (already handled) — skip the
  -- notification too so a retry can't double-notify.
  IF v_task_id IS NOT NULL AND v_assigned_agent IS NOT NULL THEN
    INSERT INTO notifications (
      account_id, user_id, type, conversation_id, contact_id, title, body
    ) VALUES (
      NEW.account_id, v_assigned_agent, 'call_task_created', NEW.conversation_id,
      NEW.contact_id, 'Missed call from ' || COALESCE(v_contact_name, 'a contact'),
      'Tap to call back.'
    );
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.handle_missed_call() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.handle_missed_call() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.handle_missed_call() TO service_role, authenticated;

DROP TRIGGER IF EXISTS trg_handle_missed_call ON calls;
CREATE TRIGGER trg_handle_missed_call
  AFTER INSERT OR UPDATE OF status ON calls
  FOR EACH ROW EXECUTE FUNCTION public.handle_missed_call();
