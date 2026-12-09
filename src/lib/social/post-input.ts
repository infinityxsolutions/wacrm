export const MAX_PHOTO_BYTES = 8 * 1024 * 1024
export const ALLOWED_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const
export const MAX_CAPTION_LENGTH = 2200

export type PostTarget = 'instagram' | 'facebook'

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
