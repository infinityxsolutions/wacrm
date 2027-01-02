-- ============================================================
-- 127_social_studio
--
-- Posts of every shape, not only before/after: a single photo in a square,
-- portrait or landscape feed size or as a story, and carousels of up to ten
-- photos. The AI writes a caption for Instagram, a separate one for Facebook
-- and the hashtags; the owner can schedule a post instead of publishing it
-- straight away.
--
-- Columns only on social_posts (no new table, so no new GRANTs and no
-- redeem_invitation change). The before/after flow is unchanged: its rows
-- keep kind = 'before_after' and their three photo paths.
--
--   kind / format   what the post is and the size it was prepared at
--   media_paths     the prepared photos, in order (carousel: 2 to 10)
--   hashtags        kept apart from the caption so they can be edited alone
--   fb_caption      the Facebook wording (empty: Facebook uses `caption`)
--   topic / goal    what the owner asked the AI to write about
--   scheduled_at    when the cron should publish it (status 'scheduled')
--
-- Safe to run more than once.
-- ============================================================

-- A scheduled post waits in its own status.
DO $$
DECLARE c TEXT;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'social_posts'::regclass AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%publishing%'
  LOOP
    EXECUTE format('ALTER TABLE social_posts DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
ALTER TABLE social_posts ADD CONSTRAINT social_posts_status_check
  CHECK (status IN ('draft', 'scheduled', 'publishing', 'published', 'failed'));

ALTER TABLE social_posts
  ADD COLUMN IF NOT EXISTS kind         TEXT NOT NULL DEFAULT 'before_after'
    CHECK (kind IN ('before_after', 'image', 'carousel')),
  ADD COLUMN IF NOT EXISTS format       TEXT NOT NULL DEFAULT 'portrait'
    CHECK (format IN ('square', 'portrait', 'landscape', 'story')),
  ADD COLUMN IF NOT EXISTS media_paths  TEXT[] NOT NULL DEFAULT '{}'
    CHECK (cardinality(media_paths) <= 10),
  ADD COLUMN IF NOT EXISTS hashtags     TEXT NOT NULL DEFAULT ''
    CHECK (char_length(hashtags) <= 600),
  ADD COLUMN IF NOT EXISTS fb_caption   TEXT NOT NULL DEFAULT ''
    CHECK (char_length(fb_caption) <= 5000),
  ADD COLUMN IF NOT EXISTS topic        TEXT NOT NULL DEFAULT ''
    CHECK (char_length(topic) <= 600),
  ADD COLUMN IF NOT EXISTS goal         TEXT NOT NULL DEFAULT ''
    CHECK (goal IN ('', 'showcase', 'offer', 'tip', 'announcement', 'testimonial')),
  ADD COLUMN IF NOT EXISTS scheduled_at TIMESTAMPTZ;

-- Only a before/after post has a before and an after photo.
ALTER TABLE social_posts ALTER COLUMN before_path DROP NOT NULL;
ALTER TABLE social_posts ALTER COLUMN after_path  DROP NOT NULL;

-- The cron's scan for posts that are due.
CREATE INDEX IF NOT EXISTS idx_social_posts_due
  ON social_posts(scheduled_at)
  WHERE status = 'scheduled';
