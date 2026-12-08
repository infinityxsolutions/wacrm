-- ============================================================
-- 080_call_recordings
--
-- Call recording + playback for Plivo AI voice calls (076), surfaced
-- on the contact record's new "Calls" tab alongside the transcript
-- that already exists (calls.ai_transcript).
--
--   * calls.recording_url              — Plivo's hosted recording URL
--                                        (MP3), set once recording
--                                        finishes via the Record
--                                        callback. NULL until then, and
--                                        permanently NULL for a call
--                                        where recording failed/was off.
--   * calls.recording_duration_seconds — length of the recording itself,
--                                        kept separate from
--                                        duration_seconds (074, the
--                                        whole call leg) since Plivo's
--                                        recording starts a beat after
--                                        answer and can end a beat
--                                        before hangup.
--
-- Same rules as every tenant table: RLS already covers `calls` (074);
-- these are additive columns only, no new policies needed.
-- ============================================================

ALTER TABLE calls ADD COLUMN IF NOT EXISTS recording_url TEXT;
ALTER TABLE calls ADD COLUMN IF NOT EXISTS recording_duration_seconds INTEGER CHECK (recording_duration_seconds >= 0);
