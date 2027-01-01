-- ============================================================
-- 125_call_list
--
-- The call list (/call-list) shows which leads to call now, worked out from
-- their chats, form answers and lead questions. What the team did about each
-- one is kept here: the result of the call, a comment, who and when. A lead
-- without a phone number is only a chat, so the chat tables hold the same.
--
-- Columns only: no new table, so no new GRANTs and no redeem_invitation
-- change. Safe to run more than once.
-- ============================================================
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['contacts', 'instagram_conversations', 'messenger_conversations'] LOOP
    EXECUTE format(
      'ALTER TABLE %I
         ADD COLUMN IF NOT EXISTS follow_up_status TEXT
           CHECK (follow_up_status IS NULL OR follow_up_status IN (''no_answer'', ''call_later'', ''booked'', ''visited'', ''not_interested'')),
         ADD COLUMN IF NOT EXISTS follow_up_note TEXT CHECK (follow_up_note IS NULL OR char_length(follow_up_note) <= 1000),
         ADD COLUMN IF NOT EXISTS follow_up_at TIMESTAMPTZ,
         ADD COLUMN IF NOT EXISTS follow_up_by UUID REFERENCES auth.users(id) ON DELETE SET NULL',
      tbl);
  END LOOP;
END $$;
