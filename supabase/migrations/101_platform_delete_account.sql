-- ============================================================
-- 101_platform_delete_account
--
-- Adds a real, permanent "delete this business" action for the platform
-- super-admin console. Until now /admin could only suspend, comp, change
-- plan or extend trial — nothing actually removed an account's data.
--
--   platform_delete_account(target_account_id)
--     * Deletes the `accounts` row. Every tenant table carries
--       `account_id ... REFERENCES accounts(id) ON DELETE CASCADE`
--       (set up in 017_account_sharing and every migration since), so
--       this alone removes all of that business's contacts, messages,
--       conversations, broadcasts, subscriptions, payments, etc.
--     * Then deletes the `auth.users` row for every member who was ONLY
--       on this account, so their login is gone too — not just their
--       profile. `accounts.owner_user_id` is `ON DELETE RESTRICT`, which
--       is exactly why the account row must go first.
--     * A member who (unusually) still has another account or profile
--       afterwards has their auth user left alone and is reported back
--       as "skipped", rather than risk locking them out of something
--       else.
--     * Executed as the service role only (no GRANT to `authenticated`)
--       and called exclusively from the platform-admin API route, which
--       already requires PLATFORM_ADMIN_EMAILS and writes to
--       platform_audit_log. There is deliberately no path for a business
--       to delete itself this way.
--
-- Nothing about this is reversible. The API route is the only caller and
-- is expected to confirm with the admin before invoking it.
-- ============================================================

CREATE OR REPLACE FUNCTION public.platform_delete_account(target_account_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account_name   TEXT;
  v_member_ids     UUID[];
  v_deleted_users  UUID[] := ARRAY[]::UUID[];
  v_skipped_users  UUID[] := ARRAY[]::UUID[];
  v_user_id        UUID;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'platform_delete_account: service role only' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT name INTO v_account_name FROM accounts WHERE id = target_account_id;
  IF v_account_name IS NULL THEN
    RAISE EXCEPTION 'account_not_found: %', target_account_id USING ERRCODE = 'no_data_found';
  END IF;

  SELECT COALESCE(array_agg(DISTINCT user_id), ARRAY[]::UUID[])
    INTO v_member_ids
    FROM profiles
    WHERE account_id = target_account_id;

  -- Cascades through every tenant table (contacts, conversations,
  -- messages, broadcasts, subscriptions, payments, profiles, ...).
  DELETE FROM accounts WHERE id = target_account_id;

  -- Now safe: owner_user_id's RESTRICT no longer has anything pointing
  -- at it for this account. Still guard per-user in case they are (or
  -- became) a member of some other account in the meantime.
  FOREACH v_user_id IN ARRAY v_member_ids LOOP
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM profiles WHERE user_id = v_user_id)
         AND NOT EXISTS (SELECT 1 FROM accounts WHERE owner_user_id = v_user_id) THEN
        DELETE FROM auth.users WHERE id = v_user_id;
        v_deleted_users := array_append(v_deleted_users, v_user_id);
      ELSE
        v_skipped_users := array_append(v_skipped_users, v_user_id);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      -- Never let one stuck login abort the whole deletion; the account
      -- and its data are already gone by this point.
      RAISE WARNING 'platform_delete_account: could not delete auth user %: %', v_user_id, SQLERRM;
      v_skipped_users := array_append(v_skipped_users, v_user_id);
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'deleted_account_id', target_account_id,
    'deleted_account_name', v_account_name,
    'deleted_auth_users', to_jsonb(v_deleted_users),
    'skipped_auth_users', to_jsonb(v_skipped_users)
  );
END;
$$;
ALTER FUNCTION public.platform_delete_account(UUID) OWNER TO postgres;
-- Deliberately no GRANT to `authenticated` — service role (platformDb()) only.
GRANT EXECUTE ON FUNCTION public.platform_delete_account(UUID) TO service_role;
