import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { fakeDb } from '@/lib/instagram/fake-db.test-util'
import { PublishError } from './publish'
import { encodeFailures, parseFailures, publishPost, type PublishPostDeps } from './publish-post'

const NOW = new Date('2026-03-01T10:00:00Z')
const row = (over: Record<string, unknown> = {}) => ({
  id: 'p1',
  account_id: 'acct',
  status: 'draft',
  caption: 'Fresh gloss',
  composite_path: 'acct/p1/composite.jpg',
  before_path: 'b',
  after_path: 'a',
  service: 'PPF',
  vehicle: '',
  details: '',
  overlay_labels: true,
  overlay_logo: false,
  targets: [],
  ig_media_id: null,
  fb_post_id: null,
  error: null,
  published_at: null,
  ...over,
})

function setup(seed: Record<string, unknown> = {}, over: Partial<PublishPostDeps> = {}) {
  const { db, tables } = fakeDb({ social_posts: [row(seed)] })
  const withStorage = { ...(db as object), storage: { from: () => ({ getPublicUrl: (p: string) => ({ data: { publicUrl: `https://cdn/${p}` } }) }) } } as unknown as SupabaseClient
  const deps: PublishPostDeps = {
    db: withStorage,
    publishInstagram: vi.fn().mockResolvedValue({ mediaId: 'ig-1' }),
    publishFacebook: vi.fn().mockResolvedValue({ postId: 'fb-1' }),
    instagramAccess: vi.fn().mockResolvedValue({ igUserId: '1789', token: 't' }),
    facebookAccess: vi.fn().mockResolvedValue({ pageId: '55', token: 't' }),
    now: () => NOW,
    ...over,
  }
  return { deps, tables }
}
const args = (over = {}) => ({ accountId: 'acct', postId: 'p1', targets: ['instagram', 'facebook'] as ('instagram' | 'facebook')[], caption: null, ...over })

describe('publishPost', () => {
  it('publishes to both networks and records the ids', async () => {
    const { deps, tables } = setup()
    const { post, results } = await publishPost(deps, args())
    expect(results).toEqual([{ target: 'instagram', ok: true }, { target: 'facebook', ok: true }])
    expect(post).toMatchObject({ status: 'published', ig_media_id: 'ig-1', fb_post_id: 'fb-1', error: null, published_at: NOW.toISOString() })
    expect(tables.social_posts![0]!.status).toBe('published')
    expect(deps.publishInstagram).toHaveBeenCalledWith({ igUserId: '1789', token: 't', imageUrl: 'https://cdn/acct/p1/composite.jpg', caption: 'Fresh gloss' })
  })

  it('saves an edited caption before posting it', async () => {
    const { deps } = setup()
    await publishPost(deps, args({ caption: 'Edited line', targets: ['facebook'] }))
    expect(deps.publishFacebook).toHaveBeenCalledWith(expect.objectContaining({ caption: 'Edited line' }))
  })

  it('marks the post failed with a translatable reason when a network is not connected', async () => {
    const { deps } = setup({}, { instagramAccess: vi.fn().mockResolvedValue('not_connected') })
    const { post, results } = await publishPost(deps, args())
    expect(results[0]).toEqual({ target: 'instagram', ok: false, failure: 'not_connected' })
    expect(post.status).toBe('failed')
    expect(post.error).toBe('instagram:not_connected')
    expect(post.fb_post_id).toBe('fb-1')
    expect(deps.publishInstagram).not.toHaveBeenCalled()
  })

  it('does not post twice to a network that already succeeded when retrying', async () => {
    const { deps } = setup({ status: 'failed', ig_media_id: 'ig-old', error: 'facebook:other' })
    const { post } = await publishPost(deps, args())
    expect(deps.publishInstagram).not.toHaveBeenCalled()
    expect(deps.publishFacebook).toHaveBeenCalledOnce()
    expect(post).toMatchObject({ status: 'published', ig_media_id: 'ig-old', fb_post_id: 'fb-1', error: null })
  })

  it('classifies a Graph failure and keeps the other network\'s result', async () => {
    const { deps } = setup({}, { publishInstagram: vi.fn().mockRejectedValue(new PublishError('no permission', 'permission')) })
    const { post, results } = await publishPost(deps, args())
    expect(results[0]).toEqual({ target: 'instagram', ok: false, failure: 'permission' })
    expect(post.error).toBe('instagram:permission')
  })

  it('refuses a published or in-flight post, an unknown post, and an empty caption', async () => {
    await expect(publishPost(setup({ status: 'published' }).deps, args())).rejects.toMatchObject({ code: 'not_editable', status: 409 })
    await expect(publishPost(setup({ status: 'publishing' }).deps, args())).rejects.toMatchObject({ code: 'not_editable' })
    await expect(publishPost(setup().deps, args({ postId: 'nope' }))).rejects.toMatchObject({ code: 'not_found', status: 404 })
    await expect(publishPost(setup().deps, args({ accountId: 'other' }))).rejects.toMatchObject({ code: 'not_found' })
    const empty = setup({ caption: '  ' })
    await expect(publishPost(empty.deps, args())).rejects.toMatchObject({ code: 'invalid' })
    expect(empty.tables.social_posts![0]!.status).toBe('draft')
  })
})

