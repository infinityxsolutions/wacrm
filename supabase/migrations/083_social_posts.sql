-- ============================================================
-- 083_social_posts
--
-- Photo posts: a studio uploads raw before/after photos, the AI writes
-- the caption from what is visible plus the facts the owner typed, and
-- the owner approves it before it is published to Instagram and/or a
-- Facebook Page.
--
--   * social_posts            — one row per post: the owner's inputs
--                               (service, vehicle, facts), the stored
--                               photos, the AI caption, the approval
--                               status and the publish result.
--   * storage bucket
--     'social-media'          — public read (Instagram and Facebook
--                               fetch the image by URL when publishing).
--                               Writes go through the service role only.
--
-- Same rules as every tenant table: RLS owner-all by role, additive,
-- updated_at trigger, CHECK constraints.
-- ============================================================

CREATE TABLE IF NOT EXISTS social_posts (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_by      UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  status          TEXT NOT NULL DEFAULT 'draft'
                  CHECK (status IN ('draft', 'publishing', 'published', 'failed')),
  -- What the owner typed. The AI may use only these facts plus the photos.
  service         TEXT NOT NULL CHECK (char_length(btrim(service)) BETWEEN 1 AND 100),
  vehicle         TEXT NOT NULL DEFAULT '' CHECK (char_length(vehicle) <= 100),
  details         TEXT NOT NULL DEFAULT '' CHECK (char_length(details) <= 600),
  -- Storage paths inside the 'social-media' bucket.
  before_path     TEXT NOT NULL CHECK (char_length(before_path) BETWEEN 1 AND 300),
  after_path      TEXT NOT NULL CHECK (char_length(after_path) BETWEEN 1 AND 300),
  composite_path  TEXT NOT NULL CHECK (char_length(composite_path) BETWEEN 1 AND 300),
  overlay_labels  BOOLEAN NOT NULL DEFAULT TRUE,
  overlay_logo    BOOLEAN NOT NULL DEFAULT FALSE,
  -- Instagram captions allow 2,200 characters.
  caption         TEXT NOT NULL DEFAULT '' CHECK (char_length(caption) <= 2200),
  ai_model        TEXT CHECK (ai_model IS NULL OR char_length(ai_model) <= 100),
  prompt_version  TEXT CHECK (prompt_version IS NULL OR char_length(prompt_version) <= 40),
  targets         TEXT[] NOT NULL DEFAULT '{}'
                  CHECK (targets <@ ARRAY['instagram', 'facebook']::TEXT[]),
  ig_media_id     TEXT CHECK (ig_media_id IS NULL OR char_length(ig_media_id) <= 64),
  fb_post_id      TEXT CHECK (fb_post_id IS NULL OR char_length(fb_post_id) <= 64),
  error           TEXT CHECK (error IS NULL OR char_length(error) <= 500),
  published_at    TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_social_posts_account
  ON social_posts(account_id, created_at DESC);

ALTER TABLE social_posts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS social_posts_select ON social_posts;
CREATE POLICY social_posts_select ON social_posts
  FOR SELECT TO authenticated USING (is_account_member(account_id, 'viewer'));
DROP POLICY IF EXISTS social_posts_insert ON social_posts;
CREATE POLICY social_posts_insert ON social_posts
  FOR INSERT TO authenticated WITH CHECK (is_account_member(account_id, 'agent'));
DROP POLICY IF EXISTS social_posts_update ON social_posts;
CREATE POLICY social_posts_update ON social_posts
  FOR UPDATE TO authenticated
  USING (is_account_member(account_id, 'agent')) WITH CHECK (is_account_member(account_id, 'agent'));
DROP POLICY IF EXISTS social_posts_delete ON social_posts;
CREATE POLICY social_posts_delete ON social_posts
  FOR DELETE TO authenticated USING (is_account_member(account_id, 'agent'));

DROP TRIGGER IF EXISTS update_social_posts_updated_at ON social_posts;
CREATE TRIGGER update_social_posts_updated_at
  BEFORE UPDATE ON social_posts FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- Public-read bucket: Meta fetches the image by URL. No client write
-- policies, so only the service role (our API routes) can upload.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('social-media', 'social-media', TRUE, 8388608, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO UPDATE
SET public = EXCLUDED.public,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;
