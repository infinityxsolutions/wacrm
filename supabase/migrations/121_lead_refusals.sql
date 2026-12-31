-- 121: remember when a lead turned us down.
--
-- "No thanks" and even "STOP" did not stop automatic follow-ups. A hard refusal
-- now sets the existing opted_out flag. A soft one ("no thanks, it's ok") is kept
-- here, so the lead gets one gentle follow-up about a month later and no more.
--
-- Columns only on an existing table, so no redeem_invitation change. Members can
-- already read the table (071); only the service role writes these columns.

ALTER TABLE nurture_contacts
  ADD COLUMN IF NOT EXISTS refusal TEXT CHECK (refusal IS NULL OR refusal IN ('soft', 'hard')),
  ADD COLUMN IF NOT EXISTS refused_at TIMESTAMPTZ;

-- The Instagram AI action log must accept the new action.
ALTER TABLE instagram_ai_actions
  DROP CONSTRAINT IF EXISTS instagram_ai_actions_action_check;
ALTER TABLE instagram_ai_actions
  ADD CONSTRAINT instagram_ai_actions_action_check
  CHECK (action IN (
    'reply', 'capture_phone', 'add_note', 'handoff', 'blocked',
    'tag_contact', 'move_deal', 'draft',
    'save_answer', 'ready_to_book', 'book_appointment', 'mark_refusal'
  ));
