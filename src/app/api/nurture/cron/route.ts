import { isAiPaused } from '@/lib/ai-controls/controls'
import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { scanNurtureCandidates, type NurtureCandidate } from '@/lib/nurture/scan'
import { generateNudgeMessage } from '@/lib/nurture/generate'
import { whatsappTemplateForNudge } from '@/lib/nurture/whatsapp-templates'
import type { NudgeKind } from '@/lib/nurture/engine'
import { sendMessageToConversation } from '@/lib/whatsapp/send-message'
import { decrypt, encrypt } from '@/lib/whatsapp/encryption'
import { getAccessToken } from '@/lib/instagram/tokens'
import { createInstagram } from '@/lib/instagram'
import { REMINDER_TEMPLATE, reminderText, sendDueReminders } from '@/lib/appointments/reminders'
import { hasActiveBooking } from '@/lib/appointments/store'
import { NO_REPLY_FOLLOW_UP } from '@/lib/nurture/whatsapp-templates'
import { buildRunDeps } from '@/lib/callbacks/deps'
import { runDueCallbacks } from '@/lib/callbacks/queue'

export async function GET(request: Request) {
    const expected = process.env.NURTURE_CRON_SECRET
    if (!expected) return NextResponse.json({ error: 'cron not configured' }, { status: 503 })
    const supplied = request.headers.get('x-cron-secret') ?? ''
    const suppliedBuf = Buffer.from(supplied)
    const expectedBuf = Buffer.from(expected)
    if (suppliedBuf.length !== expectedBuf.length || !timingSafeEqual(suppliedBuf, expectedBuf)) {
          return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

  const db = supabaseAdmin()
    const instagramApi = createInstagram()

  const summary = await scanNurtureCandidates({
        db,
        isEnabled: async (c) => {
                if (await isAiPaused(db, c.accountId)) return false
                // Someone with a booking (or just served) is not chased to book.
                if (c.contactId && (await hasActiveBooking(db, c.accountId, c.contactId, new Date()))) return false
                if (c.channel === 'whatsapp') {
                          const { data } = await db.from('ai_configs').select('nurture_enabled').eq('account_id', c.accountId).maybeSingle()
                                    return (data as { nurture_enabled?: boolean } | null)?.nurture_enabled !== false
                }
                const { data } = await db.from('instagram_ai_settings').select('nurture_enabled').eq('account_id', c.accountId).maybeSingle()
                        return (data as { nurture_enabled?: boolean } | null)?.nurture_enabled !== false
        },
        outsideServiceWindow: async (c) => {
                if (c.channel !== 'whatsapp') return false
                const { data } = await db
                  .from('messages')
                  .select('created_at')
                  .eq('conversation_id', c.conversationId)
                  .eq('sender_type', 'customer')
                  .order('created_at', { ascending: false })
                  .limit(1)
                  .maybeSingle()
                const lastInbound = (data as { created_at?: string } | null)?.created_at
                if (!lastInbound) return true
                return Date.now() - new Date(lastInbound).getTime() > 24 * 60 * 60 * 1000
        },

        generateMessage: (c, kind) =>
                generateNudgeMessage(
                  {
                              db,
                              loadGoalAndGuardrails: async (accountId, channel) => {
                                            if (channel === 'whatsapp') {
                                                            const { data } = await db.from('ai_configs').select('system_prompt').eq('account_id', accountId).maybeSingle()
                                                            return { goal: '', guardrails: '', userPrompt: (data as { system_prompt?: string } | null)?.system_prompt ?? null }
                                            }
                                            const { data } = await db
                                              .from('instagram_ai_settings')
                                              .select('goal, guardrails')
                                              .eq('account_id', accountId)
                                              .maybeSingle()
                                            const row = data as { goal?: string; guardrails?: string } | null
                                            return { goal: row?.goal ?? '', guardrails: row?.guardrails ?? '', userPrompt: null }
                              },
                              loadRecentMessages: async (_accountId, conversationId, channel) => {
                                            if (channel === 'whatsapp') {
                                                            const { data } = await db
                                                              .from('messages')
                                                              .select('sender_type, content_text')
                                                              .eq('conversation_id', conversationId)
                                                              .order('created_at', { ascending: false })
                                                              .limit(12)
                                                            return ((data ?? []) as { sender_type: string; content_text: string | null }[])
                                                              .reverse()
                                                              .filter((m) => !!m.content_text)
                                                              .map((m) => ({ role: (m.sender_type === 'customer' ? 'user' : 'assistant') as 'user' | 'assistant', content: m.content_text as string }))
                                            }
                                            const { data } = await db
                                              .from('instagram_messages')
                                              .select('direction, content')
                                              .eq('conversation_id', conversationId)
                                              .order('created_at', { ascending: false })
                                              .limit(12)
                                            return ((data ?? []) as { direction: string; content: string }[])
                                              .reverse()
                                              .map((m) => ({ role: (m.direction === 'in' ? 'user' : 'assistant') as 'user' | 'assistant', content: m.content }))
                              },
                  },
                  { accountId: c.accountId, conversationId: c.conversationId, channel: c.channel, kind },
                        ),

        send: (c, message, kind, opts) => sendNudge({ db, instagramApi }, c, message, kind, opts),
  })

  // Appointment reminders ride on the same schedule, so there is nothing extra to set up.
  // A failure here must never cost the nurture run its result.
  const reminders = await sendDueReminders({
    db,
    send: async (m) => {
      if (m.withinWindow) {
        await sendMessageToConversation(db, m.accountId, { conversationId: m.conversationId, messageType: 'text', contentText: reminderText(m) })
      } else {
        await sendMessageToConversation(db, m.accountId, {
          conversationId: m.conversationId,
          messageType: 'template',
          templateName: REMINDER_TEMPLATE,
          templateLanguage: 'en',
          templateParams: [m.firstName, m.service, m.when],
        })
      }
      return true
    },
  }).catch((err) => {
    console.error('[appointments] reminder run failed:', err instanceof Error ? err.message : err)
    return null
  })

  // Due AI call-backs ride on the same schedule, so no second cron job is needed. A failure here
  // must never break the nurture run.
  const callbacks = await runDueCallbacks(buildRunDeps(db)).catch((err) => {
    console.error('[callbacks] run failed:', err instanceof Error ? err.message : err)
    return null
  })

  return NextResponse.json({ ...summary, reminders, callbacks })
}

async function sendNudge(
    ctx: { db: ReturnType<typeof supabaseAdmin>; instagramApi: ReturnType<typeof createInstagram> },
    c: NurtureCandidate,
    message: string,
    kind: NudgeKind,
    opts: { requiresTemplate: boolean },
  ): Promise<boolean> {
    const { db } = ctx

  if (c.channel === 'whatsapp') {
        try {
                const firstName = await loadFirstName(db, c.contactId)
                if (opts.requiresTemplate) {
                          // A lead who never replied has asked about nothing, so the usual
                          // "thanks for asking about X" template would be wrong for them.
                          const replied = await hasCustomerReplied(db, c.conversationId)
                          const tmpl = replied ? whatsappTemplateForNudge(kind) : { templateName: NO_REPLY_FOLLOW_UP, language: 'en' }
                          await sendMessageToConversation(db, c.accountId, {
                                      conversationId: c.conversationId,
                                      messageType: 'template',
                                      templateName: tmpl.templateName,
                                      templateLanguage: tmpl.language,
                                      templateParams: [firstName],
                          })
                } else {
                          await sendMessageToConversation(db, c.accountId, {
                                      conversationId: c.conversationId,
                                      messageType: 'text',
                                      contentText: message,
                          })
                }
                return true
        } catch (err) {
                console.error('[nurture send] whatsapp failed:', c.id, err instanceof Error ? err.message : err)
                return false
        }
  }

  try {
        const { data: convo } = await db
          .from('instagram_conversations')
          .select('ig_sender_id, connection_id')
          .eq('id', c.conversationId)
          .maybeSingle()
        const row = convo as { ig_sender_id?: string; connection_id?: string } | null
        if (!row?.ig_sender_id || !row.connection_id) return false

      const { data: conn } = await db
          .from('instagram_connections')
          .select('id, access_token_enc, token_expires_at')
          .eq('id', row.connection_id)
          .maybeSingle()
        if (!conn) return false

      const token = await getAccessToken(db, ctx.instagramApi, conn as { id: string; access_token_enc: string; token_expires_at: string | null }, {
              encrypt,
              decrypt,
      })
        const result = await ctx.instagramApi.sendDm(token, { id: row.ig_sender_id }, message)
        if (!result.ok && result.failure === 'window_closed') return false
        return result.ok
  } catch (err) {
        console.error('[nurture send] instagram failed:', c.id, err instanceof Error ? err.message : err)
        return false
  }
}

async function loadFirstName(db: ReturnType<typeof supabaseAdmin>, contactId: string | null): Promise<string> {
    if (!contactId) return 'there'
    const { data } = await db.from('contacts').select('name').eq('id', contactId).maybeSingle()
    const name = (data as { name?: string } | null)?.name
    return name?.trim().split(' ')[0] || 'there'
}

async function hasCustomerReplied(db: ReturnType<typeof supabaseAdmin>, conversationId: string): Promise<boolean> {
    const { data } = await db.from('messages').select('id').eq('conversation_id', conversationId).eq('sender_type', 'customer').limit(1)
    return ((data as unknown[] | null) ?? []).length > 0
}
