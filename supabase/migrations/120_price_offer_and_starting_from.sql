-- ============================================================
-- 120_price_offer_and_starting_from
--
-- Two optional extras on a price-list row:
--   offer_price_minor  what the service sells for right now. The AI quotes it
--                      instead of the list price, which it may mention as the
--                      regular price. Never below the private minimum and
--                      never above the list price. NULL = no offer.
--   starts_from        the price is a "starting from" price: the final one can
--                      be higher, and the AI has to say so.
--
-- No new table, so no new grants. create_sub_account copies price rows without
-- these columns: a copied business starts with no offers.
-- ============================================================

ALTER TABLE price_items ADD COLUMN IF NOT EXISTS offer_price_minor BIGINT;
ALTER TABLE price_items ADD COLUMN IF NOT EXISTS starts_from BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE price_items DROP CONSTRAINT IF EXISTS price_items_offer_in_band;
ALTER TABLE price_items ADD CONSTRAINT price_items_offer_in_band
  CHECK (offer_price_minor IS NULL
         OR (offer_price_minor >= min_price_minor AND offer_price_minor <= max_price_minor));
