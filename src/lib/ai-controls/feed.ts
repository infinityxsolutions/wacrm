import type { SupabaseClient } from '@supabase/supabase-js'

export interface FeedItem {
  id: string
  at: string
  channel: 'whatsapp' | 'instagram' | 'call' | 'system' | 'facebook'
  /** reply, handoff, blocked, paused, resumed, first_message, call_back, capture_phone, add_note ... */
  kind: string
  detail: string
  contact: string | null
}

const PER_SOURCE = 40
export const FEED_LIMIT = 80

type Raw = Record<string, unknown>
const str = (v: unknown) => (typeof v === 'string' ? v : '')

/**
 * One list of what the AI did on its own, newest first. It reads the logs the features already keep
 * (Instagram actions, first messages, call-backs) plus `ai_activity`, which covers WhatsApp replies
 * and every pause or resume. Each source is capped so one busy channel cannot crowd out the rest.
 */
export async function loadAiFeed(db: SupabaseClient, accountId: string): Promise<FeedItem[]> {
  const pull = async (table: string, columns: string): Promise<Raw[]> => {
    const { data, error } = await db
      .from(table)
      .select(columns)
      .eq('account_id', accountId)
      .order('created_at', { ascending: false })
      .limit(PER_SOURCE)
    if (error) {
      console.error(`[ai-controls] could not read ${table}:`, error.message)
      return []
    }
    return (data ?? []) as unknown as Raw[]
  }
  const [activity, instagram, firstTouch, callbacks] = await Promise.all([
    pull('ai_activity', 'id, channel, kind, detail, contact_id, created_at'),
    pull('instagram_ai_actions', 'id, action, detail, created_at'),
    pull('first_touch_log', 'id, contact_id, source, status, detail, created_at'),
    pull('callback_attempts', 'id, contact_id, source, status, detail, summary, quote_service, handed_over, created_at'),
  ])

  const contactIds = [...new Set([...activity, ...firstTouch, ...callbacks].map((r) => str(r.contact_id)).filter(Boolean))]
  const names = new Map<string, string>()
  if (contactIds.length > 0) {
    const { data } = await db.from('contacts').select('id, name, phone').eq('account_id', accountId).in('id', contactIds)
    for (const c of (data ?? []) as Raw[]) names.set(str(c.id), str(c.name) || str(c.phone))
  }
  const who = (r: Raw) => names.get(str(r.contact_id)) || null

  const items: FeedItem[] = [
    ...activity.map((r) => ({ id: `a:${str(r.id)}`, at: str(r.created_at), channel: str(r.channel) as FeedItem['channel'], kind: str(r.kind), detail: str(r.detail), contact: who(r) })),
    ...instagram.map((r) => ({ id: `i:${str(r.id)}`, at: str(r.created_at), channel: 'instagram' as const, kind: str(r.action), detail: str(r.detail), contact: null })),
    ...firstTouch.map((r) => ({
      id: `f:${str(r.id)}`,
      at: str(r.created_at),
      channel: 'whatsapp' as const,
      kind: 'first_message',
      detail: [str(r.source), str(r.status), str(r.detail)].filter(Boolean).join(' · '),
      contact: who(r),
    })),
    ...callbacks.map((r) => ({
      id: `c:${str(r.id)}`,
      at: str(r.created_at),
      channel: 'call' as const,
      kind: 'call_back',
      detail: [str(r.status), r.handed_over === true ? 'handed to a person' : '', str(r.quote_service) && `quoted ${str(r.quote_service)}`, str(r.summary) || str(r.detail)]
        .filter(Boolean)
        .join(' · '),
      contact: who(r),
    })),
  ]
  return items
    .filter((i) => i.at)
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
    .slice(0, FEED_LIMIT)
}
