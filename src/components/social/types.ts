export interface SocialPost {
  id: string;
  status: 'draft' | 'publishing' | 'published' | 'failed';
  service: string;
  vehicle: string;
  caption: string;
  targets: string[];
  ig_media_id: string | null;
  fb_post_id: string | null;
  error: string | null;
  published_at: string | null;
  created_at: string;
  composite_url: string;
}
