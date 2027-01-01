import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { fakeDb } from '@/lib/instagram/fake-db.test-util'
import { MAX_LATE_MS, runDueSocialPosts, schedulePost, unschedulePost } from './schedule'
import type { PublishPostDeps } from './publish-post'

const NOW = new Date('2026-03-01T10:00:00Z')
const iso = (msFromNow: number) => new Date(NOW.getTime() + msFromNow).toISOString()
const post = (over: Record<string, unknown> = {}) => ({
  id: 'p1',
  account_id: 'A',
  status: 'scheduled',
  kind: 'image',
  format: 'square',
  media_paths: ['A/p1/media-1.jpg'],
  composite_path: 'A/p1/media-1.jpg',
  before_path: null,
  after_path: null,
  caption: 'Words',
  hashtags: '#a1',
  fb_caption: '',
  service: 'Post',
  vehicle: '',
  details: '',
  targets: ['instagram'],
  scheduled_at: iso(-60_000),
  ig_media_id: null,
  fb_post_id: null,
  error: null,
  published_at: null,
  ...over,
})

function world(posts: Record<string, unknown>[], controls: Record<string, unknown>[] = []) {
  const { db, tables } = fakeDb({ social_posts: posts, ai_controls: controls })
  const withStorage = { ...(db as object), storage: { from: () => ({ getPublicUrl: (p: string) => ({ data: { publicUrl: `https://cdn/${p}` } }) }) } } as unknown as SupabaseClient
  const deps: PublishPostDeps = {
    db: withStorage,
    publishInstagram: vi.fn().mockResolvedValue({ mediaId: 'ig-1' }),
    publishFacebook: vi.fn().mockResolvedValue({ postId: 'fb-1' }),
    instagramAccess: vi.fn().mockResolvedValue({ igUserId: '1', token: 't' }),
    facebookAccess: vi.fn().mockResolvedValue({ pageId: '2', token: 't' }),
    now: () => NOW,
  }
  return { db: withStorage, deps, tables }
}

describe('runDueSocialPosts', () => {
  it('publishes a due post once and marks it published', async () => {
    const w = world([post()])
    expect(await runDueSocialPosts({ db: w.db, deps: w.deps, now: NOW })).toEqual({ published: 1, failed: 0, missed: 0, held: 0 })
    expect(w.tables.social_posts![0]).toMatchObject({ status: 'published', ig_media_id: 'ig-1' })
    expect(await runDueSocialPosts({ db: w.db, deps: w.deps, now: NOW })).toMatchObject({ published: 0 })
    expect(w.deps.publishInstagram).toHaveBeenCalledTimes(1)
  })

  it('leaves a post that is not due yet, and one that is not scheduled', async () => {
    const w = world([post({ scheduled_at: iso(60_000) }), post({ id: 'p2', status: 'draft' })])
    expect(await runDueSocialPosts({ db: w.db, deps: w.deps, now: NOW })).toMatchObject({ published: 0, failed: 0 })
    expect(w.deps.publishInstagram).not.toHaveBeenCalled()
  })

  it('holds a paused business post (still scheduled) and still publishes the other business', async () => {
    const w = world([post({ id: 'p1', account_id: 'A' }), post({ id: 'p2', account_id: 'B' })], [{ account_id: 'A', paused: true }])
    expect(await runDueSocialPosts({ db: w.db, deps: w.deps, now: NOW })).toEqual({ published: 1, failed: 0, missed: 0, held: 1 })
    expect(w.tables.social_posts!.find((p) => p.id === 'p1')!.status).toBe('scheduled')
    expect(w.tables.social_posts!.find((p) => p.id === 'p2')!.status).toBe('published')
  })

  it('does not publish a post that is more than six hours late: it is marked missed', async () => {
    const w = world([post({ scheduled_at: iso(-(MAX_LATE_MS + 60_000)), targets: ['instagram', 'facebook'] })])
    expect(await runDueSocialPosts({ db: w.db, deps: w.deps, now: NOW })).toMatchObject({ missed: 1, published: 0 })
    expect(w.tables.social_posts![0]).toMatchObject({ status: 'failed', error: 'instagram:missed|facebook:missed' })
    expect(w.deps.publishInstagram).not.toHaveBeenCalled()
  })

  it('records a network failure on the post without stopping the others', async () => {
    const w = world([post({ id: 'p1' }), post({ id: 'p2' })])
    w.deps.publishInstagram = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue({ mediaId: 'ig-2' })
    expect(await runDueSocialPosts({ db: w.db, deps: w.deps, now: NOW })).toMatchObject({ published: 1, failed: 1 })
    expect(w.tables.social_posts!.find((p) => p.id === 'p1')).toMatchObject({ status: 'failed', error: 'instagram:other' })
  })

  it('publishes at most ten per run', async () => {
    const w = world(Array.from({ length: 14 }, (_, i) => post({ id: `p${i}` })))
    expect(await runDueSocialPosts({ db: w.db, deps: w.deps, now: NOW })).toMatchObject({ published: 10 })
  })
})

describe('schedulePost and unschedulePost', () => {
  it('schedules a draft with its networks and an edited caption, then takes it back', async () => {
    const w = world([post({ status: 'draft', scheduled_at: null, targets: [] })])
    const scheduled = await schedulePost(w.db, { accountId: 'A', postId: 'p1', targets: ['instagram', 'facebook'], scheduledAt: iso(3_600_000), caption: 'New words' })
    expect(scheduled).toMatchObject({ status: 'scheduled', caption: 'New words', targets: ['instagram', 'facebook'], scheduled_at: iso(3_600_000) })
    const back = await unschedulePost(w.db, { accountId: 'A', postId: 'p1' })
    expect(back).toMatchObject({ status: 'draft', scheduled_at: null })
  })

  it('refuses a published post, another business post and a missing post', async () => {
    const w = world([post({ status: 'published' })])
    await expect(schedulePost(w.db, { accountId: 'A', postId: 'p1', targets: ['instagram'], scheduledAt: iso(9e6), caption: null })).rejects.toMatchObject({ code: 'not_editable' })
    await expect(schedulePost(w.db, { accountId: 'B', postId: 'p1', targets: ['instagram'], scheduledAt: iso(9e6), caption: null })).rejects.toMatchObject({ code: 'not_found' })
    await expect(unschedulePost(w.db, { accountId: 'A', postId: 'p1' })).rejects.toMatchObject({ code: 'not_editable' })
  })
})
