export interface AutomationRule {
  id: string
  trigger_source: 'dm' | 'comment'
  trigger_type: 'keyword' | 'any'
  trigger_value: string
  media_id: string | null
  reply_mode: 'both' | 'dm_only' | 'public_only'
  dm_message: string
  public_replies: string[]
  is_active: boolean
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
 * keyword rule for every post. DMs: a keyword rule, then a catch-all.
 */
export function pickAutomation(
  rules: AutomationRule[],
  source: 'dm' | 'comment',
  text: string,
  mediaId?: string | null,
): AutomationRule | null {
  const active = rules.filter((r) => r.is_active && r.trigger_source === source)
  const keyword = (r: AutomationRule) => r.trigger_type === 'keyword' && keywordMatches(r.trigger_value, text)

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
