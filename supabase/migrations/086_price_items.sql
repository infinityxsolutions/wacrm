-- ============================================================
-- 086_price_items
--
-- The owner's price list for the AI: one row per service with a list
-- price (the most the AI may ask) and a minimum price (the floor the
-- AI may never go below). Amounts are integers in minor units (paise).
--
-- The minimum is a business secret. RLS therefore lets only account
-- admins read or write these rows; agents and viewers cannot see it,
-- and the AI reads it through the service role in server code only,
-- where a code check enforces the floor.
-- ============================================================

CREATE TABLE IF NOT EXISTS price_items (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name             TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 100),
  details          TEXT NOT NULL DEFAULT '' CHECK (char_length(details) <= 300),
  max_price_minor  BIGINT NOT NULL CHECK (max_price_minor > 0),
  min_price_minor  BIGINT NOT NULL CHECK (min_price_minor > 0),
  active           BOOLEAN NOT NULL DEFAULT TRUE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT price_items_min_le_max CHECK (min_price_minor <= max_price_minor)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_price_items_account_name
  ON price_items(account_id, lower(btrim(name)));
CREATE INDEX IF NOT EXISTS idx_price_items_account ON price_items(account_id, active);

ALTER TABLE price_items ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS price_items_select ON price_items;
CREATE POLICY price_items_select ON price_items
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS price_items_insert ON price_items;
CREATE POLICY price_items_insert ON price_items
  FOR INSERT TO authenticated WITH CHECK (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS price_items_update ON price_items;
CREATE POLICY price_items_update ON price_items
  FOR UPDATE TO authenticated
  USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS price_items_delete ON price_items;
CREATE POLICY price_items_delete ON price_items
  FOR DELETE TO authenticated USING (is_account_member(account_id, 'admin'));

DROP TRIGGER IF EXISTS price_items_updated_at ON price_items;
CREATE TRIGGER price_items_updated_at
  BEFORE UPDATE ON price_items
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
