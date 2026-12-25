// ============================================================
// Owner replies on an alert.
//
// An owner who gets a lead alert can answer it on WhatsApp:
//   * tap Booked / Call back / Not interested → the lead's owner_outcome is
//     set, a note is saved, and:
//       booked, not_interested → follow-ups and queued AI call-backs stop;
//       call_back              → an open task "Call back <name>" is added;
//   * type a reply → saved as a note on the lead;
//   * send a voice note → transcribed (when TRANSCRIPTION_API_KEY is set)
//     and saved as a note.
// The reply reaches the business's own number, so the webhook calls
// `handleOwnerReply` before normal inbound handling. It only claims a
// message that comes from one of this business's listed alert numbers AND
// either quotes an alert (WhatsApp's reply context) or follows an alert to
// that number within UNQUOTED_REPLY_MINUTES. Anything else returns false and
// is handled as a normal chat. A short confirmation goes back to the owner.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

import { phonesMatch } from '@/lib/whatsapp/phone-utils'
import { sendTextMessage } from '@/lib/whatsapp/meta-api'
import {
  UNQUOTED_REPLY_MINUTES,
  ownerNoteText,
  parseOwnerOutcome,
  type OwnerOutcome,
} from './alerts'
import { transcribeWhatsAppAudio } from './transcribe'

export interface OwnerReplyMessage {
  id: string
  from?: string
  type: string
  timestamp?: string
  text?: { body: string }
  button?: { text?: string; payload?: string }
  audio?: { id: string; mime_type?: string }
  context?: { id: string }
}

export interface OwnerReplyDeps {
  db: SupabaseClient
  sendText?: typeof sendTextMessage
  transcribe?: typeof transcribeWhatsAppAudio
  now?: () => Date
}

interface RecipientRow {
  id: string
  name: string | null
  phone: string
}
interface AlertRow {
  id: string
  recipient_id: string
  contact_id: string | null
  event?: string | null
}

/** Returns true when the message was an owner's reply on an alert and has been handled. */
export async function handleOwnerReply(
  deps: OwnerReplyDeps,
  args: { accountId: string; phoneNumberId: string; accessToken: string; message: OwnerReplyMessage },
): Promise<boolean> {
  const { db } = deps
  const { accountId, message } = args
  const from = (message.from ?? '').replace(/\D/g, '')
  if (!from) return false

  try {
    // 1. Only this business's own alert numbers.
    const { data: rows } = await db
      .from('owner_alert_recipients')
      .select('id, name, phone')
      .eq('account_id', accountId)
      .eq('enabled', true)
    const owners = ((rows ?? []) as RecipientRow[]).filter((r) => phonesMatch(r.phone, from))
    if (owners.length === 0) return false
    const ownerIds = owners.map((o) => o.id)

    // 2. Which alert it answers: the quoted one, else a recent one.
    const alert = await findAlert(deps, accountId, ownerIds, message)
    if (!alert) return false
    const owner = owners.find((o) => o.id === alert.recipient_id) ?? owners[0]

    // 3. What the owner sent.
    let kind: 'button' | 'text' | 'voice' | 'other'
    let outcome: OwnerOutcome | null = null
    let body = ''
    if (message.type === 'button') {
      outcome = parseOwnerOutcome(message.button?.payload) ?? parseOwnerOutcome(message.button?.text)
      kind = 'button'
      body = message.button?.text ?? ''
    } else if (message.type === 'text') {
      kind = 'text'
      body = message.text?.body ?? ''
      // A typed "booked" counts the same as the button.
      outcome = parseOwnerOutcome(body)
    } else if (message.type === 'audio' && message.audio?.id) {
      kind = 'voice'
    } else {
      kind = 'other'
      body = message.type
    }

    // 4. Claim the message once (a retried webhook stops here).
    const { data: claimed, error: claimError } = await db
      .from('owner_alert_replies')
      .insert({
        account_id: accountId,
        recipient_id: owner.id,
        alert_log_id: alert.id,
        contact_id: alert.contact_id,
        kind,
        outcome,
        body: body.slice(0, 4000),
        wa_message_id: message.id,
      })
      .select('id')
      .single()
    if (claimError || !claimed) {
      if ((claimError as { code?: string } | null)?.code !== '23505') {
        console.error('[owner-alerts] could not save the owner reply:', claimError?.message ?? 'no row')
      }
      return true
    }
    const replyId = (claimed as { id: string }).id

    const reply = async (text: string) => {
      try {
        await (deps.sendText ?? sendTextMessage)({
          phoneNumberId: args.phoneNumberId,
          accessToken: args.accessToken,
          to: from,
          text,
          contextMessageId: message.id,
        })
      } catch (err) {
        console.error('[owner-alerts] could not confirm to the owner:', err instanceof Error ? err.message : err)
      }
    }

    // A reply on the evening summary is about no single lead.
    if (!alert.contact_id) {
      await reply(
        alert.event === 'daily_summary'
          ? "Thanks. To save a note on a lead, reply to that lead's alert."
          : "This lead hasn't shared a phone number yet, so there's no lead record to save this on. Open the chat in GrowthXAi to follow up.",
      )
      return true
    }
    const contactId = alert.contact_id
    const contact = await loadContactName(db, contactId)
    const leadName = contact || 'this lead'

    if (kind === 'voice') {
      body = (await (deps.transcribe ?? transcribeWhatsAppAudio)({ mediaId: message.audio!.id, accessToken: args.accessToken })) ?? ''
      outcome = body ? parseOwnerOutcome(body) : null
      await db.from('owner_alert_replies').update({ body: body.slice(0, 4000), outcome }).eq('id', replyId)
    }

    // 5. Save it on the lead.
    await saveNote(db, accountId, contactId, ownerNoteText({ ownerName: owner.name, kind, outcome, body }))
    if (outcome) await applyOutcome(deps, accountId, contactId, outcome, leadName, alert)

    // 6. Tell the owner it was saved.
    await reply(confirmation(kind, outcome, leadName, !!body))
    return true
  } catch (err) {
    console.error('[owner-alerts] owner reply failed:', err instanceof Error ? err.message : err)
    return false
  }
}

