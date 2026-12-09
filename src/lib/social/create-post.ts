import type { SupabaseClient } from '@supabase/supabase-js'
import sharp from 'sharp'
import { AiError, type AiConfig, type AiImage } from '@/lib/ai/types'
import { composeBeforeAfter, ImageError, prepareOriginal, visionCopy } from './compose'
import { CAPTION_PROMPT_VERSION, CaptionError, generateCaption, type CaptionDeps } from './caption'
import { SocialError } from './errors'
import type { PostInput } from './post-input'

export const SOCIAL_BUCKET = 'social-media'
export const POST_COLUMNS =
  'id, account_id, status, service, vehicle, details, before_path, after_path, composite_path, overlay_labels, overlay_logo, caption, ai_model, prompt_version, targets, ig_media_id, fb_post_id, error, published_at, created_at, updated_at'

export const logoPath = (accountId: string) => `${accountId}/logo.png`

export interface PostRow {
  id: string
  account_id: string
  status: 'draft' | 'publishing' | 'published' | 'failed'
  service: string
  vehicle: string
  details: string
  before_path: string
  after_path: string
  composite_path: string
  overlay_labels: boolean
  overlay_logo: boolean
  caption: string
  ai_model: string | null
  prompt_version: string | null
  targets: string[]
  ig_media_id: string | null
  fb_post_id: string | null
  error: string | null
  published_at: string | null
  created_at: string
  updated_at: string
}

export interface CreatePostDeps {
  /** Service-role client: it uploads to storage and writes the row. */
  db: SupabaseClient
  generate: CaptionDeps['generate']
  fontFile: string
  newId: () => string
  logUsage: (usage: import('@/lib/ai/types').AiUsage | null) => Promise<void>
}

export interface CreatePostArgs {
  accountId: string
  userId: string
  input: PostInput
  before: Buffer
  after: Buffer
  /** A logo uploaded with this post; saved as the business's logo for later posts. */
  logo: Buffer | null
  config: AiConfig
  businessName: string | null
}

const asImage = (jpeg: Buffer): AiImage => ({ mediaType: 'image/jpeg', base64: jpeg.toString('base64') })

async function loadSavedLogo(db: SupabaseClient, accountId: string): Promise<Buffer | null> {
  const { data, error } = await db.storage.from(SOCIAL_BUCKET).download(logoPath(accountId))
  if (error || !data) return null
  return Buffer.from(await data.arrayBuffer())
}

/**
 * Turn two raw photos and the owner's notes into a draft post: tidy the photos,
 * build the before/after image, ask the AI for a caption, store everything and
 * save the row. Nothing is uploaded until the caption succeeded.
 */
export async function createPost(deps: CreatePostDeps, args: CreatePostArgs): Promise<PostRow> {
  const { db } = deps
  const { accountId, input } = args

  let logo = args.logo
  if (input.overlayLogo && !logo) logo = await loadSavedLogo(db, accountId)
  if (input.overlayLogo && !logo) throw new SocialError('logo_missing', 409)

  let before: Buffer, after: Buffer, composite: Buffer, vBefore: Buffer, vAfter: Buffer, savedLogo: Buffer | null = null
  try {
    ;[before, after] = await Promise.all([prepareOriginal(args.before), prepareOriginal(args.after)])
    composite = await composeBeforeAfter(before, after, {
      labels: input.overlayLabels,
      logo: input.overlayLogo ? logo : null,
      fontFile: deps.fontFile,
    })
    ;[vBefore, vAfter] = await Promise.all([visionCopy(before), visionCopy(after)])
    if (args.logo) savedLogo = await sharp(args.logo).rotate().resize({ width: 600, height: 600, fit: 'inside', withoutEnlargement: true }).png().toBuffer()
  } catch (err) {
    if (err instanceof ImageError) throw new SocialError('photo_invalid', 422)
    throw err
  }

  let caption: string
  try {
    const result = await generateCaption(
      { generate: deps.generate },
      { config: args.config, input, before: asImage(vBefore), after: asImage(vAfter), businessName: args.businessName },
    )
    caption = result.caption
    await deps.logUsage(result.usage)
  } catch (err) {
    if (err instanceof CaptionError && err.code === 'not_suitable') throw new SocialError('not_suitable', 422)
    if (err instanceof AiError) {
      console.error('[social/create] AI error:', err.code, err.message)
      throw new SocialError('ai_failed', 502)
    }
    throw err
  }

  const id = deps.newId()
  const base = `${accountId}/${id}`
  const paths = { before: `${base}/before.jpg`, after: `${base}/after.jpg`, composite: `${base}/composite.jpg` }
  const uploaded: string[] = []
  const upload = async (path: string, body: Buffer, contentType: string, upsert = false) => {
    const { error } = await db.storage.from(SOCIAL_BUCKET).upload(path, body, { contentType, upsert })
    if (error) throw new Error(error.message)
    if (!upsert) uploaded.push(path)
  }
  try {
    await upload(paths.before, before, 'image/jpeg')
    await upload(paths.after, after, 'image/jpeg')
    await upload(paths.composite, composite, 'image/jpeg')
    if (savedLogo) await upload(logoPath(accountId), savedLogo, 'image/png', true)
    const { data, error } = await db
      .from('social_posts')
      .insert({
        id,
        account_id: accountId,
        created_by: args.userId,
        service: input.service,
        vehicle: input.vehicle,
        details: input.details,
        before_path: paths.before,
        after_path: paths.after,
        composite_path: paths.composite,
        overlay_labels: input.overlayLabels,
        overlay_logo: input.overlayLogo,
        caption,
        ai_model: args.config.model,
        prompt_version: CAPTION_PROMPT_VERSION,
      })
      .select(POST_COLUMNS)
      .single()
    if (error || !data) throw new Error(error?.message ?? 'insert failed')
    return data as PostRow
  } catch (err) {
    console.error('[social/create] save failed:', err instanceof Error ? err.message : err)
    if (uploaded.length) await db.storage.from(SOCIAL_BUCKET).remove(uploaded).catch(() => undefined)
    throw new SocialError('save_failed', 500)
  }
}

export function publicUrl(db: SupabaseClient, path: string): string {
  return db.storage.from(SOCIAL_BUCKET).getPublicUrl(path).data.publicUrl
}

/** The row plus the image URLs the page shows. */
export function withUrls(db: SupabaseClient, row: PostRow) {
  return {
    ...row,
    composite_url: publicUrl(db, row.composite_path),
    before_url: publicUrl(db, row.before_path),
    after_url: publicUrl(db, row.after_path),
  }
}
