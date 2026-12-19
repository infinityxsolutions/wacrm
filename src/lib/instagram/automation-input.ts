import type { AutomationRule, RuleSource } from './matching'

export type AutomationInput = Pick<
  AutomationRule,
  | 'trigger_source'
  | 'trigger_type'
  | 'trigger_value'
  | 'media_id'
  | 'reply_mode'
  | 'dm_message'
  | 'public_replies'
  | 'capture_phone'
  | 'capture_prompt'
  | 'capture_thanks'
  | 'lead_pipeline_id'
  | 'lead_stage_id'
  | 'lead_tag_id'
  | 'require_follow'
  | 'follow_prompt'
> & { name: string }

export type ParseResult = { ok: true; value: AutomationInput } | { ok: false; error: string }

const SOURCES: RuleSource[] = ['dm', 'comment', 'story_reply', 'story_mention', 'ice_breaker']
/** Instagram shows at most 4 ice breakers, each up to 80 characters. */
export const MAX_ICE_BREAKERS = 4
export const ICE_BREAKER_MAX_CHARS = 80
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** Instagram allows about 1000 characters per message. */
export const MAX_DM_CHARS = 1000
/** Used when a rule collects numbers but the owner wrote no question. */
export const DEFAULT_PROMPT_LENGTH = 76
/** Room for the follow prompt in a DM and the follow message a non-follower is sent. */
export const MAX_FOLLOW_PROMPT_CHARS = 500

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const uuidOrNull = (v: unknown) => (typeof v === 'string' && UUID.test(v) ? v : null)

/** Validate and normalise an automation create/edit body. */
export function parseAutomationInput(raw: unknown): ParseResult {
  const b = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const name = text(b.name, 100)
  if (!name) return { ok: false, error: 'name' }
  const source = SOURCES.find((s) => s === b.trigger_source)
  if (!source) return { ok: false, error: 'trigger_source' }
  // A story mention has no text to match, so it always answers.
  const type = source === 'story_mention' || source === 'ice_breaker' || b.trigger_type === 'any' ? 'any' : 'keyword'

  let keywords = ''
  if (source === 'ice_breaker') {
    // The button text people see: keep the owner's capitalisation.
    keywords = text(b.trigger_value, ICE_BREAKER_MAX_CHARS).replace(/\s+/g, ' ')
    if (!keywords) return { ok: false, error: 'question' }
  } else if (type === 'keyword') {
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

  // Comments and story replies can be limited to one post / one story.
  let mediaId: string | null = null
  const canTarget = source === 'comment' || source === 'story_reply'
  if (canTarget && b.media_id !== undefined && b.media_id !== null && b.media_id !== '') {
    mediaId = String(b.media_id).trim()
    if (!/^[0-9]{5,30}$/.test(mediaId)) return { ok: false, error: 'media_id' }
  }
  if (source === 'comment' && type === 'any' && !mediaId) return { ok: false, error: 'any_needs_post' }

  const mode = source === 'comment' && (b.reply_mode === 'dm_only' || b.reply_mode === 'public_only') ? b.reply_mode : 'both'
  const dm = text(b.dm_message, MAX_DM_CHARS)
  if (mode !== 'public_only' && !dm) return { ok: false, error: 'dm_message' }

  const replies =
    source === 'comment' && mode !== 'dm_only'
      ? (Array.isArray(b.public_replies) ? b.public_replies : String(b.public_replies ?? '').split('\n'))
          .map((r) => text(r, 300))
          .filter(Boolean)
          .slice(0, 10)
      : []

  // Follow gate: the message is held back until the person follows. It needs a DM to send.
  const gate = b.require_follow === true
  if (gate && mode === 'public_only') return { ok: false, error: 'follow_needs_dm' }

  // Lead capture: ask for a phone number after the reply, then create the prospect.
  const capture = b.capture_phone === true
  if (capture && mode === 'public_only') return { ok: false, error: 'capture_needs_dm' }
  const prompt = capture ? text(b.capture_prompt, 300) : ''
  if (capture && dm.length + 2 + (prompt.length || DEFAULT_PROMPT_LENGTH) > MAX_DM_CHARS) return { ok: false, error: 'too_long' }
  const pipeline = capture ? uuidOrNull(b.lead_pipeline_id) : null
  const stage = capture ? uuidOrNull(b.lead_stage_id) : null
  if (capture && !!pipeline !== !!stage) return { ok: false, error: 'pipeline_stage' }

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
      capture_phone: capture,
      capture_prompt: prompt,
      capture_thanks: capture ? text(b.capture_thanks, 500) : '',
      lead_pipeline_id: pipeline,
      lead_stage_id: stage,
      lead_tag_id: capture ? uuidOrNull(b.lead_tag_id) : null,
      require_follow: gate,
      follow_prompt: gate ? text(b.follow_prompt, MAX_FOLLOW_PROMPT_CHARS) : '',
    },
  }
}
