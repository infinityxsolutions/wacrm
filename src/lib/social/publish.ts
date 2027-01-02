import type { PostTarget } from './post-input'

const IG_GRAPH = 'https://graph.instagram.com/v24.0'
const FB_GRAPH = 'https://graph.facebook.com/v21.0'

export type PublishFailure = 'token_invalid' | 'permission' | 'not_ready' | 'other'

export class PublishError extends Error {
  constructor(
    message: string,
    public readonly failure: PublishFailure,
  ) {
    super(message)
    this.name = 'PublishError'
  }
}

interface GraphErrorBody {
  error?: { message?: string; code?: number; error_subcode?: number }
}

/** Map a Graph error to a stable class. Tokens never appear in the message. */
export function classifyPublishFailure(body: GraphErrorBody | null | undefined): PublishFailure {
  const code = body?.error?.code
  if (code === 190) return 'token_invalid'
  // 10 and 200-299: the app or token lacks a permission (publish scope not granted yet).
  if (code === 10 || (typeof code === 'number' && code >= 200 && code <= 299)) return 'permission'
  // 9007: the media container is not finished processing yet.
  if (code === 9007 || body?.error?.error_subcode === 2207027) return 'not_ready'
  return 'other'
}

async function post(
  fetchImpl: typeof fetch,
  url: string,
  params: Record<string, string>,
): Promise<{ ok: boolean; status: number; body: Record<string, unknown> & GraphErrorBody }> {
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
      signal: AbortSignal.timeout(30_000),
    })
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown> & GraphErrorBody
    return { ok: res.ok, status: res.status, body }
  } catch (err) {
    throw new PublishError(err instanceof Error ? err.message : 'Network error', 'other')
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

export interface PublishDeps {
  fetch?: typeof fetch
  /** Wait between container-status retries. Tests pass a no-op. */
  wait?: (ms: number) => Promise<void>
}

/** Publish a finished container, retrying while Instagram is still processing the media. */
async function publishContainer(
  fetchImpl: typeof fetch,
  wait: (ms: number) => Promise<void>,
  base: string,
  creationId: string,
  token: string,
): Promise<{ mediaId: string }> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const published = await post(fetchImpl, `${base}/media_publish`, { creation_id: creationId, access_token: token })
    const mediaId = typeof published.body.id === 'string' ? published.body.id : null
    if (published.ok && mediaId) return { mediaId }
    const failure = classifyPublishFailure(published.body)
    if (failure !== 'not_ready' || attempt === 4) {
      throw new PublishError(published.body.error?.message ?? `Instagram could not publish (${published.status})`, failure)
    }
    await wait(2000 * (attempt + 1))
  }
  throw new PublishError('Instagram did not finish processing the photo', 'not_ready')
}

async function createContainer(fetchImpl: typeof fetch, base: string, params: Record<string, string>): Promise<string> {
  const created = await post(fetchImpl, `${base}/media`, params)
  const id = typeof created.body.id === 'string' ? created.body.id : null
  if (!created.ok || !id) {
    throw new PublishError(created.body.error?.message ?? `Instagram rejected the photo (${created.status})`, classifyPublishFailure(created.body))
  }
  return id
}

const igBase = (igUserId: string) => `${IG_GRAPH}/${encodeURIComponent(igUserId)}`

/** Post one photo to an Instagram professional account (container, then publish). */
export async function publishToInstagram(
  args: { igUserId: string; token: string; imageUrl: string; caption: string },
  deps: PublishDeps = {},
): Promise<{ mediaId: string }> {
  const fetchImpl = deps.fetch ?? fetch
  const base = igBase(args.igUserId)
  const creationId = await createContainer(fetchImpl, base, {
    image_url: args.imageUrl,
    caption: args.caption,
    access_token: args.token,
  })
  return publishContainer(fetchImpl, deps.wait ?? sleep, base, creationId, args.token)
}

/** Post a carousel of 2 to 10 photos to Instagram: one container per photo, one for the carousel, then publish. */
export async function publishCarouselToInstagram(
  args: { igUserId: string; token: string; imageUrls: string[]; caption: string },
  deps: PublishDeps = {},
): Promise<{ mediaId: string }> {
  if (args.imageUrls.length < 2 || args.imageUrls.length > 10) throw new PublishError('A carousel needs 2 to 10 photos', 'other')
  const fetchImpl = deps.fetch ?? fetch
  const base = igBase(args.igUserId)
  const children: string[] = []
  for (const url of args.imageUrls) {
    children.push(await createContainer(fetchImpl, base, { image_url: url, is_carousel_item: 'true', access_token: args.token }))
  }
  const creationId = await createContainer(fetchImpl, base, {
    media_type: 'CAROUSEL',
    children: children.join(','),
    caption: args.caption,
    access_token: args.token,
  })
  return publishContainer(fetchImpl, deps.wait ?? sleep, base, creationId, args.token)
}

