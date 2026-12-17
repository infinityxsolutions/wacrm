-- ============================================================
-- 105_plan_voice_minutes.sql
--
-- Voice minutes become a real, enforced plan limit.
--   * Plans seeded with 0 voice minutes get a starting allowance (Growth 60,
--     Pro 200). Starter stays at 0. A value an admin already changed is kept.
--   * get_account_entitlements now counts minutes used this month: the
--     rounded-up total of Plivo call durations (AI call-backs and AI-answered
--     inbound calls). It was a constant 0 before.
-- Additive: the function is replaced with the same signature and shape.
-- ============================================================

UPDATE plans SET max_voice_minutes_monthly = 60  WHERE id = 'growth' AND max_voice_minutes_monthly = 0;
UPDATE plans SET max_voice_minutes_monthly = 200 WHERE id = 'pro'    AND max_voice_minutes_monthly = 0;

CREATE OR REPLACE FUNCTION public.get_account_entitlements(target_account_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sub   account_subscriptions%ROWTYPE;
  v_plan  plans%ROWTYPE;
  v_month TIMESTAMPTZ := date_trunc('month', NOW());
  v_grace INTEGER;
BEGIN
  -- Members may read their own account; the service role reads any.
  -- Inside SECURITY DEFINER, current_user is the function owner, so the
  -- caller is identified from the request's JWT role instead.
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND NOT is_account_member(target_account_id, 'viewer') THEN
    RAISE EXCEPTION 'not a member of this account' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO v_sub FROM account_subscriptions WHERE account_id = target_account_id;
  SELECT * INTO v_plan FROM plans
    WHERE id = COALESCE(v_sub.plan_id, (SELECT default_plan_id FROM platform_settings WHERE id), 'starter');
  SELECT COALESCE(grace_days, 3) INTO v_grace FROM platform_settings WHERE id;

  RETURN jsonb_build_object(
    'account_id', target_account_id,
    'plan', jsonb_build_object(
      'id', v_plan.id, 'name', v_plan.name, 'price_inr_monthly', v_plan.price_inr_monthly),
    'status', COALESCE(v_sub.status::text, 'active'),
    'is_comped', COALESCE(v_sub.is_comped, FALSE),
    'trial_ends_at', v_sub.trial_ends_at,
    'current_period_end', v_sub.current_period_end,
    'grace_days', COALESCE(v_grace, 3),
    'writable', account_is_writable(target_account_id),
    'limits', jsonb_build_object(
      'members', v_plan.max_members,
      'contacts', v_plan.max_contacts,
      'broadcast_messages_monthly', v_plan.max_broadcast_messages_monthly,
      'ai_replies_monthly', v_plan.max_ai_replies_monthly,
      'voice_minutes_monthly', v_plan.max_voice_minutes_monthly),
    'usage', jsonb_build_object(
      'members', (SELECT COUNT(*) FROM profiles WHERE account_id = target_account_id),
      'pending_invitations', (SELECT COUNT(*) FROM account_invitations
                               WHERE account_id = target_account_id
                                 AND accepted_at IS NULL AND expires_at > NOW()),
      'contacts', (SELECT COUNT(*) FROM contacts WHERE account_id = target_account_id),
      'broadcast_messages_monthly', (
        SELECT COUNT(*) FROM broadcast_recipients br
        JOIN broadcasts b ON b.id = br.broadcast_id
        WHERE b.account_id = target_account_id
          AND br.sent_at >= v_month),
      'ai_replies_monthly', (
        SELECT COUNT(*) FROM ai_usage_log
        WHERE account_id = target_account_id
          AND key_source = 'platform'
          AND created_at >= v_month),
      'voice_minutes_monthly', (
        SELECT COALESCE(CEIL(SUM(duration_seconds) / 60.0), 0)::INTEGER FROM calls
        WHERE account_id = target_account_id
          AND provider = 'plivo'
          AND created_at >= v_month))
  );
END;
$$;
ALTER FUNCTION public.get_account_entitlements(UUID) OWNER TO postgres;
GRANT EXECUTE ON FUNCTION public.get_account_entitlements(UUID) TO authenticated, service_role;
