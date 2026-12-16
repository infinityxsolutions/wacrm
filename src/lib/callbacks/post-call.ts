import type { SupabaseClient } from '@supabase/supabase-js'
import type { ChatMessage } from '@/lib/ai/types'
import { loadAgentMenu, matchByName } from '@/lib/agent/menu'
import { moveDeal, tagContact } from '@/lib/agent/crm-actions'
import { logAiActivity } from '@/lib/ai-controls/controls'
import { loadCallbackSettings } from './settings'
import { parseCallState, rupeesSpoken, type CallState } from './voice-agent'

// ============================================================
// After a call-back call ends. Everything here runs in code from the validated
// call state, never from free model text:
//   * no answer           -> retry later, or stop after the owner's maximum
//   * answered            -> save the notes and a plain summary on the contact,
//                            record the agreed quote, create a task when the AI
//                            handed over, and honour a "don't call me again"
//   * a quote was agreed  -> send it in writing on WhatsApp when the 24-hour
//                            window is open (otherwise it stays in the notes)
// Best-effort: nothing here may throw into the Plivo webhook.
// ============================================================

export interface PostCallDeps {
  db: SupabaseClient
  now?: () => Date
  /** Sends a plain WhatsApp text into the conversation. Returns false when it could not. */
  sendText?: (a: { accountId: string; conversationId: string; text: string }) => Promise<boolean>
}

interface CallRow {
  id: string
  account_id: string
  contact_id: string | null
  conversation_id: string | null
  callback_attempt_id: string | null
  ai_state: unknown
  ai_transcript: unknown
  duration_seconds: number | null
}

interface AttemptRow {
  id: string
  account_id: string
  contact_id: string
  attempt_no: number
  service: string
}

const DAY_MS = 24 * 60 * 60_000

const didUpdate = (rows: unknown) => Array.isArray(rows) && rows.length > 0

/** Whether the person actually spoke on the call (silence, voicemail and hang-ups do not count). */
export function wasAnswered(transcript: unknown, durationSeconds: number): boolean {
  if (durationSeconds <= 0 || !Array.isArray(transcript)) return false
  return (transcript as ChatMessage[]).some((t) => t && t.role === 'user' && typeof t.content === 'string' && t.content.trim() !== '')
}

/** One plain line for the contact's notes and the attempt log. */
export function summarise(state: CallState, durationSeconds: number, service: string): string {
  const parts = [`AI call-back, ${Math.max(1, Math.round(durationSeconds))}s${service ? ` about ${service}` : ''}.`]
  const quotes = Object.entries(state.quotes)
  if (quotes.length > 0) parts.push(`Agreed: ${quotes.map(([name, minor]) => `${name} at ${rupeesSpoken(minor)}`).join('; ')}.`)
  if (state.handedOver) parts.push(`Needs a person: ${state.handedOver}.`)
  if (state.optedOut) parts.push('Asked not to be called again.')
  if (state.notes.length > 0) parts.push(`Notes: ${state.notes.join('; ')}.`)
  return parts.join(' ').slice(0, 780)
}

