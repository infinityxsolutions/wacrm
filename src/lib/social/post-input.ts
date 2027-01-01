export const MAX_PHOTO_BYTES = 8 * 1024 * 1024
export const ALLOWED_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const
export const MAX_CAPTION_LENGTH = 2200
export const MAX_FB_CAPTION_LENGTH = 5000
export const MAX_HASHTAGS_LENGTH = 600
/** A post can be scheduled at least this far ahead, and at most this far. */
export const MIN_SCHEDULE_LEAD_MS = 2 * 60 * 1000
export const MAX_SCHEDULE_AHEAD_MS = 60 * 24 * 60 * 60 * 1000

export type PostTarget = 'instagram' | 'facebook'

import { isFitMode, isPostFormat, isPostGoal, type FitMode, type PostFormat, type PostGoal } from './kinds'

export interface PostInput {
  service: string
  vehicle: string
  details: string
  overlayLabels: boolean
  overlayLogo: boolean
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string }

const text = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '')
const flag = (v: unknown, fallback: boolean): boolean => {
  if (typeof v !== 'string') return fallback
  const s = v.trim().toLowerCase()
  if (s === 'true' || s === '1' || s === 'on') return true
  if (s === 'false' || s === '0' || s === 'off') return false
  return fallback
}

/** Validate the typed fields of a new photo post. `error` names the failing field. */
export function parsePostInput(fields: Record<string, unknown>): ParseResult<PostInput> {
  const service = text(fields.service)
  if (service.length < 1 || service.length > 100) return { ok: false, error: 'service' }
  const vehicle = text(fields.vehicle)
  if (vehicle.length > 100) return { ok: false, error: 'vehicle' }
  // Details keep their line breaks (a short list of facts), only trimmed.
  const details = typeof fields.details === 'string' ? fields.details.replace(/\r\n/g, '\n').trim() : ''
  if (details.length > 600) return { ok: false, error: 'details' }
  return {
    ok: true,
    value: {
      service,
      vehicle,
      details,
      overlayLabels: flag(fields.overlay_labels, true),
      overlayLogo: flag(fields.overlay_logo, false),
    },
  }
}

/** Check an uploaded photo's declared type and size before reading it. */
export function validatePhoto(file: { type: string; size: number } | null | undefined): ParseResult<true> {
  if (!file || file.size <= 0) return { ok: false, error: 'missing' }
  if (!(ALLOWED_PHOTO_TYPES as readonly string[]).includes(file.type)) return { ok: false, error: 'type' }
  if (file.size > MAX_PHOTO_BYTES) return { ok: false, error: 'size' }
  return { ok: true, value: true }
}

/** Parse the publish request: which networks, optionally a final caption edit. */
export function parsePublishInput(body: unknown): ParseResult<{ targets: PostTarget[]; caption: string | null }> {
  if (!body || typeof body !== 'object') return { ok: false, error: 'body' }
  const raw = body as { targets?: unknown; caption?: unknown }
  if (!Array.isArray(raw.targets) || raw.targets.length === 0) return { ok: false, error: 'targets' }
  const targets: PostTarget[] = []
  for (const t of raw.targets) {
    if (t !== 'instagram' && t !== 'facebook') return { ok: false, error: 'targets' }
    if (!targets.includes(t)) targets.push(t)
  }
  let caption: string | null = null
  if (raw.caption !== undefined && raw.caption !== null) {
    if (typeof raw.caption !== 'string') return { ok: false, error: 'caption' }
    caption = raw.caption.trim()
    if (caption.length < 1 || caption.length > MAX_CAPTION_LENGTH) return { ok: false, error: 'caption' }
  }
  return { ok: true, value: { targets, caption } }
}

export function parseCaptionEdit(body: unknown): ParseResult<string> {
  const raw = body && typeof body === 'object' ? (body as { caption?: unknown }).caption : undefined
  if (typeof raw !== 'string') return { ok: false, error: 'caption' }
  const caption = raw.trim()
  if (caption.length > MAX_CAPTION_LENGTH) return { ok: false, error: 'caption' }
  return { ok: true, value: caption }
}