async function findAlert(
  deps: OwnerReplyDeps,
  accountId: string,
  ownerIds: string[],
  message: OwnerReplyMessage,
): Promise<AlertRow | null> {
  const { db } = deps
  if (message.context?.id) {
    const { data } = await db
      .from('owner_alert_log')
      .select('id, recipient_id, contact_id, event')
      .eq('account_id', accountId)
      .eq('wa_message_id', message.context.id)
      .in('recipient_id', ownerIds)
      .limit(1)
    const row = ((data ?? []) as AlertRow[])[0]
    if (row) return row
    // Quoting something that isn't an alert: a normal chat.
    return null
  }
  // Buttons always carry a quote; only typed or spoken replies fall back.
  if (message.type !== 'text' && message.type !== 'audio') return null
  const now = deps.now?.() ?? new Date()
  const since = new Date(now.getTime() - UNQUOTED_REPLY_MINUTES * 60_000).toISOString()
  const { data } = await db
    .from('owner_alert_log')
    .select('id, recipient_id, contact_id, event')
    .eq('account_id', accountId)
    .in('recipient_id', ownerIds)
    .eq('status', 'sent')
    .neq('event', 'daily_summary')
    .gte('created_at', since)
    .order('created_at', { ascending: false })
    .limit(1)
  const row = ((data ?? []) as AlertRow[])[0]
  return row && row.contact_id ? row : null
}

async function loadContactName(db: SupabaseClient, contactId: string): Promise<string | null> {
  const { data } = await db.from('contacts').select('name').eq('id', contactId).maybeSingle()
  return ((data as { name?: string | null } | null)?.name ?? '').trim() || null
}

/** Notes need a user as author; the business owner's login is used for owner feedback. */
async function saveNote(db: SupabaseClient, accountId: string, contactId: string, text: string): Promise<void> {
  const { data: account } = await db.from('accounts').select('owner_user_id').eq('id', accountId).maybeSingle()
  const userId = (account as { owner_user_id?: string } | null)?.owner_user_id
  if (!userId) return
  const { error } = await db.from('contact_notes').insert({ account_id: accountId, contact_id: contactId, user_id: userId, note_text: text })
  if (error) console.error('[owner-alerts] could not save the note:', error.message)
}

async function applyOutcome(
  deps: OwnerReplyDeps,
  accountId: string,
  contactId: string,
  outcome: OwnerOutcome,
  leadName: string,
  alert: AlertRow,
): Promise<void> {
  const { db } = deps
  const now = (deps.now?.() ?? new Date()).toISOString()
  await db.from('contacts').update({ owner_outcome: outcome, owner_outcome_at: now }).eq('id', contactId).eq('account_id', accountId)

  if (outcome === 'booked' || outcome === 'not_interested') {
    // Stop chasing them: no more follow-up nudges, no queued AI call-back.
    await db
      .from('nurture_contacts')
      .update({ opted_out: true, opted_out_at: now })
      .eq('account_id', accountId)
      .eq('contact_id', contactId)
    await db
      .from('callback_attempts')
      .update({ status: 'skipped', detail: `Owner marked the lead as ${outcome === 'booked' ? 'booked' : 'not interested'}` })
      .eq('account_id', accountId)
      .eq('contact_id', contactId)
      .in('status', ['queued', 'notice_sent'])
    return
  }

  // call_back: one open task for the team, not one per tap.
  const { data: open } = await db
    .from('tasks')
    .select('id')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
    .eq('status', 'open')
    .like('title', 'Call back %')
    .limit(1)
  if (Array.isArray(open) && open.length > 0) return
  const conversationId = await latestConversationId(db, accountId, contactId)
  const { error } = await db.from('tasks').insert({
    account_id: accountId,
    contact_id: contactId,
    conversation_id: conversationId,
    title: `Call back ${leadName}`.slice(0, 200),
    description: `The owner asked for a call back from a WhatsApp alert (alert ${alert.id}).`,
    due_at: now,
    status: 'open',
    source: 'manual',
  })
  if (error) console.error('[owner-alerts] could not add the call-back task:', error.message)
}

async function latestConversationId(db: SupabaseClient, accountId: string, contactId: string): Promise<string | null> {
  const { data } = await db
    .from('conversations')
    .select('id')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
    .order('last_message_at', { ascending: false, nullsFirst: false })
    .limit(1)
    .maybeSingle()
  return (data as { id?: string } | null)?.id ?? null
}

export function confirmation(kind: 'button' | 'text' | 'voice' | 'other', outcome: OwnerOutcome | null, leadName: string, hasText: boolean): string {
  if (outcome === 'booked') return `Saved: ${leadName} is marked as booked, and follow-up messages to them have stopped.`
  if (outcome === 'not_interested') return `Saved: ${leadName} is marked as not interested, and follow-up messages to them have stopped.`
  if (outcome === 'call_back') return `Saved: a task to call ${leadName} back is now in GrowthXAi.`
  if (kind === 'voice') {
    return hasText
      ? `Saved your voice note on ${leadName}'s lead as text.`
      : `Saved that you sent a voice note about ${leadName}. It couldn't be turned into text, so it stays on WhatsApp.`
  }
  if (kind === 'other') return `Saved a note that you sent this about ${leadName}. Text and voice notes are saved in full.`
  return `Saved your note on ${leadName}'s lead.`
}
