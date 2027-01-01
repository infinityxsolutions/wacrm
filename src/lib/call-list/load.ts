import type { SupabaseClient } from '@supabase/supabase-js'
import { loadChats } from '@/lib/messages/load'
import { localDay, safeTimezone } from '@/lib/owner-alerts/alerts'
import {
  CLOSED,
  phoneInFormText,
  phoneTail,
  plain,
  sortCallList,
  toCallListItem,
  type CallListItem,
  type FollowUpStatus,
  type FormAnswer,
  type PersonFacts,
  type PersonMessage,
} from './rules'

const DAYS = 30
const MESSAGE_DAYS = 14
const CACHE_MS = 30 * 1000
const cache = new Map<string, { at: number; items: Promise<CallListItem[]> }>()

/** The menu, the alert bar and the page all ask for this every minute, so an answer is kept for 30 seconds. */
export function loadCallList(db: SupabaseClient, accountId: string): Promise<CallListItem[]> {
  const hit = cache.get(accountId)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.items
  const items = buildCallList(db, accountId, new Date())
  cache.set(accountId, { at: Date.now(), items })
  items.catch(() => cache.delete(accountId))
  return items
}

export const forgetCallList = (accountId: string) => cache.delete(accountId)

const SKIP_FIELD = /^(full_name|first_name|last_name|name|phone|phone_number|email|inbox_url)$/i

interface FollowUpColumns {
  follow_up_status: FollowUpStatus | null
  follow_up_note: string | null
  follow_up_at: string | null
}
const FOLLOW_UP = 'follow_up_status, follow_up_note, follow_up_at'
const followUp = (r: FollowUpColumns | undefined): PersonFacts['followUp'] => ({
  status: r?.follow_up_status ?? null,
  note: r?.follow_up_note ?? null,
  at: r?.follow_up_at ?? null,
})

const OWNER_OUTCOME: Record<string, FollowUpStatus> = { booked: 'booked', not_interested: 'not_interested', call_back: 'call_later' }

/** The latest of what the team did here and the button the owner tapped on a WhatsApp alert. */
export function latestFollowUp(c: FollowUpColumns & { owner_outcome: string | null; owner_outcome_at: string | null }): PersonFacts['followUp'] {
  const here = followUp(c)
  const tapped = c.owner_outcome ? OWNER_OUTCOME[c.owner_outcome] : undefined
  if (!tapped || !c.owner_outcome_at || (here.at && new Date(here.at) >= new Date(c.owner_outcome_at))) return here
  return { status: tapped, note: here.note, at: c.owner_outcome_at }
}

