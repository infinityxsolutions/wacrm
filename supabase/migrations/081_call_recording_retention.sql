-- ============================================================
-- 081_call_recording_retention
--
-- 30-day retention for call recording audio (080). Plivo's own
-- recording storage is free for 90 days regardless, but the business
-- only wants recordings kept/playable in the CRM for 1 month — after
-- that the recording_url/duration are cleared (the call row itself,
-- its transcript, status, timestamps etc. are untouched and kept
-- indefinitely, same as every other call).
--
-- Implemented as a pg_cron job rather than app-side scheduling since
-- this needs to run regardless of whether the Next.js app/Railway
-- service is awake, and Supabase already runs Postgres continuously.
-- ============================================================

CREATE EXTENSION IF NOT EXISTS pg_cron;

CREATE OR REPLACE FUNCTION cleanup_old_call_recordings()
RETURNS void
LANGUAGE sql
AS $$
  UPDATE calls
  SET recording_url = NULL,
      recording_duration_seconds = NULL
  WHERE recording_url IS NOT NULL
    AND created_at < NOW() - INTERVAL '30 days';
$$;

-- Re-running this migration (idempotent install) must not create a
-- second daily job alongside the first.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'cleanup-old-call-recordings') THEN
    PERFORM cron.unschedule('cleanup-old-call-recordings');
  END IF;
END $$;

SELECT cron.schedule(
  'cleanup-old-call-recordings',
  '0 3 * * *', -- daily at 03:00 UTC (08:30 IST)
  $$ SELECT cleanup_old_call_recordings(); $$
);
