import { describe, expect, it, vi } from 'vitest'
import {
  classifyPublishFailure,
  PublishError,
  publishCarouselToFacebook,
  publishCarouselToInstagram,
  publishStoryToFacebook,
  publishStoryToInstagram,
  publishToFacebook,
  publishToInstagram,
} from './publish'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const noWait = async () => undefined
const args = { igUserId: '1789', token: 'SECRET', imageUrl: 'https://img/x.jpg', caption: 'Hello' }

describe('classifyPublishFailure', () => {
  it('maps Graph error codes', () => {
    expect(classifyPublishFailure({ error: { code: 190 } })).toBe('token_invalid')
    expect(classifyPublishFailure({ error: { code: 10 } })).toBe('permission')
    expect(classifyPublishFailure({ error: { code: 200 } })).toBe('permission')
    expect(classifyPublishFailure({ error: { code: 299 } })).toBe('permission')
    expect(classifyPublishFailure({ error: { code: 9007 } })).toBe('not_ready')
    expect(classifyPublishFailure({ error: { code: 1 } })).toBe('other')
    expect(classifyPublishFailure(null)).toBe('other')
  })
})

describe('publishToInstagram', () => {
  it('creates a container then publishes it', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json({ id: 'c1' })).mockResolvedValueOnce(json({ id: 'm1' }))
    const out = await publishToInstagram(args, { fetch, wait: noWait })
    expect(out).toEqual({ mediaId: 'm1' })
    const [url1, init1] = fetch.mock.calls[0]!
    expect(url1).toBe('https://graph.instagram.com/v24.0/1789/media')
    expect(String(init1.body)).toContain('image_url=https%3A%2F%2Fimg%2Fx.jpg')
    expect(String(fetch.mock.calls[1]![1].body)).toContain('creation_id=c1')
  })

  it('retries while the container is not ready, then succeeds', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json({ id: 'c1' }))
      .mockResolvedValueOnce(json({ error: { message: 'not ready', code: 9007 } }, 400))
      .mockResolvedValueOnce(json({ id: 'm1' }))
    expect(await publishToInstagram(args, { fetch, wait: noWait })).toEqual({ mediaId: 'm1' })
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('gives up after five "not ready" answers', async () => {
    const notReady = () => json({ error: { message: 'not ready', code: 9007 } }, 400)
    const fetch = vi.fn().mockResolvedValueOnce(json({ id: 'c1' }))
    for (let i = 0; i < 5; i++) fetch.mockResolvedValueOnce(notReady())
    await expect(publishToInstagram(args, { fetch, wait: noWait })).rejects.toMatchObject({ failure: 'not_ready' })
    expect(fetch).toHaveBeenCalledTimes(6)
  })

  it('reports a missing permission without leaking the token', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json({ error: { message: '(#10) Application does not have permission', code: 10 } }, 403))
    const err = await publishToInstagram(args, { fetch, wait: noWait }).catch((e) => e)
    expect(err).toBeInstanceOf(PublishError)
    expect(err.failure).toBe('permission')
    expect(String(err.message)).not.toContain('SECRET')
  })

  it('reports an expired token and a network failure', async () => {
    const expired = vi.fn().mockResolvedValueOnce(json({ error: { message: 'expired', code: 190 } }, 401))
    await expect(publishToInstagram(args, { fetch: expired, wait: noWait })).rejects.toMatchObject({ failure: 'token_invalid' })
    const down = vi.fn().mockRejectedValue(new Error('offline'))
    await expect(publishToInstagram(args, { fetch: down, wait: noWait })).rejects.toMatchObject({ failure: 'other', message: 'offline' })
  })
})

describe('publishToFacebook', () => {
  const fb = { pageId: '55', token: 'SECRET', imageUrl: 'https://img/x.jpg', caption: 'Hello' }
  it('posts the photo to the Page and returns the post id', async () => {
    const fetch = vi.fn().mockResolvedValue(json({ id: 'photo1', post_id: '55_99' }))
    expect(await publishToFacebook(fb, { fetch })).toEqual({ postId: '55_99' })
    const [url, init] = fetch.mock.calls[0]!
    expect(url).toBe('https://graph.facebook.com/v21.0/55/photos')
    expect(String(init.body)).toContain('published=true')
  })
  it('falls back to the photo id, and fails on an error body', async () => {
    expect(await publishToFacebook(fb, { fetch: vi.fn().mockResolvedValue(json({ id: 'photo1' })) })).toEqual({ postId: 'photo1' })
    await expect(
      publishToFacebook(fb, { fetch: vi.fn().mockResolvedValue(json({ error: { message: 'nope', code: 200 } }, 403)) }),
    ).rejects.toMatchObject({ failure: 'permission' })
  })
})