/** `db` is the service role: every query here is limited to `accountId`. */
export async function buildCallList(db: SupabaseClient, accountId: string, now: Date): Promise<CallListItem[]> {
  const ago = (days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString()
  const [chats, settings, contacts, wa, ig, igLeads, ms, forms, qualified, booked, deals, optOuts, waMsgs, igMsgs, msMsgs] = await Promise.all([
    loadChats(db, accountId, now.getTime()),
    db.from('appointment_settings').select('timezone').eq('account_id', accountId).maybeSingle(),
    db
      .from('contacts')
      .select(`id, name, phone, source, ad_id, ad_headline, created_at, owner_outcome, owner_outcome_at, ${FOLLOW_UP}, contact_tags(tags(name))`)
      .eq('account_id', accountId)
      .gte('updated_at', ago(DAYS))
      .order('updated_at', { ascending: false })
      .limit(1000),
    db.from('conversations').select('id, contact_id').eq('account_id', accountId).gte('last_message_at', ago(DAYS)).limit(1000),
    db.from('instagram_conversations').select(`id, sender_username, created_at, ${FOLLOW_UP}`).eq('account_id', accountId).gte('last_message_at', ago(DAYS)).limit(1000),
    db.from('instagram_leads').select('conversation_id, contact_id').eq('account_id', accountId).not('contact_id', 'is', null).limit(1000),
    db.from('messenger_conversations').select(`id, sender_name, contact_id, created_at, ${FOLLOW_UP}`).eq('account_id', accountId).gte('last_message_at', ago(DAYS)).limit(1000),
    db.from('facebook_leads').select('contact_id, field_data, created_at').eq('account_id', accountId).gte('created_at', ago(DAYS)).order('created_at', { ascending: false }).limit(1000),
    db.from('lead_qualification').select('contact_id, answers, status').eq('account_id', accountId).in('status', ['qualified', 'ready']).limit(1000),
    db.from('appointments').select('contact_id').eq('account_id', accountId).in('status', ['booked', 'confirmed']).gte('ends_at', now.toISOString()).limit(1000),
    db.from('deals').select('contact_id, status').eq('account_id', accountId).in('status', ['won', 'lost']).limit(1000),
    db.from('nurture_contacts').select('channel, conversation_id, contact_id, refusal').eq('account_id', accountId).or('opted_out.eq.true,refusal.eq.hard').limit(1000),
    db
      .from('messages')
      .select('conversation_id, content_text, created_at, conversations!inner(account_id)')
      .eq('conversations.account_id', accountId)
      .eq('sender_type', 'customer')
      .gte('created_at', ago(MESSAGE_DAYS))
      .order('created_at', { ascending: false })
      .limit(1000),
    db.from('instagram_messages').select('conversation_id, content, created_at').eq('account_id', accountId).eq('direction', 'in').gte('created_at', ago(MESSAGE_DAYS)).order('created_at', { ascending: false }).limit(1000),
    db.from('messenger_messages').select('conversation_id, text, created_at').eq('account_id', accountId).eq('direction', 'inbound').gte('created_at', ago(MESSAGE_DAYS)).order('created_at', { ascending: false }).limit(1000),
  ])
  for (const r of [settings, contacts, wa, ig, igLeads, ms, forms, qualified, booked, deals, optOuts, waMsgs, igMsgs, msMsgs]) if (r.error) throw r.error

  type ContactRow = FollowUpColumns & {
    id: string
    name: string | null
    phone: string | null
    source: string | null
    ad_id: string | null
    ad_headline: string | null
    created_at: string
    owner_outcome: string | null
    owner_outcome_at: string | null
    contact_tags: { tags: { name: string } | null }[] | null
  }
  type IgRow = FollowUpColumns & { id: string; sender_username: string | null; created_at: string }
  type MsRow = FollowUpColumns & { id: string; sender_name: string | null; contact_id: string | null; created_at: string }

  const contactRows = (contacts.data ?? []) as unknown as ContactRow[]
  const known = new Set(contactRows.map((c) => c.id))
  const byPhone = new Map<string, string>()
  for (const c of contactRows) {
    const tail = phoneTail(c.phone)
    if (tail && !byPhone.has(tail)) byPhone.set(tail, c.id)
  }

  // Everything a person wrote, per chat.
  const written = new Map<string, PersonMessage[]>()
  const write = (chat: string, text: string | null, at: string) => {
    const list = written.get(chat)
    if (list) list.push({ text: text ?? '', at })
    else written.set(chat, [{ text: text ?? '', at }])
  }
  for (const m of (waMsgs.data ?? []) as unknown as { conversation_id: string; content_text: string | null; created_at: string }[]) write(`whatsapp:${m.conversation_id}`, m.content_text, m.created_at)
  for (const m of (igMsgs.data ?? []) as { conversation_id: string; content: string; created_at: string }[]) write(`instagram:${m.conversation_id}`, m.content, m.created_at)
  for (const m of (msMsgs.data ?? []) as { conversation_id: string; text: string | null; created_at: string }[]) write(`messenger:${m.conversation_id}`, m.text, m.created_at)

  // Which contact a chat belongs to. One person often has a form, a WhatsApp chat and an Instagram chat.
  const owner = new Map<string, string>()
  const link = (chat: string, contactId: string | null) => {
    if (contactId && known.has(contactId)) owner.set(chat, contactId)
  }
  for (const c of (wa.data ?? []) as { id: string; contact_id: string | null }[]) link(`whatsapp:${c.id}`, c.contact_id)
  for (const l of (igLeads.data ?? []) as { conversation_id: string; contact_id: string | null }[]) link(`instagram:${l.conversation_id}`, l.contact_id)
  for (const c of (ms.data ?? []) as unknown as MsRow[]) link(`messenger:${c.id}`, c.contact_id)
  for (const [chat, messages] of written) {
    if (owner.has(chat)) continue
    const tail = messages.map((m) => phoneInFormText(m.text)).find(Boolean)
    if (tail) link(chat, byPhone.get(tail) ?? null)
  }

  // People type their real name in a form; a chat often only gives a handle.
  const formName = new Map<string, string>()
  const formOf = new Map<string, NonNullable<PersonFacts['form']>>()
  for (const f of (forms.data ?? []) as { contact_id: string | null; field_data: { name?: string; values?: string[] }[] | null; created_at: string }[]) {
    if (!f.contact_id || formOf.has(f.contact_id) || !Array.isArray(f.field_data)) continue
    const typed = f.field_data.find((d) => d.name === 'full_name')?.values?.[0]?.trim()
    if (typed && typed.length > 1) formName.set(f.contact_id, typed)
    const answers: FormAnswer[] = f.field_data.flatMap((d) => {
      const answer = plain((d.values ?? []).join(', '))
      return d.name && answer && !SKIP_FIELD.test(d.name) ? [{ question: plain(d.name), answer }] : []
    })
    formOf.set(f.contact_id, { at: f.created_at, answers })
  }
  const answersOf = new Map(((qualified.data ?? []) as { contact_id: string; answers: Record<string, unknown> | null }[]).map((q) => [q.contact_id, q.answers ?? {}]))
  const settled = new Set([...(booked.data ?? []), ...(deals.data ?? [])].map((r) => (r as { contact_id: string | null }).contact_id))
  // "Booked" and "Not interested" also set opted_out, to stop the automatic follow-ups. That is the
  // team's own mark, not the customer asking to be left alone, so it does not hide a new message.
  const closedByTeam = new Set<string>()
  for (const c of contactRows) if (CLOSED.has(latestFollowUp(c).status ?? '')) closedByTeam.add(`contact:${c.id}`)
  for (const c of (ig.data ?? []) as unknown as IgRow[]) if (CLOSED.has(c.follow_up_status ?? '')) closedByTeam.add(`instagram:${c.id}`)
  for (const c of (ms.data ?? []) as unknown as MsRow[]) if (CLOSED.has(c.follow_up_status ?? '')) closedByTeam.add(`messenger:${c.id}`)
  const noContact = new Set<string>()
  for (const o of (optOuts.data ?? []) as { channel: string; conversation_id: string; contact_id: string | null; refusal: string | null }[]) {
    if (o.refusal !== 'hard' && (closedByTeam.has(`contact:${o.contact_id}`) || closedByTeam.has(`${o.channel}:${o.conversation_id}`))) continue
    noContact.add(`${o.channel}:${o.conversation_id}`)
    if (o.contact_id) noContact.add(`contact:${o.contact_id}`)
  }

  const waiting = new Map(chats.filter((c) => c.state !== 'answered' && !c.isComment).map((c) => [`${c.channel}:${c.id}`, c]))
  const people = new Map<string, PersonFacts>()
  for (const c of contactRows) {
    const key = `contact:${c.id}`
    const tags = (c.contact_tags ?? []).flatMap((t) => (t.tags ? [t.tags.name] : []))
    people.set(key, {
      key,
      name: formName.get(c.id) ?? c.name,
      phone: c.phone,
      interest: tags.filter((t) => !/^(ad lead|whatsapp message|instagram message|facebook lead form|facebook messenger)$/i.test(t)).slice(0, 2).join(', ') || c.ad_headline,
      source: c.source === 'whatsapp' && (c.ad_id || c.ad_headline) ? 'whatsapp_ad' : c.source === 'whatsapp_ctwa' ? 'whatsapp_ad' : c.source || 'unknown',
      createdAt: c.created_at,
      chats: [],
      messages: [],
      form: formOf.get(c.id) ?? null,
      qualified: answersOf.has(c.id),
      preferredTime: typeof answersOf.get(c.id)?.preferred_time === 'string' ? (answersOf.get(c.id)!.preferred_time as string) : null,
      settled: settled.has(c.id),
      optedOut: noContact.has(key),
      followUp: latestFollowUp(c),
    })
  }
  const addChat = (channel: 'whatsapp' | 'instagram' | 'messenger', id: string, alone: (() => PersonFacts) | null) => {
    const chat = `${channel}:${id}`
    const contactId = owner.get(chat)
    let person = contactId ? people.get(`contact:${contactId}`) : undefined
    if (!person && alone) people.set(chat, (person = alone()))
    if (!person) return
    if (noContact.has(chat)) person.optedOut = true
    const c = waiting.get(chat)
    person.chats.push({ channel, id, waitingSince: c?.at ?? null, href: channel === 'whatsapp' ? `/inbox?c=${id}` : `/${channel}?c=${id}` })
    person.messages.push(...(written.get(chat) ?? []))
  }
  const stranger = (key: string, name: string | null, source: string, r: FollowUpColumns & { created_at: string }) => (): PersonFacts => ({
    key, name, phone: null, interest: null, source, createdAt: r.created_at, chats: [], messages: [], form: null,
    qualified: false, preferredTime: null, settled: false, optedOut: false, followUp: followUp(r),
  })
  for (const c of (wa.data ?? []) as { id: string }[]) addChat('whatsapp', c.id, null)
  for (const c of (ig.data ?? []) as unknown as IgRow[]) {
    addChat('instagram', c.id, stranger(`instagram:${c.id}`, c.sender_username ? `@${c.sender_username}` : null, 'instagram', c))
  }
  for (const c of (ms.data ?? []) as unknown as MsRow[]) addChat('messenger', c.id, stranger(`messenger:${c.id}`, c.sender_name, 'facebook_messenger', c))

  const hour = localDay(now, safeTimezone((settings.data as { timezone?: string | null } | null)?.timezone)).hour
  const items: CallListItem[] = []
  for (const p of people.values()) {
    p.messages.sort((a, b) => b.at.localeCompare(a.at))
    const item = toCallListItem(p, now.getTime(), hour)
    if (item) items.push(item)
  }
  return sortCallList(items)
}
