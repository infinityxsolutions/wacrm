-- ============================================================
-- 126_aftercare
--
-- After-visit care: once the team marks an appointment "completed", the
-- patient or customer gets, on WhatsApp and only with an approved template:
--   * a check-in the next day   (treatment_check_in),
--   * a review request a few days later (review_request),
--   * a recall when they are due back (checkup_recall), e.g. 6 months on.
-- All of it is off until the owner switches it on, per business.
--
-- Columns only on existing tables: no new table, so no new GRANTs and no
-- redeem_invitation change. Safe to run more than once.
--
--   appointment_settings.*  the switches and timings
--   appointments.completed_at          when the visit was marked completed
--   appointments.checkin_sent_at ...   each message is sent at most once per visit
-- ============================================================

ALTER TABLE appointment_settings
  ADD COLUMN IF NOT EXISTS aftercare_enabled   BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS checkin_after_hours INTEGER NOT NULL DEFAULT 24
    CHECK (checkin_after_hours BETWEEN 1 AND 168),
  ADD COLUMN IF NOT EXISTS review_enabled      BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS review_after_hours  INTEGER NOT NULL DEFAULT 72
    CHECK (review_after_hours BETWEEN 1 AND 336),
  ADD COLUMN IF NOT EXISTS recall_enabled      BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS recall_after_days   INTEGER NOT NULL DEFAULT 180
    CHECK (recall_after_days BETWEEN 30 AND 730);

ALTER TABLE appointments
  ADD COLUMN IF NOT EXISTS completed_at     TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS checkin_sent_at  TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS review_sent_at   TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS recall_sent_at   TIMESTAMPTZ;

-- The scan for completed visits that still have a message to send.
CREATE INDEX IF NOT EXISTS idx_appointments_aftercare
  ON appointments(account_id, ends_at)
  WHERE status = 'completed';
