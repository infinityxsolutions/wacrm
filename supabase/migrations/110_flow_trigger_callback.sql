-- ============================================================
-- 110_flow_trigger_callback
--
-- Adds a new 'trigger_callback' value to `flow_nodes.node_type` (same
-- drop-and-recreate pattern migration 016 used for 'send_media').
--
-- Lets a flow end in "send the AI call-back notice, then have the AI
-- call this person" — reusing the existing per-account call-back
-- pipeline (src/lib/callbacks) instead of a parallel one. Node config
-- lives in JSONB and is shape-checked by the validator + TS types,
-- not the DB, same as every other node type.
--
-- Pairs with a new 'flow_qualified' entry in CALLBACK_SOURCES
-- (src/lib/callbacks/settings.ts, app-level only — no DB change
-- needed there, `sources` is already a plain text[] column) so an
-- owner must explicitly switch this source on in Settings >
-- Call-backs, same as Facebook/website/Google/Instagram/WhatsApp ad
-- leads.
--
-- Idempotent — safe to re-run.
-- ============================================================

ALTER TABLE flow_nodes
  DROP CONSTRAINT IF EXISTS flow_nodes_node_type_check;

ALTER TABLE flow_nodes
  ADD CONSTRAINT flow_nodes_node_type_check
  CHECK (node_type IN (
    'start',
    'send_buttons',
    'send_list',
    'send_message',
    'send_media',
    'collect_input',
    'condition',
    'set_tag',
    'handoff',
    'http_fetch',
    'trigger_callback',
    'end'
  ));
