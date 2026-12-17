-- ============================================================
-- 107_table_grants
--
-- Migrations 083, 086, 092 and 097 created tables with row-level-security
-- policies but no GRANT statements. On a project where new tables are not
-- granted to the API roles by default, signed-in users then cannot read them at
-- all (the API reports "Could not find the table ... in the schema cache"),
-- while the server role still can. This grants exactly what each table's
-- existing policies already allow, and nothing more: row-level security still
-- decides which rows, for which accounts and roles.
--
-- Additive and safe to run more than once (a repeated GRANT changes nothing).
-- ============================================================

-- 083_social_posts
GRANT SELECT, INSERT, UPDATE, DELETE ON social_posts TO authenticated;
GRANT ALL ON social_posts TO service_role;

-- 086_price_items (admin-only policies)
GRANT SELECT, INSERT, UPDATE, DELETE ON price_items TO authenticated;
GRANT ALL ON price_items TO service_role;

-- 092_first_touch
GRANT SELECT, INSERT, UPDATE ON first_touch_settings TO authenticated;
GRANT ALL ON first_touch_settings TO service_role;
GRANT SELECT ON first_touch_log TO authenticated;
GRANT ALL ON first_touch_log TO service_role;

-- 097_ai_callbacks
GRANT SELECT, INSERT, UPDATE ON callback_settings TO authenticated;
GRANT ALL ON callback_settings TO service_role;
GRANT SELECT ON callback_attempts TO authenticated;
GRANT ALL ON callback_attempts TO service_role;
