-- Behaviour checks for migration 118: one login, a different business per
-- sign-in session, with tenants kept apart. Runs in one transaction and
-- rolls back. Any wrong answer raises.
BEGIN;

INSERT INTO auth.users (id, email) VALUES
  ('00000000-0000-4000-a000-000000000001', 'boss@example.test'),
  ('00000000-0000-4000-a000-000000000002', 'client@example.test'),
  ('00000000-0000-4000-a000-000000000003', 'stranger@example.test');

CREATE TEMP TABLE t AS
SELECT
  (SELECT account_id FROM profiles WHERE user_id = '00000000-0000-4000-a000-000000000001') AS home,
  (SELECT account_id FROM profiles WHERE user_id = '00000000-0000-4000-a000-000000000002') AS client,
  (SELECT account_id FROM profiles WHERE user_id = '00000000-0000-4000-a000-000000000003') AS other,
  gen_random_uuid() AS second;
GRANT SELECT ON t TO authenticated, anon;

INSERT INTO accounts (id, name, owner_user_id, parent_account_id)
SELECT second, 'Second business', '00000000-0000-4000-a000-000000000001', home FROM t;
INSERT INTO contacts (account_id, user_id, name, phone)
SELECT a, '00000000-0000-4000-a000-000000000001', n, p FROM t,
  LATERAL (VALUES (home, 'in-home', '1001'), (second, 'in-second', '1002'),
                  (client, 'in-client', '1003'), (other, 'in-other', '1004')) v(a, n, p);

CREATE FUNCTION pg_temp.login(u TEXT, s TEXT) RETURNS VOID LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims',
    json_build_object('sub', u, 'role', 'authenticated', 'session_id', s)::text, true);
$$;
CREATE FUNCTION pg_temp.expect(label TEXT, got TEXT, want TEXT) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  IF got IS DISTINCT FROM want THEN
    RAISE EXCEPTION 'FAILED %: got %, want %', label, got, want;
  END IF;
  RAISE NOTICE 'ok: %', label;
END $$;
-- is_account_member() repeats the rule of current_account_membership(); they must agree.
CREATE FUNCTION pg_temp.agree() RETURNS TEXT LANGUAGE sql AS $$
  SELECT bool_and(is_account_member(a.id, r.r) = coalesce(
    (SELECT m.account_id = a.id AND
       array_position(ARRAY['viewer','agent','admin','owner'], m.account_role::text)
       >= array_position(ARRAY['viewer','agent','admin','owner'], r.r::text) FROM my_membership m), false))::text
  FROM (SELECT unnest(ARRAY[home, second, client, other]) AS id FROM t) a,
       unnest(enum_range(NULL::account_role_enum)) r(r);
$$;
CREATE FUNCTION pg_temp.seen() RETURNS TEXT LANGUAGE sql AS $$
  SELECT coalesce(string_agg(name, ',' ORDER BY name), '') FROM contacts WHERE name LIKE 'in-%';
$$;

-- Browser A works in the second business, browser C (platform admin) in the client's.
INSERT INTO session_accounts (session_id, user_id, account_id, account_role)
SELECT 'aaaaaaaa-0000-4000-a000-000000000001'::uuid, '00000000-0000-4000-a000-000000000001'::uuid, second, 'owner'::account_role_enum FROM t
UNION ALL
SELECT 'cccccccc-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000001', client, 'admin' FROM t;

SET LOCAL ROLE authenticated;

SELECT pg_temp.login('00000000-0000-4000-a000-000000000001', 'aaaaaaaa-0000-4000-a000-000000000001');
SELECT pg_temp.expect('browser A sees only the second business', pg_temp.seen(), 'in-second');
SELECT pg_temp.expect('  both rules agree', pg_temp.agree(), 'true');
SELECT pg_temp.expect('browser A membership', (SELECT account_role::text FROM my_membership), 'owner');

SELECT pg_temp.login('00000000-0000-4000-a000-000000000001', 'bbbbbbbb-0000-4000-a000-000000000001');
SELECT pg_temp.expect('browser B, never switched, stays in the home account', pg_temp.seen(), 'in-home');
SELECT pg_temp.expect('  both rules agree', pg_temp.agree(), 'true');

SELECT pg_temp.login('00000000-0000-4000-a000-000000000001', 'cccccccc-0000-4000-a000-000000000001');
SELECT pg_temp.expect('browser C sees only the client', pg_temp.seen(), 'in-client');
SELECT pg_temp.expect('  both rules agree', pg_temp.agree(), 'true');
SELECT pg_temp.expect('browser C is admin, not owner', (SELECT is_account_member(client, 'owner')::text FROM t), 'false');

-- Writes land in, and only in, the session's business.
SELECT pg_temp.login('00000000-0000-4000-a000-000000000001', 'aaaaaaaa-0000-4000-a000-000000000001');
DO $$ BEGIN
  INSERT INTO contacts (account_id, user_id, name, phone)
  SELECT home, '00000000-0000-4000-a000-000000000001', 'x', '2001' FROM t;
  RAISE EXCEPTION 'FAILED: browser A wrote into the home account';
EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok: browser A cannot write to the home account';
END $$;
INSERT INTO contacts (account_id, user_id, name, phone)
SELECT second, '00000000-0000-4000-a000-000000000001', 'in-second2', '2002' FROM t;
SELECT pg_temp.expect('browser A writes to its own business', pg_temp.seen(), 'in-second,in-second2');

-- File storage follows the session.
INSERT INTO storage.objects (bucket_id, name) SELECT 'chat-media', 'account-' || second || '/a.jpg' FROM t;
DO $$ BEGIN
  INSERT INTO storage.objects (bucket_id, name) SELECT 'chat-media', 'account-' || home || '/a.jpg' FROM t;
  RAISE EXCEPTION 'FAILED: file written to another business';
EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok: files stay in the session business';
END $$;

-- Dashboard, presence.
SELECT touch_presence('online');
RESET ROLE;
SELECT pg_temp.expect('presence follows the session',
  (SELECT (p.account_id = t.second)::text FROM member_presence p, t WHERE p.user_id = '00000000-0000-4000-a000-000000000001'), 'true');
SET LOCAL ROLE authenticated;
SELECT dashboard_overview(7, 'UTC') IS NOT NULL;

-- Someone else presenting that session id gets their own account, nothing more.
SELECT pg_temp.login('00000000-0000-4000-a000-000000000003', 'aaaaaaaa-0000-4000-a000-000000000001');
SELECT pg_temp.expect('another person cannot use the session row', pg_temp.seen(), 'in-other');
SELECT pg_temp.expect('  both rules agree', pg_temp.agree(), 'true');

-- Browsers can neither read nor forge the table.
DO $$ BEGIN
  INSERT INTO session_accounts SELECT gen_random_uuid(), '00000000-0000-4000-a000-000000000003', client, 'admin' FROM t;
  RAISE EXCEPTION 'FAILED: a browser forged a session row';
EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok: a browser cannot write session rows';
END $$;
DO $$ BEGIN
  PERFORM 1 FROM session_accounts;
  RAISE EXCEPTION 'FAILED: a browser read session rows';
EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok: a browser cannot read session rows';
END $$;
DO $$ BEGIN
  PERFORM remove_account_member('00000000-0000-4000-a000-000000000002');
  RAISE EXCEPTION 'FAILED: removed a member of another account';
EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok: member actions stay in the session business';
END $$;

-- No session id in the token (older token) falls back to the home account.
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a000-000000000001","role":"authenticated"}', true);
SELECT pg_temp.expect('token without a session id', pg_temp.seen(), 'in-home');
SELECT pg_temp.expect('  both rules agree', pg_temp.agree(), 'true');

-- Signed out: refused outright, or an empty list where the platform auto-grants tables to anon.
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
DO $$ BEGIN
  PERFORM pg_temp.expect('signed out sees nothing', pg_temp.seen(), '');
EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok: signed out is refused';
END $$;
RESET ROLE;

-- The owner can take a conversation in a business that is not their home account.
INSERT INTO conversations (account_id, user_id, contact_id, assigned_agent_id)
SELECT second, '00000000-0000-4000-a000-000000000001', (SELECT id FROM contacts WHERE name = 'in-second'),
       '00000000-0000-4000-a000-000000000001' FROM t;
SELECT pg_temp.expect('owner can be assigned in the second business',
  (SELECT (assigned_agent_id IS NOT NULL)::text FROM conversations c, t WHERE c.account_id = t.second), 'true');
UPDATE conversations SET assigned_agent_id = '00000000-0000-4000-a000-000000000003' WHERE account_id = (SELECT second FROM t);
SELECT pg_temp.expect('a stranger still cannot be assigned',
  (SELECT assigned_agent_id::text FROM conversations c, t WHERE c.account_id = t.second), '00000000-0000-4000-a000-000000000001');

-- Ownership given away: the old session row stops counting at once.
UPDATE accounts SET owner_user_id = '00000000-0000-4000-a000-000000000003' WHERE id = (SELECT second FROM t);
SET LOCAL ROLE authenticated;
SELECT pg_temp.login('00000000-0000-4000-a000-000000000001', 'aaaaaaaa-0000-4000-a000-000000000001');
SELECT pg_temp.expect('a former owner loses the business', pg_temp.seen(), 'in-home');
SELECT pg_temp.expect('  both rules agree', pg_temp.agree(), 'true');
RESET ROLE;

-- Moving the home account clears earlier choices.
UPDATE profiles SET account_id = (SELECT other FROM t), account_role = 'viewer'
WHERE user_id = '00000000-0000-4000-a000-000000000001';
SELECT pg_temp.expect('moving accounts clears session rows',
  (SELECT count(*)::text FROM session_accounts WHERE user_id = '00000000-0000-4000-a000-000000000001'), '0');

ROLLBACK;
