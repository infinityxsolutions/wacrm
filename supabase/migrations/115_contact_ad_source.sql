-- 115: remember which ad a contact came from.
--
-- WhatsApp sends a `referral` object with the first message of a click-to-WhatsApp
-- chat. It was dropped, so chats could not be matched to the ad that paid for them.
-- These columns keep the latest ad the person came through.
--
-- Columns only on an existing table, so no new GRANTs and no redeem_invitation change.

ALTER TABLE contacts
  ADD COLUMN IF NOT EXISTS ad_id text,
  ADD COLUMN IF NOT EXISTS ad_headline text,
  ADD COLUMN IF NOT EXISTS ad_click_id text,
  ADD COLUMN IF NOT EXISTS ad_clicked_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_contacts_account_ad
  ON contacts(account_id, ad_id) WHERE ad_id IS NOT NULL;
