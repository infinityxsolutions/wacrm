-- ============================================================
-- 113_grants_appointments_qualification
--
-- Migrations 088 (lead qualification) and 090 (appointments) created
-- tables with row-level-security policies but no GRANT statements, the
-- same gap 107 fixed for four other tables. On this project new tables are
-- not granted to the API roles by default, so signed-in users could not
-- read or save them at all: Appointments and Lead questions showed
-- "Could not load" in every account, and saving booking settings failed
-- with a server error.
--
-- This grants exactly what each table's existing policies already allow,
-- and nothing more; row-level security still decides which rows, for
-- which accounts and roles. Writes the policies do not allow (for example
-- inserting appointments) stay with the server role, as designed.
--
-- Additive and safe to run more than once (a repeated GRANT changes nothing).
-- No new tables, so redeem_invitation is unchanged.
-- ============================================================

-- 088_lead_qualification
GRANT SELECT, INSERT, UPDATE, DELETE ON qualification_fields TO authenticated;
GRANT SELECT ON lead_qualification TO authenticated;
GRANT ALL ON qualification_fields TO service_role;
GRANT ALL ON lead_qualification TO service_role;

-- 090_appointments
GRANT SELECT, INSERT, UPDATE ON appointment_settings TO authenticated;
GRANT SELECT ON appointments TO authenticated;
GRANT ALL ON appointment_settings TO service_role;
GRANT ALL ON appointments TO service_role;