/** Post one photo as an Instagram story. Stories carry no caption. */
export async function publishStoryToInstagram(
  args: { igUserId: string; token: string; imageUrl: string },
  deps: PublishDeps = {},
): Promise<{ mediaId: string }> {
  const fetchImpl = deps.fetch ?? fetch
  const base = igBase(args.igUserId)
  const creationId = await createContainer(fetchImpl, base, { image_url: args.imageUrl, media_type: 'STORIES', access_token: args.token })
  return publishContainer(fetchImpl, deps.wait ?? sleep, base, creationId, args.token)
}

/** Post one photo to a Facebook Page. */
export async function publishToFacebook(
  args: { pageId: string; token: string; imageUrl: string; caption: string },
  deps: PublishDeps = {},
): Promise<{ postId: string }> {
  const fetchImpl = deps.fetch ?? fetch
  const res = await post(fetchImpl, `${FB_GRAPH}/${encodeURIComponent(args.pageId)}/photos`, {
    url: args.imageUrl,
    caption: args.caption,
    published: 'true',
    access_token: args.token,
  })
  const postId = typeof res.body.post_id === 'string' ? res.body.post_id : typeof res.body.id === 'string' ? res.body.id : null
  if (!res.ok || !postId) {
    throw new PublishError(res.body.error?.message ?? `Facebook rejected the photo (${res.status})`, classifyPublishFailure(res.body))
  }
  return { postId }
}

const fbBase = (pageId: string) => `${FB_GRAPH}/${encodeURIComponent(pageId)}`

/** Upload a photo to a Page without publishing it, so it can be attached to a post or a story. */
async function uploadUnpublishedPhoto(fetchImpl: typeof fetch, pageId: string, token: string, url: string): Promise<string> {
  const res = await post(fetchImpl, `${fbBase(pageId)}/photos`, { url, published: 'false', access_token: token })
  const id = typeof res.body.id === 'string' ? res.body.id : null
  if (!res.ok || !id) {
    throw new PublishError(res.body.error?.message ?? `Facebook rejected the photo (${res.status})`, classifyPublishFailure(res.body))
  }
  return id
}

/** Post several photos as one Facebook Page post. */
export async function publishCarouselToFacebook(
  args: { pageId: string; token: string; imageUrls: string[]; caption: string },
  deps: PublishDeps = {},
): Promise<{ postId: string }> {
  if (args.imageUrls.length < 2 || args.imageUrls.length > 10) throw new PublishError('A post needs 2 to 10 photos', 'other')
  const fetchImpl = deps.fetch ?? fetch
  const params: Record<string, string> = { message: args.caption, access_token: args.token }
  for (let i = 0; i < args.imageUrls.length; i++) {
    const id = await uploadUnpublishedPhoto(fetchImpl, args.pageId, args.token, args.imageUrls[i]!)
    params[`attached_media[${i}]`] = JSON.stringify({ media_fbid: id })
  }
  const res = await post(fetchImpl, `${fbBase(args.pageId)}/feed`, params)
  const postId = typeof res.body.id === 'string' ? res.body.id : null
  if (!res.ok || !postId) {
    throw new PublishError(res.body.error?.message ?? `Facebook rejected the post (${res.status})`, classifyPublishFailure(res.body))
  }
  return { postId }
}

/** Post one photo as a Facebook Page story. Stories carry no caption. */
export async function publishStoryToFacebook(
  args: { pageId: string; token: string; imageUrl: string },
  deps: PublishDeps = {},
): Promise<{ postId: string }> {
  const fetchImpl = deps.fetch ?? fetch
  const photoId = await uploadUnpublishedPhoto(fetchImpl, args.pageId, args.token, args.imageUrl)
  const res = await post(fetchImpl, `${fbBase(args.pageId)}/photo_stories`, { photo_id: photoId, access_token: args.token })
  const postId = typeof res.body.post_id === 'string' ? res.body.post_id : typeof res.body.id === 'string' ? res.body.id : null
  if (!res.ok || !postId) {
    throw new PublishError(res.body.error?.message ?? `Facebook rejected the story (${res.status})`, classifyPublishFailure(res.body))
  }
  return { postId }
}

export interface TargetOutcome {
  target: PostTarget
  ok: boolean
  id?: string
  error?: string
  failure?: PublishFailure
}
