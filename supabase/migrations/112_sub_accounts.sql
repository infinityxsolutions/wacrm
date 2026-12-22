-- ============================================================
-- 112_sub_accounts
--
-- Sub-accounts: the platform owner (e.g. an agency) can create a new
-- business under their own login, without a separate sign-up, and
-- optionally copy the setup of an existing business into it.
--
--   * accounts.parent_account_id — the account a sub-account was created
--     under. NULL for every ordinary (sign-up) account.
--   * One login may now own several accounts, but still only ONE primary
--     account (parent_account_id IS NULL). That keeps the old
--     "one account per user" rule for everything sign-up, invitations and
--     remove_account_member rely on, while sub-accounts can share an owner.
--   * create_sub_account(...) — service role only. Creates the account
--     (the 062 trigger adds its subscription row) and, when asked, copies
--     setup from a source account in the same transaction. Copied
--     automations are switched off and copied flows set to draft, so
--     nothing runs in the new business until someone reviews it.
--   * platform_delete_account is replaced so that deleting a business
--     never deletes the profile of a person who was only visiting it
--     (a platform admin switched into it, or the owner of a sub-account):
--     they are moved back to their primary account first. A parent that
--     still has sub-accounts cannot be deleted.
--
-- Never copied: contacts, conversations, messages, deals, broadcasts,
-- channel connections (WhatsApp, Instagram, Facebook, Plivo, Bolna,
-- email), API keys, AI provider keys, WhatsApp templates (they belong to
-- a WhatsApp number and need Meta approval per number), usage and logs.
-- ============================================================

