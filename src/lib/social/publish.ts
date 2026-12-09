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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export interface PublishDeps {
  fetch?: typeof fetch
  /** Wait between container-status retries. Tests pass a no-op. */
  wait?: (ms: number) => Promise<void>
}

/** Post one photo to an Instagram professional account (container, then publish). */
export async function publishToInstagram(
  args: { igUserId: string; token: string; imageUrl: string; caption: string },
  deps: PublishDeps = {},
): Promise<{ mediaId: string }> {
  const fetchImpl = deps.fetch ?? fetch
  const wait = deps.wait ?? sleep
  const base = `${IG_GRAPH}/${encodeURIComponent(args.igUserId)}`

  const created = await post(fetchImpl, `${base}/media`, {
    image_url: args.imageUrl,
    caption: args.caption,
    access_token: args.token,
  })
  const creationId = typeof created.body.id === 'string' ? created.body.id : null
  if (!created.ok || !creationId) {
    throw new PublishError(created.body.error?.message ?? `Instagram rejected the photo (${created.status})`, classifyPublishFailure(created.body))
  }

  // The container can take a few seconds to process; retry the publish on "not ready".
  for (let attempt = 0; attempt < 5; attempt++) {
    const published = await post(fetchImpl, `${base}/media_publish`, { creation_id: creationId, access_token: args.token })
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

export interface TargetOutcome {
  target: PostTarget
  ok: boolean
  id?: string
  error?: string
  failure?: PublishFailure
}
