export type RuleSource = 'dm' | 'comment' | 'story_reply' | 'story_mention' | 'ice_breaker'

export interface AutomationRule {
  id: string
  trigger_source: RuleSource
  trigger_type: 'keyword' | 'any'
  trigger_value: string
  media_id: string | null
  reply_mode: 'both' | 'dm_only' | 'public_only'
  dm_message: string
  public_replies: string[]
  is_active: boolean
  capture_phone: boolean
  capture_prompt: string
  capture_thanks: string
  lead_pipeline_id: string | null
  lead_stage_id: string | null
  lead_tag_id: string | null
  require_follow: boolean
  follow_prompt: string
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Whole-word, case-insensitive keyword match. "hi" matches "hi there" but not
 * "this". Unicode-aware, so Hindi and other scripts work too (a plain \b does not).
 */
export function keywordMatches(triggerValue: string, text: string): boolean {
  const haystack = text.toLowerCase()
  return triggerValue
    .split(',')
    .map((k) => k.trim().toLowerCase())
    .filter(Boolean)
    .some((k) => new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(k)}(?![\\p{L}\\p{N}_])`, 'u').test(haystack))
}

/**
 * Pick the rule that should answer. Comments: a rule for this exact post
 * that answers everything, then a keyword rule for this post, then a
 * keyword rule for every post. DMs: a keyword rule, then a catch-all. Story
 * replies: a rule for that exact story first, then general ones (keyword, then
 * catch-all). Story mentions have no text, so the first active rule answers.
 */
export function pickAutomation(
  rules: AutomationRule[],
  source: RuleSource,
  text: string,
  mediaId?: string | null,
): AutomationRule | null {
  const active = rules.filter((r) => r.is_active && r.trigger_source === source)
  const keyword = (r: AutomationRule) => r.trigger_type === 'keyword' && keywordMatches(r.trigger_value, text)

  if (source === 'story_mention') return active[0] ?? null

  if (source === 'story_reply') {
    const forStory = active.filter((r) => mediaId && r.media_id === mediaId)
    const general = active.filter((r) => !r.media_id)
    return (
      forStory.find(keyword) ??
      forStory.find((r) => r.trigger_type === 'any') ??
      general.find(keyword) ??
      general.find((r) => r.trigger_type === 'any') ??
      null
    )
  }

  if (source === 'comment') {
    const forPost = active.filter((r) => mediaId && r.media_id === mediaId)
    return (
      forPost.find((r) => r.trigger_type === 'any') ??
      forPost.find(keyword) ??
      active.filter((r) => !r.media_id).find(keyword) ??
      null
    )
  }
  return active.find(keyword) ?? active.find((r) => r.trigger_type === 'any') ?? null
}

export const ICE_BREAKER_PREFIX = 'ICE_BREAKER_'

/** The ice-breaker rule a tapped button's payload points at (active rules only). */
export function findIceBreaker(rules: AutomationRule[], payload: string | null | undefined): AutomationRule | null {
  if (!payload?.startsWith(ICE_BREAKER_PREFIX)) return null
  const id = payload.slice(ICE_BREAKER_PREFIX.length)
  return rules.find((r) => r.id === id && r.is_active && r.trigger_source === 'ice_breaker') ?? null
}
