-- ============================================================
-- 106_launch_offer.sql
--
-- The launch offer (see src/lib/billing/offers.ts):
--   * account_subscriptions remembers which offer an account is on, when it started and the
--     setup fee it paid, so the 45-day setup-fee credit can be worked out later.
--   * The free trial is switched off: new accounts start with 0 trial days (the short grace
--     period still applies). It stays a platform setting the owner can change in Admin.
-- Additive. Existing accounts and their trials are untouched.
-- ============================================================

ALTER TABLE account_subscriptions
  ADD COLUMN IF NOT EXISTS offer TEXT CHECK (offer IN ('start', 'best_value', 'upgraded')),
  ADD COLUMN IF NOT EXISTS offer_started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS setup_fee_inr INTEGER NOT NULL DEFAULT 0 CHECK (setup_fee_inr >= 0),
  ADD COLUMN IF NOT EXISTS setup_fee_paid_at TIMESTAMPTZ;

UPDATE platform_settings SET trial_days = 0 WHERE id;