describe('failure encoding', () => {
  it('round-trips', () => {
    const encoded = encodeFailures([
      { target: 'instagram', ok: false, failure: 'permission' },
      { target: 'facebook', ok: true },
      { target: 'facebook', ok: false },
    ])
    expect(encoded).toBe('instagram:permission|facebook:other')
    expect(parseFailures(encoded)).toEqual([
      { target: 'instagram', failure: 'permission' },
      { target: 'facebook', failure: 'other' },
    ])
    expect(encodeFailures([{ target: 'instagram', ok: true }])).toBeNull()
    expect(parseFailures(null)).toEqual([])
    expect(parseFailures('tiktok:x|garbage')).toEqual([])
  })
})

describe('publishPost: photo, carousel and story posts', () => {
  const media = (over: Record<string, unknown> = {}) => ({
    kind: 'image',
    format: 'square',
    media_paths: ['acct/p1/media-1.jpg'],
    composite_path: 'acct/p1/media-1.jpg',
    before_path: null,
    after_path: null,
    caption: 'IG words',
    hashtags: '#gloss #detailing',
    fb_caption: 'Facebook words',
    ...over,
  })

  it('a photo post: Instagram gets the caption with the hashtags, Facebook its own wording', async () => {
    const { deps } = setup(media())
    await publishPost(deps, args())
    expect(deps.publishInstagram).toHaveBeenCalledWith({ igUserId: '1789', token: 't', imageUrl: 'https://cdn/acct/p1/media-1.jpg', caption: 'IG words\n\n#gloss #detailing' })
    expect(deps.publishFacebook).toHaveBeenCalledWith({ pageId: '55', token: 't', imageUrl: 'https://cdn/acct/p1/media-1.jpg', caption: 'Facebook words' })
  })

  it('Facebook falls back to the Instagram words when there is no Facebook caption', async () => {
    const { deps } = setup(media({ fb_caption: '' }))
    await publishPost(deps, args({ targets: ['facebook'] }))
    expect(deps.publishFacebook).toHaveBeenCalledWith(expect.objectContaining({ caption: 'IG words' }))
  })

  it('a carousel posts every photo in order on both networks', async () => {
    const paths = ['acct/p1/media-1.jpg', 'acct/p1/media-2.jpg', 'acct/p1/media-3.jpg']
    const carousel = { igUserId: '1789', token: 't', imageUrls: paths.map((p) => `https://cdn/${p}`) }
    const { deps } = setup(media({ kind: 'carousel', media_paths: paths }), {
      publishInstagramCarousel: vi.fn().mockResolvedValue({ mediaId: 'igc' }),
      publishFacebookCarousel: vi.fn().mockResolvedValue({ postId: 'fbc' }),
    })
    const { post } = await publishPost(deps, args())
    expect(deps.publishInstagramCarousel).toHaveBeenCalledWith({ ...carousel, caption: 'IG words\n\n#gloss #detailing' })
    expect(deps.publishFacebookCarousel).toHaveBeenCalledWith({ pageId: '55', token: 't', imageUrls: carousel.imageUrls, caption: 'Facebook words' })
    expect(deps.publishInstagram).not.toHaveBeenCalled()
    expect(post).toMatchObject({ status: 'published', ig_media_id: 'igc', fb_post_id: 'fbc' })
  })

  it('a story goes out as a story, without a caption, and needs no caption text', async () => {
    const { deps } = setup(media({ format: 'story', caption: '', hashtags: '' }), {
      publishInstagramStory: vi.fn().mockResolvedValue({ mediaId: 'igs' }),
      publishFacebookStory: vi.fn().mockResolvedValue({ postId: 'fbs' }),
    })
    const { post } = await publishPost(deps, args())
    expect(deps.publishInstagramStory).toHaveBeenCalledWith({ igUserId: '1789', token: 't', imageUrl: 'https://cdn/acct/p1/media-1.jpg' })
    expect(deps.publishFacebookStory).toHaveBeenCalledWith({ pageId: '55', token: 't', imageUrl: 'https://cdn/acct/p1/media-1.jpg' })
    expect(post.status).toBe('published')
  })

  it('a scheduled post can be published now', async () => {
    const { deps } = setup(media({ status: 'scheduled', scheduled_at: '2026-03-02T10:00:00Z' }))
    const { post } = await publishPost(deps, args({ targets: ['instagram'] }))
    expect(post.status).toBe('published')
  })

  it('the scheduler only takes a post that is still scheduled and due', async () => {
    const future = setup(media({ status: 'scheduled', scheduled_at: '2026-03-01T12:00:00Z' }))
    await expect(publishPost(future.deps, args({ dueBy: NOW.toISOString() }))).rejects.toMatchObject({ code: 'not_editable' })
    const moved = setup(media({ status: 'draft', scheduled_at: null }))
    await expect(publishPost(moved.deps, args({ dueBy: NOW.toISOString() }))).rejects.toMatchObject({ code: 'not_editable' })
    const due = setup(media({ status: 'scheduled', scheduled_at: '2026-03-01T09:59:00Z' }))
    expect((await publishPost(due.deps, args({ dueBy: NOW.toISOString(), targets: ['instagram'] }))).post.status).toBe('published')
  })
})
