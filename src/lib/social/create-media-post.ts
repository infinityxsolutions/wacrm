import type { SupabaseClient } from '@supabase/supabase-js'
import { AiError, type AiConfig, type AiImage } from '@/lib/ai/types'
import { generatePostCopy, CopyError, COPY_PROMPT_VERSION, type CopyDeps } from './copy'
import { POST_COLUMNS, SOCIAL_BUCKET, normalizePost, type PostKind, type PostRow } from './create-post'
import { SocialError } from './errors'
import { FormatError, MAX_CAROUSEL_PHOTOS, MIN_CAROUSEL_PHOTOS, prepareForFormat, visionThumb } from './formats'
import type { MediaPostInput } from './post-input'

export interface CreateMediaPostDeps {
  /** Service-role client: it uploads to storage and writes the row. */
  db: SupabaseClient
  generate: CopyDeps['generate']
  newId: () => string
  logUsage: (usage: import('@/lib/ai/types').AiUsage | null) => Promise<void>
}

export interface CreateMediaPostArgs {
  accountId: string
  userId: string
  input: MediaPostInput
  /** The raw photos in order: one makes a photo post, two to ten a carousel. */
  photos: Buffer[]
  config: AiConfig
  businessName: string | null
}

const asImage = (jpeg: Buffer): AiImage => ({ mediaType: 'image/jpeg', base64: jpeg.toString('base64') })

/** Which kind of post these photos make, or an error if the count does not fit the format. */
export function kindFor(count: number, format: MediaPostInput['format']): PostKind {
  if (count < 1 || count > MAX_CAROUSEL_PHOTOS) throw new SocialError('invalid', 400)
  if (count === 1) return 'image'
  // A story is one photo; a carousel needs at least two and at most ten.
  if (format === 'story' || count < MIN_CAROUSEL_PHOTOS) throw new SocialError('invalid', 400)
  return 'carousel'
}

/**
 * Turn photos and a topic into a draft: size every photo for the chosen format, ask the AI
 * for the Instagram caption, the Facebook caption and the hashtags, store the photos and
 * save the row. Nothing is uploaded until the AI has answered.
 */
export async function createMediaPost(deps: CreateMediaPostDeps, args: CreateMediaPostArgs): Promise<PostRow> {
  const { db } = deps
  const { accountId, input } = args
  const kind = kindFor(args.photos.length, input.format)

  let prepared: Buffer[]
  let thumbs: Buffer[]
  try {
    prepared = await Promise.all(args.photos.map((p) => prepareForFormat(p, input.format, input.fit)))
    // A vision copy of the first few photos is enough for the AI and keeps the cost flat.
    thumbs = await Promise.all(prepared.slice(0, 4).map((p) => visionThumb(p)))
  } catch (err) {
    if (err instanceof FormatError) throw new SocialError('photo_invalid', 422)
    throw err
  }

  let copy: Awaited<ReturnType<typeof generatePostCopy>>
  try {
    copy = await generatePostCopy(
      { generate: deps.generate },
      {
        config: args.config,
        input: {
          topic: input.topic,
          goal: input.goal,
          details: input.details,
          businessName: args.businessName,
          format: input.format,
          photoCount: prepared.length,
        },
        images: thumbs.map(asImage),
      },
    )
    await deps.logUsage(copy.usage)
  } catch (err) {
    if (err instanceof CopyError && err.code === 'not_suitable') throw new SocialError('not_suitable', 422)
    if (err instanceof AiError) {
      console.error('[social/create-media] AI error:', err.code, err.message)
      throw new SocialError('ai_failed', 502)
    }
    throw err
  }

  const id = deps.newId()
  const paths = prepared.map((_, i) => `${accountId}/${id}/media-${i + 1}.jpg`)
  const uploaded: string[] = []
  try {
    for (let i = 0; i < prepared.length; i++) {
      const { error } = await db.storage.from(SOCIAL_BUCKET).upload(paths[i]!, prepared[i]!, { contentType: 'image/jpeg', upsert: false })
      if (error) throw new Error(error.message)
      uploaded.push(paths[i]!)
    }
    const { data, error } = await db
      .from('social_posts')
      .insert({
        id,
        account_id: accountId,
        created_by: args.userId,
        kind,
        format: input.format,
        service: input.topic.slice(0, 100) || (kind === 'carousel' ? 'Carousel post' : 'Photo post'),
        vehicle: '',
        details: input.details,
        topic: input.topic,
        goal: input.goal,
        media_paths: paths,
        // The cover: what the page shows, and the image a single-photo post publishes.
        composite_path: paths[0],
        caption: copy.instagramCaption,
        hashtags: copy.hashtags.join(' '),
        fb_caption: copy.facebookCaption,
        ai_model: args.config.model,
        prompt_version: COPY_PROMPT_VERSION,
      })
      .select(POST_COLUMNS)
      .single()
    if (error || !data) throw new Error(error?.message ?? 'insert failed')
    return normalizePost(data as unknown as PostRow)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error('[social/create-media] save failed:', message)
    if (uploaded.length) await db.storage.from(SOCIAL_BUCKET).remove(uploaded).catch(() => undefined)
    // Migration 127 adds the columns a photo or carousel post needs; until it runs the insert names a missing column.
    if (/column .* does not exist|schema cache|could not find the/i.test(message)) throw new SocialError('update_needed', 503)
    throw new SocialError('save_failed', 500)
  }
}