describe('publishCarouselToInstagram', () => {
  const urls = ['https://img/1.jpg', 'https://img/2.jpg', 'https://img/3.jpg']
  it('makes a container per photo, a carousel container, then publishes', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json({ id: 'c1' }))
      .mockResolvedValueOnce(json({ id: 'c2' }))
      .mockResolvedValueOnce(json({ id: 'c3' }))
      .mockResolvedValueOnce(json({ id: 'car' }))
      .mockResolvedValueOnce(json({ id: 'm9' }))
    const out = await publishCarouselToInstagram({ igUserId: '1789', token: 'SECRET', imageUrls: urls, caption: 'Hi' }, { fetch, wait: noWait })
    expect(out).toEqual({ mediaId: 'm9' })
    expect(String(fetch.mock.calls[0]![1].body)).toContain('is_carousel_item=true')
    const carousel = new URLSearchParams(String(fetch.mock.calls[3]![1].body))
    expect(carousel.get('media_type')).toBe('CAROUSEL')
    expect(carousel.get('children')).toBe('c1,c2,c3')
    expect(String(fetch.mock.calls[4]![1].body)).toContain('creation_id=car')
  })
  it('refuses fewer than 2 or more than 10 photos without calling Instagram', async () => {
    const fetch = vi.fn()
    await expect(publishCarouselToInstagram({ igUserId: '1', token: 't', imageUrls: ['a'], caption: '' }, { fetch })).rejects.toBeInstanceOf(PublishError)
    await expect(publishCarouselToInstagram({ igUserId: '1', token: 't', imageUrls: Array(11).fill('a'), caption: '' }, { fetch })).rejects.toBeInstanceOf(PublishError)
    expect(fetch).not.toHaveBeenCalled()
  })
  it('stops at the first photo Instagram rejects, classified, without leaking the token', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json({ id: 'c1' })).mockResolvedValueOnce(json({ error: { message: 'bad image', code: 10 } }, 400))
    const err = await publishCarouselToInstagram({ igUserId: '1', token: 'SECRET', imageUrls: urls, caption: '' }, { fetch }).catch((e) => e)
    expect(err).toMatchObject({ failure: 'permission' })
    expect(String(err.message)).not.toContain('SECRET')
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})

describe('publishStoryToInstagram', () => {
  it('creates a STORIES container and publishes it, with no caption', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json({ id: 's1' })).mockResolvedValueOnce(json({ id: 'm5' }))
    expect(await publishStoryToInstagram({ igUserId: '1789', token: 't', imageUrl: 'https://img/s.jpg' }, { fetch, wait: noWait })).toEqual({ mediaId: 'm5' })
    const body = String(fetch.mock.calls[0]![1].body)
    expect(body).toContain('media_type=STORIES')
    expect(body).not.toContain('caption')
  })
})

describe('publishCarouselToFacebook', () => {
  it('uploads each photo unpublished, then posts them together with the caption', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json({ id: 'p1' })).mockResolvedValueOnce(json({ id: 'p2' })).mockResolvedValueOnce(json({ id: '55_9' }))
    const out = await publishCarouselToFacebook({ pageId: '55', token: 't', imageUrls: ['https://img/1.jpg', 'https://img/2.jpg'], caption: 'Hello page' }, { fetch })
    expect(out).toEqual({ postId: '55_9' })
    expect(String(fetch.mock.calls[0]![1].body)).toContain('published=false')
    const feed = new URLSearchParams(String(fetch.mock.calls[2]![1].body))
    expect(fetch.mock.calls[2]![0]).toBe('https://graph.facebook.com/v21.0/55/feed')
    expect(feed.get('message')).toBe('Hello page')
    expect(feed.get('attached_media[0]')).toBe('{"media_fbid":"p1"}')
    expect(feed.get('attached_media[1]')).toBe('{"media_fbid":"p2"}')
  })
  it('fails as "other" when Facebook gives no post id', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json({ id: 'p1' })).mockResolvedValueOnce(json({ id: 'p2' })).mockResolvedValueOnce(json({}))
    await expect(publishCarouselToFacebook({ pageId: '55', token: 't', imageUrls: ['a', 'b'], caption: '' }, { fetch })).rejects.toMatchObject({ failure: 'other' })
  })
})

describe('publishStoryToFacebook', () => {
  it('uploads the photo unpublished and turns it into a story', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json({ id: 'ph1' })).mockResolvedValueOnce(json({ success: true, post_id: 'st1' }))
    expect(await publishStoryToFacebook({ pageId: '55', token: 't', imageUrl: 'https://img/s.jpg' }, { fetch })).toEqual({ postId: 'st1' })
    expect(fetch.mock.calls[1]![0]).toBe('https://graph.facebook.com/v21.0/55/photo_stories')
    expect(String(fetch.mock.calls[1]![1].body)).toContain('photo_id=ph1')
  })
})
