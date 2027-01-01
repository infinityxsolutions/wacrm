-- ============================================================
-- 124_all_messages
--
-- The All messages page (/messages) lists every channel's chats in one
-- place and shows which ones need a person. Some need no answer at all
-- (a sales pitch, a stray emoji), so a teammate can mark a chat as done:
-- handled_at holds when. A later customer message makes it count again.
--
-- Also: a lead from a Click-to-WhatsApp ad is saved as 'whatsapp_ctwa'
-- since 123, and showed up as a second channel beside 'whatsapp_ad'.
-- lead_channel() now reports both as 'whatsapp_ad'.
--
-- Columns and one function only: no new table, so no new GRANTs and no
-- redeem_invitation change. Safe to run more than once.
-- ============================================================
ALTER TABLE conversations           ADD COLUMN IF NOT EXISTS handled_at TIMESTAMPTZ;
ALTER TABLE instagram_conversations ADD COLUMN IF NOT EXISTS handled_at TIMESTAMPTZ;
ALTER TABLE messenger_conversations ADD COLUMN IF NOT EXISTS handled_at TIMESTAMPTZ;
ALTER TABLE facebook_comments       ADD COLUMN IF NOT EXISTS handled_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION lead_channel(p_source TEXT, p_ad_id TEXT, p_ad_headline TEXT)
RETURNS TEXT
LANGUAGE sql IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN btrim(p_source) = 'whatsapp_ctwa' THEN 'whatsapp_ad'
    WHEN COALESCE(NULLIF(btrim(p_source), ''), 'whatsapp') = 'whatsapp'
         AND (p_ad_id IS NOT NULL OR p_ad_headline IS NOT NULL) THEN 'whatsapp_ad'
    ELSE COALESCE(NULLIF(btrim(p_source), ''), 'unknown')
  END;
$$;