export interface MediaPostInput {
  format: PostFormat
  fit: FitMode
  goal: PostGoal
  topic: string
  details: string
}

/** Validate the typed fields of a photo or carousel post. `error` names the failing field. */
export function parseMediaInput(fields: Record<string, unknown>): ParseResult<MediaPostInput> {
  const format = typeof fields.format === 'string' ? fields.format.trim() : 'portrait'
  if (!isPostFormat(format)) return { ok: false, error: 'format' }
  const fit = typeof fields.fit === 'string' && fields.fit.trim() ? fields.fit.trim() : 'cover'
  if (!isFitMode(fit)) return { ok: false, error: 'fit' }
  const goal = typeof fields.goal === 'string' && fields.goal.trim() ? fields.goal.trim() : 'showcase'
  if (!isPostGoal(goal)) return { ok: false, error: 'goal' }
  const topic = text(fields.topic)
  if (topic.length > 300) return { ok: false, error: 'topic' }
  const details = typeof fields.details === 'string' ? fields.details.replace(/\r\n/g, '\n').trim() : ''
  if (details.length > 600) return { ok: false, error: 'details' }
  return { ok: true, value: { format, fit, goal, topic, details } }
}

export interface PostEdit {
  caption?: string
  hashtags?: string
  fbCaption?: string
}

/** A PATCH of a post's words: any of the Instagram caption, the hashtags and the Facebook caption. */
export function parsePostEdit(body: unknown): ParseResult<PostEdit> {
  if (!body || typeof body !== 'object') return { ok: false, error: 'body' }
  const raw = body as { caption?: unknown; hashtags?: unknown; fb_caption?: unknown }
  const edit: PostEdit = {}
  if (raw.caption !== undefined) {
    if (typeof raw.caption !== 'string' || raw.caption.trim().length > MAX_CAPTION_LENGTH) return { ok: false, error: 'caption' }
    edit.caption = raw.caption.trim()
  }
  if (raw.hashtags !== undefined) {
    if (typeof raw.hashtags !== 'string' || raw.hashtags.trim().length > MAX_HASHTAGS_LENGTH) return { ok: false, error: 'hashtags' }
    edit.hashtags = raw.hashtags.replace(/\s+/g, ' ').trim()
  }
  if (raw.fb_caption !== undefined) {
    if (typeof raw.fb_caption !== 'string' || raw.fb_caption.trim().length > MAX_FB_CAPTION_LENGTH) return { ok: false, error: 'fb_caption' }
    edit.fbCaption = raw.fb_caption.trim()
  }
  if (edit.caption === undefined && edit.hashtags === undefined && edit.fbCaption === undefined) return { ok: false, error: 'body' }
  return { ok: true, value: edit }
}

/** Schedule a post: which networks and when (an ISO time). Bounded so a typo cannot park it for years. */
export function parseScheduleInput(body: unknown, now: Date = new Date()): ParseResult<{ targets: PostTarget[]; scheduledAt: string }> {
  const base = parsePublishInput(body)
  if (!base.ok) return base
  const raw = (body as { scheduled_at?: unknown }).scheduled_at
  if (typeof raw !== 'string') return { ok: false, error: 'scheduled_at' }
  const when = new Date(raw)
  if (Number.isNaN(when.getTime())) return { ok: false, error: 'scheduled_at' }
  const lead = when.getTime() - now.getTime()
  if (lead < MIN_SCHEDULE_LEAD_MS) return { ok: false, error: 'scheduled_past' }
  if (lead > MAX_SCHEDULE_AHEAD_MS) return { ok: false, error: 'scheduled_far' }
  return { ok: true, value: { targets: base.value.targets, scheduledAt: when.toISOString() } }
}
