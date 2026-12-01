import type { AutomationRule } from './matching'

export type AutomationInput = Pick<
  AutomationRule,
  'trigger_source' | 'trigger_type' | 'trigger_value' | 'media_id' | 'reply_mode' | 'dm_message' | 'public_replies'
> & { name: string }

export type ParseResult = { ok: true; value: AutomationInput } | { ok: false; error: string }

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

/** Validate and normalise an automation create/edit body. */
export function parseAutomationInput(raw: unknown): ParseResult {
  const b = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const name = text(b.name, 100)
  if (!name) return { ok: false, error: 'name' }
  if (b.trigger_source !== 'dm' && b.trigger_source !== 'comment') return { ok: false, error: 'trigger_source' }
  const source = b.trigger_source
  const type = b.trigger_type === 'any' ? 'any' : 'keyword'

  let keywords = ''
  if (type === 'keyword') {
    const list = [
      ...new Set(
        String(b.trigger_value ?? '')
          .split(/[,\n]/)
          .map((k) => k.trim().toLowerCase().slice(0, 60))
          .filter(Boolean),
      ),
    ].slice(0, 20)
    if (list.length === 0) return { ok: false, error: 'keywords' }
    keywords = list.join(',')
  }

  let mediaId: string | null = null
  if (source === 'comment' && b.media_id !== undefined && b.media_id !== null && b.media_id !== '') {
    mediaId = String(b.media_id).trim()
    if (!/^[0-9]{5,30}$/.test(mediaId)) return { ok: false, error: 'media_id' }
  }
  if (source === 'comment' && type === 'any' && !mediaId) return { ok: false, error: 'any_needs_post' }

  const mode = source === 'comment' && (b.reply_mode === 'dm_only' || b.reply_mode === 'public_only') ? b.reply_mode : 'both'
  const dm = text(b.dm_message, 1000)
  if (mode !== 'public_only' && !dm) return { ok: false, error: 'dm_message' }

  const replies =
    source === 'comment' && mode !== 'dm_only'
      ? (Array.isArray(b.public_replies) ? b.public_replies : String(b.public_replies ?? '').split('\n'))
          .map((r) => text(r, 300))
          .filter(Boolean)
          .slice(0, 10)
      : []

  return {
    ok: true,
    value: {
      name,
      trigger_source: source,
      trigger_type: type,
      trigger_value: keywords,
      media_id: mediaId,
      reply_mode: mode,
      dm_message: mode === 'public_only' ? '' : dm,
      public_replies: replies,
    },
  }
}