export async function finalizeCallbackCall(deps: PostCallDeps, callId: string): Promise<string> {
  const { db } = deps
  const now = deps.now?.() ?? new Date()
  const { data: callData } = await db
    .from('calls')
    .select('id, account_id, contact_id, conversation_id, callback_attempt_id, ai_state, ai_transcript, duration_seconds')
    .eq('id', callId)
    .maybeSingle()
  const call = callData as CallRow | null
  if (!call || !call.callback_attempt_id) return 'not_a_callback'

  const { data: attemptData } = await db
    .from('callback_attempts')
    .select('id, account_id, contact_id, attempt_no, service')
    .eq('id', call.callback_attempt_id)
    .maybeSingle()
  const attempt = attemptData as AttemptRow | null
  if (!attempt) return 'no_attempt'

  const state = parseCallState(call.ai_state)
  const duration = Number(call.duration_seconds ?? 0)

  if (!wasAnswered(call.ai_transcript, duration)) {
    const settings = await loadCallbackSettings(db, attempt.account_id)
    if (attempt.attempt_no < settings.maxAttempts) {
      const moved = await db
        .from('callback_attempts')
        .update({
          status: 'notice_sent',
          attempt_no: attempt.attempt_no + 1,
          run_at: new Date(now.getTime() + settings.retryAfterMinutes * 60_000).toISOString(),
          detail: 'No answer, will try again',
        })
        .eq('id', attempt.id)
        .eq('status', 'calling')
        .select('id')
      return didUpdate(moved.data) ? 'retry' : 'already_done'
    }
    const ended = await db
      .from('callback_attempts')
      .update({ status: 'no_answer', detail: 'No answer after the maximum attempts' })
      .eq('id', attempt.id)
      .eq('status', 'calling')
      .select('id')
    return didUpdate(ended.data) ? 'no_answer' : 'already_done'
  }

  const summary = summarise(state, duration, attempt.service)
  const quote = Object.entries(state.quotes)[0]
  // Only the first wrap-up for a call counts. Plivo can deliver a hangup more than once, and a second
  // pass must not add another note, task or retry.
  const finished = await db
    .from('callback_attempts')
    .update({
      status: 'completed',
      summary,
      detail: '',
      handed_over: state.handedOver !== null,
      quote_service: quote ? quote[0].slice(0, 80) : '',
      quote_minor: quote ? Math.round(quote[1]) : null,
    })
    .eq('id', attempt.id)
    .eq('status', 'calling')
    .select('id')
  if (!didUpdate(finished.data)) return 'already_done'

  const { data: account } = await db.from('accounts').select('owner_user_id').eq('id', attempt.account_id).maybeSingle()
  const ownerId = (account as { owner_user_id?: string } | null)?.owner_user_id ?? null

  if (state.optedOut) {
    await db.from('contacts').update({ call_opt_out: true, call_opt_out_at: now.toISOString() }).eq('id', attempt.contact_id)
  }

  if (ownerId) {
    await db.from('contact_notes').insert({ account_id: attempt.account_id, contact_id: attempt.contact_id, user_id: ownerId, note_text: summary })
  }

  // Tags and the deal stage the AI chose during the call. Both were validated against the owner's
  // menu while the call ran and are checked against it again here, so a stale or foreign name does nothing.
  const crmNotes = await applyCrmChoices(deps, { accountId: attempt.account_id, contactId: attempt.contact_id, state })
  if (crmNotes.length > 0 && ownerId) {
    await db.from('contact_notes').insert({ account_id: attempt.account_id, contact_id: attempt.contact_id, user_id: ownerId, note_text: `AI call-back CRM changes: ${crmNotes.join('; ')}`.slice(0, 780) })
  }

  if (state.handedOver) {
    const { data: contact } = await db.from('contacts').select('name').eq('id', attempt.contact_id).maybeSingle()
    const name = (contact as { name?: string | null } | null)?.name ?? 'the lead'
    await db.from('tasks').insert({
      account_id: attempt.account_id,
      contact_id: attempt.contact_id,
      conversation_id: call.conversation_id,
      title: `Call ${name} back: ${state.handedOver}`.slice(0, 200),
      description: `The AI call-back handed this over. ${summary}`.slice(0, 1000),
      due_at: new Date(now.getTime() + 60 * 60_000).toISOString(),
      source: 'manual',
    })
  }

  if (quote && !state.optedOut && call.conversation_id && deps.sendText) {
    const { data: inbound } = await db
      .from('messages')
      .select('created_at')
      .eq('conversation_id', call.conversation_id)
      .eq('sender_type', 'customer')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    const last = (inbound as { created_at?: string } | null)?.created_at
    if (last && now.getTime() - new Date(last).getTime() < DAY_MS) {
      const text = `Thank you for speaking with us. As agreed on the call: ${quote[0]} at ${rupeesSpoken(quote[1]).replace(' rupees', ' rupees')}. Reply here to confirm your booking.`
      try {
        await deps.sendText({ accountId: attempt.account_id, conversationId: call.conversation_id, text })
      } catch (err) {
        console.error('[callbacks] follow-up message failed:', err instanceof Error ? err.message : err)
      }
    }
  }
  return 'completed'
}

/**
 * Applies the tags and deal stage the AI picked on the call. Returns one line per change for the
 * contact's notes. Each change is also written to the AI activity feed. Nothing here throws.
 */
async function applyCrmChoices(
  deps: PostCallDeps,
  a: { accountId: string; contactId: string; state: CallState },
): Promise<string[]> {
  const { db } = deps
  const lines: string[] = []
  if (a.state.tags.length === 0 && !a.state.stage) return lines
  try {
    const settings = await loadCallbackSettings(db, a.accountId)
    const menu = await loadAgentMenu(db, a.accountId, settings.allowTagIds, settings.allowStageIds)

    for (const name of a.state.tags) {
      const tag = matchByName(menu.tags, name)
      if (!tag) continue
      const r = await tagContact(db, { accountId: a.accountId, contactId: a.contactId, tag })
      lines.push(`tag ${r.detail}`)
      await logAiActivity(db, { accountId: a.accountId, channel: 'call', kind: 'tag', detail: r.detail, contactId: a.contactId })
    }

    const stage = a.state.stage ? matchByName(menu.stages, a.state.stage) : null
    if (stage) {
      const { data: deal } = await db
        .from('deals')
        .select('id')
        .eq('account_id', a.accountId)
        .eq('contact_id', a.contactId)
        .eq('status', 'open')
        .eq('pipeline_id', stage.pipelineId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      const dealId = (deal as { id?: string } | null)?.id ?? null
      const r = await moveDeal(db, { accountId: a.accountId, dealId, stage })
      lines.push(`deal stage ${r.detail}`)
      await logAiActivity(db, { accountId: a.accountId, channel: 'call', kind: 'deal_move', detail: r.detail, contactId: a.contactId })
    }
  } catch (err) {
    console.error('[callbacks] applying CRM choices failed:', err instanceof Error ? err.message : err)
  }
  return lines
}