ALTER TABLE public.accounts
  ADD COLUMN IF NOT EXISTS parent_account_id UUID REFERENCES public.accounts(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS idx_accounts_parent ON public.accounts(parent_account_id)
  WHERE parent_account_id IS NOT NULL;

-- One PRIMARY account per owner; sub-accounts may share an owner.
DROP INDEX IF EXISTS public.idx_accounts_one_per_owner;
CREATE UNIQUE INDEX IF NOT EXISTS idx_accounts_one_primary_per_owner
  ON public.accounts(owner_user_id)
  WHERE parent_account_id IS NULL;

-- Members may rename their account, but only the service role may change
-- where it sits in the account tree.
CREATE OR REPLACE FUNCTION public.enforce_account_parent_column()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.parent_account_id IS DISTINCT FROM OLD.parent_account_id
     AND current_user IN ('authenticated', 'anon')
  THEN
    RAISE EXCEPTION 'parent_account_id can only be changed by the platform'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION public.enforce_account_parent_column() OWNER TO postgres;

DROP TRIGGER IF EXISTS enforce_account_parent_column ON public.accounts;
CREATE TRIGGER enforce_account_parent_column
  BEFORE UPDATE ON public.accounts
  FOR EACH ROW EXECUTE FUNCTION public.enforce_account_parent_column();

-- ------------------------------------------------------------
-- create_sub_account
--
-- p_copy is a JSON object of booleans; missing keys count as false:
--   pipelines, tags, custom_fields, quick_replies, qualification,
--   automations, flows, ai_settings, appointments, knowledge, prices
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_sub_account(
  p_owner_user_id     UUID,
  p_parent_account_id UUID,
  p_name              TEXT,
  p_source_account_id UUID DEFAULT NULL,
  p_copy              JSONB DEFAULT '{}'::jsonb
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_name        TEXT := btrim(coalesce(p_name, ''));
  v_new_id      UUID;
  v_src_owner   UUID;
  v_map         JSONB := '{}'::jsonb;   -- old id (text) -> new id (text)
  v_counts      JSONB := '{}'::jsonb;
  r             RECORD;
  v_new_row_id  UUID;
  v_n           INT;
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'create_sub_account: service role only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF length(v_name) < 2 OR length(v_name) > 80 THEN
    RAISE EXCEPTION 'invalid_name: the business name must be 2 to 80 characters' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM accounts
    WHERE id = p_parent_account_id AND owner_user_id = p_owner_user_id AND parent_account_id IS NULL
  ) THEN
    RAISE EXCEPTION 'invalid_parent: the parent must be the owner''s primary account' USING ERRCODE = '22023';
  END IF;
  IF p_source_account_id IS NOT NULL THEN
    SELECT owner_user_id INTO v_src_owner FROM accounts WHERE id = p_source_account_id;
    IF v_src_owner IS NULL THEN
      RAISE EXCEPTION 'source_not_found' USING ERRCODE = 'no_data_found';
    END IF;
  END IF;

  INSERT INTO accounts (name, owner_user_id, parent_account_id)
  VALUES (v_name, p_owner_user_id, p_parent_account_id)
  RETURNING id INTO v_new_id;

  IF p_source_account_id IS NULL THEN
    RETURN jsonb_build_object('account_id', v_new_id, 'copied', v_counts);
  END IF;

  -- The source owner's user id inside copied configs becomes the new owner.
  v_map := v_map || jsonb_build_object(v_src_owner::text, p_owner_user_id::text);

  -- Tags
  IF coalesce((p_copy->>'tags')::boolean, false) THEN
    v_n := 0;
    FOR r IN SELECT * FROM tags WHERE account_id = p_source_account_id LOOP
      INSERT INTO tags (user_id, account_id, name, color)
      VALUES (p_owner_user_id, v_new_id, r.name, r.color)
      RETURNING id INTO v_new_row_id;
      v_map := v_map || jsonb_build_object(r.id::text, v_new_row_id::text);
      v_n := v_n + 1;
    END LOOP;
    v_counts := v_counts || jsonb_build_object('tags', v_n);
  END IF;

  -- Custom fields
  IF coalesce((p_copy->>'custom_fields')::boolean, false) THEN
    v_n := 0;
    FOR r IN SELECT * FROM custom_fields WHERE account_id = p_source_account_id LOOP
      INSERT INTO custom_fields (user_id, account_id, field_name, field_type, field_options)
      VALUES (p_owner_user_id, v_new_id, r.field_name, r.field_type, r.field_options)
      RETURNING id INTO v_new_row_id;
      v_map := v_map || jsonb_build_object(r.id::text, v_new_row_id::text);
      v_n := v_n + 1;
    END LOOP;
    v_counts := v_counts || jsonb_build_object('custom_fields', v_n);
  END IF;

  -- Pipelines and their stages
  IF coalesce((p_copy->>'pipelines')::boolean, false) THEN
    v_n := 0;
    FOR r IN SELECT * FROM pipelines WHERE account_id = p_source_account_id ORDER BY created_at LOOP
      INSERT INTO pipelines (user_id, account_id, name)
      VALUES (p_owner_user_id, v_new_id, r.name)
      RETURNING id INTO v_new_row_id;
      v_map := v_map || jsonb_build_object(r.id::text, v_new_row_id::text);
      v_n := v_n + 1;
    END LOOP;
    FOR r IN
      SELECT s.* FROM pipeline_stages s
      JOIN pipelines p ON p.id = s.pipeline_id
      WHERE p.account_id = p_source_account_id
    LOOP
      INSERT INTO pipeline_stages (pipeline_id, name, position, color)
      VALUES ((v_map->>r.pipeline_id::text)::uuid, r.name, r.position, r.color)
      RETURNING id INTO v_new_row_id;
      v_map := v_map || jsonb_build_object(r.id::text, v_new_row_id::text);
    END LOOP;
    v_counts := v_counts || jsonb_build_object('pipelines', v_n);
  END IF;

  -- Quick replies
  IF coalesce((p_copy->>'quick_replies')::boolean, false) THEN
    INSERT INTO quick_replies (account_id, user_id, title, kind, content_text, interactive_payload)
    SELECT v_new_id, p_owner_user_id, title, kind, content_text, interactive_payload
    FROM quick_replies WHERE account_id = p_source_account_id;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('quick_replies', v_n);
  END IF;

  -- Lead questions
  IF coalesce((p_copy->>'qualification')::boolean, false) THEN
    INSERT INTO qualification_fields (account_id, key, label, question, kind, choices, required, active, sort_order)
    SELECT v_new_id, key, label, question, kind, choices, required, active, sort_order
    FROM qualification_fields WHERE account_id = p_source_account_id;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('qualification', v_n);
  END IF;

  -- Knowledge base (documents only; the app re-indexes chunks on demand)
  IF coalesce((p_copy->>'knowledge')::boolean, false) THEN
    INSERT INTO ai_knowledge_documents (account_id, created_by, title, content)
    SELECT v_new_id, p_owner_user_id, title, content
    FROM ai_knowledge_documents WHERE account_id = p_source_account_id;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('knowledge', v_n);
  END IF;

  -- Price list (minimum prices included: both accounts belong to the platform owner)
  IF coalesce((p_copy->>'prices')::boolean, false) THEN
    INSERT INTO price_items (account_id, name, details, max_price_minor, min_price_minor, active)
    SELECT v_new_id, name, details, max_price_minor, min_price_minor, active
    FROM price_items WHERE account_id = p_source_account_id;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('prices', v_n);
  END IF;

  -- AI agent behaviour. Never the provider keys, the handoff person or the
  -- business instructions (those describe the source business).
  IF coalesce((p_copy->>'ai_settings')::boolean, false) THEN
    INSERT INTO ai_configs (account_id, created_by, provider, model, base_url, use_platform_key,
                            is_active, auto_reply_enabled, auto_reply_max_per_conversation, nurture_enabled)
    SELECT v_new_id, p_owner_user_id, provider, model,
           CASE WHEN use_platform_key THEN base_url ELSE NULL END,
           use_platform_key, false, false, auto_reply_max_per_conversation, false
    FROM ai_configs WHERE account_id = p_source_account_id
    LIMIT 1;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('ai_settings', v_n);
  END IF;

  -- Appointment booking settings (hours, slot length, reminders); left off.
  IF coalesce((p_copy->>'appointments')::boolean, false) THEN
    INSERT INTO appointment_settings (account_id, enabled, timezone, hours, slot_minutes, capacity,
                                      min_notice_hours, max_days_ahead, reminder_hours_before, reminders_enabled)
    SELECT v_new_id, false, timezone, hours, slot_minutes, capacity,
           min_notice_hours, max_days_ahead, reminder_hours_before, reminders_enabled
    FROM appointment_settings WHERE account_id = p_source_account_id
    LIMIT 1;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('appointments', v_n);
  END IF;

  -- Flows: nodes keep their node_key, so edges inside a flow still line up.
  -- Copied as drafts.
  IF coalesce((p_copy->>'flows')::boolean, false) THEN
    v_n := 0;
    FOR r IN SELECT * FROM flows WHERE account_id = p_source_account_id LOOP
      INSERT INTO flows (user_id, account_id, name, description, status, trigger_type, trigger_config,
                         entry_node_id, fallback_policy, execution_count)
      VALUES (p_owner_user_id, v_new_id, r.name, r.description, 'draft', r.trigger_type,
              public.remap_ids_in_jsonb(r.trigger_config, v_map), r.entry_node_id,
              public.remap_ids_in_jsonb(r.fallback_policy, v_map), 0)
      RETURNING id INTO v_new_row_id;
      v_map := v_map || jsonb_build_object(r.id::text, v_new_row_id::text);
      v_n := v_n + 1;
    END LOOP;
    -- Nodes after every flow exists, so a node pointing at another flow is remapped too.
    FOR r IN
      SELECT n.* FROM flow_nodes n JOIN flows f ON f.id = n.flow_id
      WHERE f.account_id = p_source_account_id
    LOOP
      INSERT INTO flow_nodes (flow_id, node_key, node_type, config, position_x, position_y)
      VALUES ((v_map->>r.flow_id::text)::uuid, r.node_key, r.node_type,
              public.remap_ids_in_jsonb(r.config, v_map), r.position_x, r.position_y);
    END LOOP;
    v_counts := v_counts || jsonb_build_object('flows', v_n);
  END IF;

  -- Automations and their steps, switched off. Steps are inserted in an
  -- order that guarantees a parent step exists before its children.
  IF coalesce((p_copy->>'automations')::boolean, false) THEN
    v_n := 0;
    FOR r IN SELECT * FROM automations WHERE account_id = p_source_account_id LOOP
      INSERT INTO automations (user_id, account_id, name, description, trigger_type, trigger_config,
                               is_active, execution_count)
      VALUES (p_owner_user_id, v_new_id, r.name, r.description, r.trigger_type,
              public.remap_ids_in_jsonb(r.trigger_config, v_map), false, 0)
      RETURNING id INTO v_new_row_id;
      v_map := v_map || jsonb_build_object(r.id::text, v_new_row_id::text);
      v_n := v_n + 1;
    END LOOP;
    FOR r IN
      WITH RECURSIVE tree AS (
        SELECT s.*, 0 AS depth FROM automation_steps s
        JOIN automations a ON a.id = s.automation_id
        WHERE a.account_id = p_source_account_id AND s.parent_step_id IS NULL
        UNION ALL
        SELECT c.*, t.depth + 1 FROM automation_steps c JOIN tree t ON c.parent_step_id = t.id
      )
      SELECT * FROM tree ORDER BY depth, position
    LOOP
      INSERT INTO automation_steps (automation_id, parent_step_id, branch, step_type, step_config, position)
      VALUES ((v_map->>r.automation_id::text)::uuid,
              CASE WHEN r.parent_step_id IS NULL THEN NULL ELSE (v_map->>r.parent_step_id::text)::uuid END,
              r.branch, r.step_type, public.remap_ids_in_jsonb(r.step_config, v_map), r.position)
      RETURNING id INTO v_new_row_id;
      v_map := v_map || jsonb_build_object(r.id::text, v_new_row_id::text);
    END LOOP;
    v_counts := v_counts || jsonb_build_object('automations', v_n);
  END IF;

  RETURN jsonb_build_object('account_id', v_new_id, 'copied', v_counts);
END;
$$;
ALTER FUNCTION public.create_sub_account(UUID, UUID, TEXT, UUID, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.create_sub_account(UUID, UUID, TEXT, UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_sub_account(UUID, UUID, TEXT, UUID, JSONB) TO service_role;

-- Replace every id from the map that appears anywhere in a JSON value.
-- UUIDs are unique, so a plain text replace cannot hit anything else.
-- Ids that are not in the map (e.g. a teammate of the source business)
-- are left as they are; that is why copied automations start switched off.
CREATE OR REPLACE FUNCTION public.remap_ids_in_jsonb(p_value JSONB, p_map JSONB)
RETURNS JSONB
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE
  v_text TEXT;
  k TEXT;
BEGIN
  IF p_value IS NULL THEN
    RETURN NULL;
  END IF;
  v_text := p_value::text;
  FOR k IN SELECT jsonb_object_keys(p_map) LOOP
    IF position(k IN v_text) > 0 THEN
      v_text := replace(v_text, k, p_map->>k);
    END IF;
  END LOOP;
  RETURN v_text::jsonb;
END;
$$;
ALTER FUNCTION public.remap_ids_in_jsonb(JSONB, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.remap_ids_in_jsonb(JSONB, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.remap_ids_in_jsonb(JSONB, JSONB) TO service_role;

-- ------------------------------------------------------------
-- platform_delete_account, now safe for visitors and sub-accounts.
-- Same contract as 101 otherwise.
-- ------------------------------------------------------------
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
  v_moved_users    UUID[] := ARRAY[]::UUID[];
  v_user_id        UUID;
  v_home           UUID;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'platform_delete_account: service role only' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT name INTO v_account_name FROM accounts WHERE id = target_account_id;
  IF v_account_name IS NULL THEN
    RAISE EXCEPTION 'account_not_found: %', target_account_id USING ERRCODE = 'no_data_found';
  END IF;

  IF EXISTS (SELECT 1 FROM accounts WHERE parent_account_id = target_account_id) THEN
    RAISE EXCEPTION 'has_sub_accounts: delete or move this business''s sub-accounts first'
      USING ERRCODE = '22023';
  END IF;

  -- Anyone here who owns another account (an admin switched in, or the
  -- owner of this sub-account) goes back to their primary account rather
  -- than losing their profile in the cascade below.
  FOR v_user_id IN SELECT user_id FROM profiles WHERE account_id = target_account_id LOOP
    SELECT id INTO v_home FROM accounts
    WHERE owner_user_id = v_user_id AND id <> target_account_id
    ORDER BY (parent_account_id IS NULL) DESC, created_at
    LIMIT 1;
    IF v_home IS NOT NULL THEN
      UPDATE profiles SET account_id = v_home, account_role = 'owner' WHERE user_id = v_user_id;
      v_moved_users := array_append(v_moved_users, v_user_id);
    END IF;
  END LOOP;

  SELECT COALESCE(array_agg(DISTINCT user_id), ARRAY[]::UUID[])
    INTO v_member_ids
    FROM profiles
    WHERE account_id = target_account_id;

  DELETE FROM accounts WHERE id = target_account_id;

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
      RAISE WARNING 'platform_delete_account: could not delete auth user %: %', v_user_id, SQLERRM;
      v_skipped_users := array_append(v_skipped_users, v_user_id);
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'deleted_account_id', target_account_id,
    'deleted_account_name', v_account_name,
    'deleted_auth_users', to_jsonb(v_deleted_users),
    'skipped_auth_users', to_jsonb(v_skipped_users),
    'moved_users', to_jsonb(v_moved_users)
  );
END;
$$;
ALTER FUNCTION public.platform_delete_account(UUID) OWNER TO postgres;
GRANT EXECUTE ON FUNCTION public.platform_delete_account(UUID) TO service_role;
