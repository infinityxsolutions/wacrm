import { isAiPaused } from '@/lib/ai-controls/controls'
import { timingSafeEqual } from 'node:crypto'
import { after, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { scanNurtureCandidates, type NurtureCandidate } from '@/lib/nurture/scan'
import { generateNudgeMessage } from '@/lib/nurture/generate'
import { loadFollowUpTemplate } from '@/lib/nurture/lead-details'
import type { FollowUpTemplate } from '@/lib/nurture/whatsapp-templates'
import { sendMessageToConversation } from '@/lib/whatsapp/send-message'
import { decrypt, encrypt } from '@/lib/whatsapp/encryption'
import { getAccessToken } from '@/lib/instagram/tokens'
import { createInstagram } from '@/lib/instagram'
import { REMINDER_TEMPLATE, reminderText, sendDueReminders } from '@/lib/appointments/reminders'
import { hasActiveBooking } from '@/lib/appointments/store'
import { runAftercare } from '@/lib/appointments/aftercare'
import { createPublishDeps } from '@/lib/social/publish-post'
import { runDueSocialPosts } from '@/lib/social/schedule'
import { buildRunDeps } from '@/lib/callbacks/deps'
import { runDueCallbacks } from '@/lib/callbacks/queue'
import { resolveMissingCampaigns } from '@/lib/leads/campaigns'
import { runOwnerDailySummaries } from '@/lib/owner-alerts/summary'
import { syncDuePages } from '@/lib/facebook-leads/sync'

// One run at a time. A run that somehow hangs stops blocking after this long.
const MAX_RUN_MS = 15 * 60 * 1000
let runningSince: number | null = null

/**
 * Answers at once and works in the background. A run can take longer than the 30 seconds
 * cron-job.org waits, and it switches a job off after repeated timeouts: that is how all
 * follow-ups, reminders and summaries stopped on 26 December 2026.
 */
export async function GET(request: Request) {
    const expected = process.env.NURTURE_CRON_SECRET
    if (!expected) return NextResponse.json({ error: 'cron not configured' }, { status: 503 })
    const supplied = request.headers.get('x-cron-secret') ?? ''
    const suppliedBuf = Buffer.from(supplied)
    const expectedBuf = Buffer.from(expected)
    if (suppliedBuf.length !== expectedBuf.length || !timingSafeEqual(suppliedBuf, expectedBuf)) {
          return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    if (runningSince !== null && Date.now() - runningSince < MAX_RUN_MS) {
          return NextResponse.json({ started: false, reason: 'already running' })
    }
    const startedAt = Date.now()
    runningSince = startedAt
    after(async () => {
          try {
                  const result = await run()
                  console.log(`[nurture cron] done in ${Math.round((Date.now() - startedAt) / 1000)}s`, JSON.stringify(result))
          } catch (err) {
                  console.error('[nurture cron] run failed:', err instanceof Error ? err.message : err)
          } finally {
                  if (runningSince === startedAt) runningSince = null
          }
    })
    return NextResponse.json({ started: true }, { status: 202 })
}

async function run() {
  const db = supabaseAdmin()
    const instagramApi = createInstagram()

  // Chosen while writing a follow-up, used when sending it.
  const templates = new Map<string, FollowUpTemplate>()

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

        generateMessage: async (c, kind, opts) => {
                // Past 24h WhatsApp takes only an approved template, so there is nothing
                // for the AI to write. No fitting template means no follow-up.
                if (c.channel === 'whatsapp' && opts.requiresTemplate) {
                  const picked = await loadFollowUpTemplate(db, {
                    accountId: c.accountId,
                    conversationId: c.conversationId,
                    contactId: c.contactId,
                    kind,
                  })
                  if (picked) templates.set(c.id, picked)
                  return picked?.text ?? null
                }
                return generateNudgeMessage(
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
                )
        },

        send: (c, message) => sendNudge({ db, instagramApi }, c, message, templates.get(c.id) ?? null),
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

  // After-visit check-ins, review requests and recalls (approved templates, off until switched on per business).
  // A failure here must never cost the nurture run its result.
  const aftercare = await runAftercare({
    db,
    send: async (m) => {
      await sendMessageToConversation(db, m.accountId, {
        conversationId: m.conversationId,
        messageType: 'template',
        templateName: m.template,
        templateLanguage: 'en',
        templateParams: m.params,
      })
      return true
    },
  }).catch((err) => {
    console.error('[aftercare] run failed:', err instanceof Error ? err.message : err)
    return null
  })

  // Scheduled Instagram and Facebook posts that are due. Owner-approved, held while the AI is paused, and never throws.
  const socialPosts = await runDueSocialPosts({ db, deps: createPublishDeps(db) }).catch((err) => {
    console.error('[social] scheduled posts failed:', err instanceof Error ? err.message : err)
    return null
  })

  // Due AI call-backs ride on the same schedule, so no second cron job is needed. A failure here
  // must never break the nurture run.
  const callbacks = await runDueCallbacks(buildRunDeps(db)).catch((err) => {
    console.error('[callbacks] run failed:', err instanceof Error ? err.message : err)
    return null
  })

  // The 9 PM WhatsApp summary to each business's owners (once a day, never throws).
  const ownerSummaries = await runOwnerDailySummaries({ db })
  // Lead form leads the webhook missed, pulled from each Page's forms (each Page every 30 min, never throws).
  const leadAdsSync = await syncDuePages(db)

  // Campaign names for ad leads, looked up last so a slow Meta never delays a message.
  const campaigns = await resolveMissingCampaigns(db).catch((err) => {
    console.error('[leads] campaign look-up failed:', err instanceof Error ? err.message : err)
    return null
  })
  return { ...summary, reminders, aftercare, socialPosts, callbacks, ownerSummaries, leadAdsSync, campaigns }
}

async function sendNudge(
    ctx: { db: ReturnType<typeof supabaseAdmin>; instagramApi: ReturnType<typeof createInstagram> },
    c: NurtureCandidate,
    message: string,
    template: FollowUpTemplate | null,
  ): Promise<boolean> {
    const { db } = ctx

  if (c.channel === 'whatsapp') {
        try {
                if (template) {
                          await sendMessageToConversation(db, c.accountId, {
                                      conversationId: c.conversationId,
                                      messageType: 'template',
                                      templateName: template.templateName,
                                      templateLanguage: template.language,
                                      templateParams: template.params,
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
