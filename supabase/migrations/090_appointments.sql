-- ============================================================
-- 090_appointments
--
-- Appointment booking for the AI agent and the team.
--
--   * appointment_settings — one row per account: whether booking is on,
--                            the business time zone, opening hours per
--                            weekday, slot length, how many bookings may
--                            overlap, minimum notice and how far ahead
--                            people can book, and the reminder lead time.
--   * appointments         — each booking: contact, service, start and end,
--                            status and the channel that made it.
--   * book_appointment()   — the only way to create a booking. It takes a
--                            per-account lock, rejects overlaps beyond the
--                            account's capacity and a second booking for
--                            the same contact at the same time, and inserts.
--                            Server-side only (service role).
--
-- Same rules as every tenant table: RLS by account membership, additive,
-- updated_at triggers, CHECK constraints.
-- ============================================================

CREATE TABLE IF NOT EXISTS appointment_settings (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id            UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  enabled               BOOLEAN NOT NULL DEFAULT FALSE,
  timezone              TEXT NOT NULL DEFAULT 'Asia/Kolkata'
                        CHECK (char_length(timezone) BETWEEN 1 AND 64),
  -- {"mon":[["09:00","18:00"]], "tue":[...], ...}; a missing day is closed.
  hours                 JSONB NOT NULL DEFAULT '{}'::jsonb
                        CHECK (jsonb_typeof(hours) = 'object'),
  slot_minutes          INTEGER NOT NULL DEFAULT 60 CHECK (slot_minutes BETWEEN 15 AND 480),
  capacity              INTEGER NOT NULL DEFAULT 1 CHECK (capacity BETWEEN 1 AND 20),
  min_notice_hours      INTEGER NOT NULL DEFAULT 2 CHECK (min_notice_hours BETWEEN 0 AND 168),
  max_days_ahead        INTEGER NOT NULL DEFAULT 14 CHECK (max_days_ahead BETWEEN 1 AND 60),
  reminder_hours_before INTEGER NOT NULL DEFAULT 24 CHECK (reminder_hours_before BETWEEN 1 AND 72),
  reminders_enabled     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_appointment_settings_account
  ON appointment_settings(account_id);

CREATE TABLE IF NOT EXISTS appointments (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id           UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  contact_id           UUID NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  service              TEXT NOT NULL DEFAULT '' CHECK (char_length(service) <= 80),
  starts_at            TIMESTAMPTZ NOT NULL,
  ends_at              TIMESTAMPTZ NOT NULL,
  status               TEXT NOT NULL DEFAULT 'booked'
                       CHECK (status IN ('booked', 'confirmed', 'cancelled', 'completed', 'no_show')),
  source               TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('ai', 'manual')),
  channel              TEXT NOT NULL DEFAULT '' CHECK (char_length(channel) <= 20),
  notes                TEXT NOT NULL DEFAULT '' CHECK (char_length(notes) <= 500),
  reminder_sent_at     TIMESTAMPTZ,
  confirmation_sent_at TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT appointments_end_after_start CHECK (ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS idx_appointments_account_start
  ON appointments(account_id, starts_at);
CREATE INDEX IF NOT EXISTS idx_appointments_contact
  ON appointments(contact_id, starts_at);
CREATE INDEX IF NOT EXISTS idx_appointments_reminder_due
  ON appointments(starts_at)
  WHERE status IN ('booked', 'confirmed') AND reminder_sent_at IS NULL;

ALTER TABLE appointment_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS appointment_settings_select ON appointment_settings;
CREATE POLICY appointment_settings_select ON appointment_settings
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));
DROP POLICY IF EXISTS appointment_settings_insert ON appointment_settings;
CREATE POLICY appointment_settings_insert ON appointment_settings
  FOR INSERT TO authenticated WITH CHECK (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS appointment_settings_update ON appointment_settings;
CREATE POLICY appointment_settings_update ON appointment_settings
  FOR UPDATE TO authenticated
  USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));

-- Members read bookings; every write goes through the server (service role),
-- so the overlap rules in book_appointment() cannot be skipped.
ALTER TABLE appointments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS appointments_select ON appointments;
CREATE POLICY appointments_select ON appointments
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));

DROP TRIGGER IF EXISTS appointment_settings_updated_at ON appointment_settings;
CREATE TRIGGER appointment_settings_updated_at
  BEFORE UPDATE ON appointment_settings
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS appointments_updated_at ON appointments;
CREATE TRIGGER appointments_updated_at
  BEFORE UPDATE ON appointments
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- Create one booking, or return NULL when the slot is taken. A transaction-level
-- advisory lock per account makes the capacity check and the insert atomic, so
-- two people asking for the last slot at the same moment cannot both get it.
CREATE OR REPLACE FUNCTION public.book_appointment(
  p_account_id UUID,
  p_contact_id UUID,
  p_service    TEXT,
  p_starts_at  TIMESTAMPTZ,
  p_ends_at    TIMESTAMPTZ,
  p_capacity   INTEGER,
  p_source     TEXT,
  p_channel    TEXT,
  p_notes      TEXT
) RETURNS UUID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_taken INTEGER;
  v_id    UUID;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM contacts WHERE id = p_contact_id AND account_id = p_account_id) THEN
    RAISE EXCEPTION 'contact does not belong to the account';
  END IF;
  IF p_ends_at <= p_starts_at THEN
    RAISE EXCEPTION 'appointment must end after it starts';
  END IF;
  IF p_capacity IS NULL OR p_capacity < 1 THEN
    RAISE EXCEPTION 'capacity must be at least 1';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('appointments:' || p_account_id::text, 0));

  -- The same person cannot hold two overlapping bookings.
  IF EXISTS (
    SELECT 1 FROM appointments
    WHERE account_id = p_account_id AND contact_id = p_contact_id
      AND status IN ('booked', 'confirmed')
      AND starts_at < p_ends_at AND ends_at > p_starts_at
  ) THEN
    RETURN NULL;
  END IF;

  SELECT count(*) INTO v_taken FROM appointments
  WHERE account_id = p_account_id
    AND status IN ('booked', 'confirmed')
    AND starts_at < p_ends_at AND ends_at > p_starts_at;
  IF v_taken >= p_capacity THEN
    RETURN NULL;
  END IF;

  INSERT INTO appointments (account_id, contact_id, service, starts_at, ends_at, source, channel, notes)
  VALUES (
    p_account_id, p_contact_id, COALESCE(p_service, ''), p_starts_at, p_ends_at,
    COALESCE(p_source, 'manual'), COALESCE(p_channel, ''), COALESCE(p_notes, '')
  )
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.book_appointment(UUID, UUID, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, INTEGER, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.book_appointment(UUID, UUID, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, INTEGER, TEXT, TEXT, TEXT) TO service_role;

-- The Instagram AI action log must accept every action the agent can take. 070 listed
-- the actions known at the time; qualification (088) and booking (090) added three more,
-- whose log rows would otherwise be rejected by the CHECK.
ALTER TABLE instagram_ai_actions
  DROP CONSTRAINT IF EXISTS instagram_ai_actions_action_check;
ALTER TABLE instagram_ai_actions
  ADD CONSTRAINT instagram_ai_actions_action_check
  CHECK (action IN (
    'reply', 'capture_phone', 'add_note', 'handoff', 'blocked',
    'tag_contact', 'move_deal', 'draft',
    'save_answer', 'ready_to_book', 'book_appointment'
  ));
