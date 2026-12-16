-- ============================================================
-- 087_plivo_whatsapp_number
--
-- Plivo's WhatsApp Calling is configured on the WhatsApp number as its
-- own resource (WhatsApp -> Numbers in the Plivo console), separate
-- from the PSTN voice number in plivo_config.plivo_phone_number — so
-- the inbound WhatsApp-call webhook needs its own number->account
-- lookup column rather than overloading the PSTN one.
-- ============================================================

ALTER TABLE plivo_config ADD COLUMN IF NOT EXISTS plivo_whatsapp_number TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_plivo_config_whatsapp_number
  ON plivo_config(plivo_whatsapp_number) WHERE plivo_whatsapp_number IS NOT NULL;
