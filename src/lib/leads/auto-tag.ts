import type { SupabaseClient } from '@supabase/supabase-js'
import { addContactTagIfAbsent } from '@/lib/contacts/tag-write'
import { runAutomationsForTrigger } from '@/lib/automations/engine'

// Tags for people who came from an ad: the account's own "Ad lead" tag, plus the tag for the
// service the ad or its form was about. Only tags the owner already has are used; none are created.

export const AD_LEAD_TAG = 'ad lead'

/** Words left after dropping "lead" that say how a lead is doing, not what it wants ("Hot lead"). */
const NOT_A_SERVICE = new Set(['ad', 'hot', 'warm', 'cold', 'new', 'old', 'lost', 'won'])

const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim()

/** "Laser root canal treatment" -> "laser root canal", "PPF Lead" -> "ppf". Null when nothing usable is left. */
function serviceName(tag: string): string | null {
  const core = words(tag).replace(/ (treatments?|leads?)$/, '')
  return core.length >= 3 && !NOT_A_SERVICE.has(core) ? core : null
}

/**
 * Which of the account's tags fit this lead. `texts` go from most to least reliable; the first one
 * that names a service decides, and there the longest name wins ("laser root canal" over "root canal").
 */
export function pickLeadTags(
  tags: readonly { id: string; name: string }[],
  texts: readonly (string | null | undefined)[],
): string[] {
  const picked = tags.filter((t) => words(t.name) === AD_LEAD_TAG).slice(0, 1)
  const services = tags
    .map((tag) => ({ tag, core: serviceName(tag.name) }))
    .filter((s): s is { tag: { id: string; name: string }; core: string } => s.core !== null)
    .sort((a, b) => b.core.length - a.core.length)
  for (const text of texts) {
    if (!text) continue
    const haystack = ` ${words(text)} `
    const hit = services.find((s) => haystack.includes(` ${s.core} `))
    if (hit) {
      picked.push(hit.tag)
      break
    }
  }
  return picked.map((t) => t.id)
}

const STANDARD_FIELD = /^(full_name|first_name|last_name|name|phone|phone_number|email|city|state|zip|post_code|street_address|inbox_url)$/i

/** The questions a lead form asked. They name the offer even when Meta leaves the ad out. */
export function formQuestions(fieldData: readonly { name: string }[]): string {
  return fieldData.map((f) => f.name).filter((n) => !STANDARD_FIELD.test(n)).join(' . ')
}

/** Tags the contact and runs any "tag added" automation. Never throws: a lead matters more than its tag. */
export async function tagAdLead(
  db: SupabaseClient,
  args: { accountId: string; contactId: string; texts: readonly (string | null | undefined)[] },
): Promise<void> {
  try {
    const { data, error } = await db.from('tags').select('id, name').eq('account_id', args.accountId)
    if (error) throw error
    for (const tagId of pickLeadTags((data ?? []) as { id: string; name: string }[], args.texts)) {
      const added = await addContactTagIfAbsent(db, { accountId: args.accountId, contactId: args.contactId, tagId })
      if (!added) continue
      await runAutomationsForTrigger({
        accountId: args.accountId,
        triggerType: 'tag_added',
        contactId: args.contactId,
        context: { tag_id: tagId },
      })
    }
  } catch (err) {
    console.error('[leads] tagging an ad lead failed:', err instanceof Error ? err.message : err)
  }
}
