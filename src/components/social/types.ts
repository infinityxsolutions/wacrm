import type { PostFormat } from '@/lib/social/kinds';

export type PostKind = 'before_after' | 'image' | 'carousel';
export type PostStatus = 'draft' | 'scheduled' | 'publishing' | 'published' | 'failed';

export interface SocialPost {
  id: string;
  status: PostStatus;
  kind: PostKind;
  format: PostFormat;
  service: string;
  vehicle: string;
  caption: string;
  hashtags: string;
  fb_caption: string;
  topic: string;
  scheduled_at: string | null;
  targets: string[];
  ig_media_id: string | null;
  fb_post_id: string | null;
  error: string | null;
  published_at: string | null;
  created_at: string;
  composite_url: string;
  /** Every photo of a photo or carousel post, in order. */
  media_urls: string[];
}

/** A story carries no caption, so the page hides the caption fields for it. */
export const isStory = (p: Pick<SocialPost, 'kind' | 'format'>): boolean => p.kind === 'image' && p.format === 'story';

export const ASPECT: Record<PostFormat, string> = {
  square: 'aspect-square',
  portrait: 'aspect-[4/5]',
  landscape: 'aspect-[1.91/1]',
  story: 'aspect-[9/16]',
};
