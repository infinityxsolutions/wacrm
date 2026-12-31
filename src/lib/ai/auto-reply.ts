import { isAiPaused, logAiActivity } from '@/lib/ai-controls/controls'
import { supabaseAdmin } from './admin-client'
import { loadAiConfig } from './config'
import { getEntitlements, remaining } from '@/lib/billing/entitlements'
import { buildConversationContext } from './context'
import { retrieveKnowledge } from './knowledge'
import { generateReply } from './generate'
import { buildSystemPrompt } from './defaults'
import { buildHandoffSummary } from './handoff'
import { notifyOwners } from '@/lib/owner-alerts/send'
import { logAiUsage } from './usage'
import { latestUserMessage } from './query'
import {
  engineSendText,
  loadAccountMetaCredentials,
} from '@/lib/flows/meta-send'
import { sendTypingIndicator } from '@/lib/whatsapp/meta-api'
import { checkRateLimit, RATE_LIMITS } from '@/lib/rate-limit'
import { EMPTY_QUALIFICATION, loadLeadQualification, loadQualificationFields } from '@/lib/agent/qualification-store'
import type { QualField } from '@/lib/agent/qualification'
import { loadBookingContext } from '@/lib/appointments/context'
import { findFloorBreach, formatRupees, renderPriceList } from '@/lib/pricing/negotiate'
import { loadPrices, type LoadedPrices } from '@/lib/pricing/store'
import { checkReplyPrices, describeUnlisted, extractAmounts } from '@/lib/instagram/price-guard'
import {
  handoffReason,
  retryNudge,
  loadAllowedStages,
  mergeRetry,
  readAgenticReply,
  runQualificationActions,
  withQualification,
} from './agentic-reply'
import { EMPTY_MENU } from '@/lib/agent/menu'
import { describeAdLead } from '@/lib/whatsapp/ad-referral'

interface DispatchArgs {
  /** Tenancy key — drives config, contact, and whatsapp_config lookups. */
  accountId: string
  conversationId: string
  contactId: string
  /** The account's WhatsApp config owner, used for the outbound send's
   *  audit columns (mirrors how the flow runner passes it through). */
  configOwnerUserId: string
  /** Meta's wamid of the customer message we're replying to. When set,
   *  a typing indicator (which also marks it read) is shown while the
   *  reply is generated. Optional so older callers keep working. */
  inboundMessageId?: string
}

/**
 * AI auto-reply for a freshly-arrived inbound message.
 *
 * Invoked from the WhatsApp webhook's `after()` block, only when no
 * deterministic flow consumed the message and no message-level automation
 * replied to it (both win over the LLM). Mirrors the flow
 * runner's contract: it owns its try/catch and NEVER throws — a failing
 * or slow LLM call must not affect the webhook's 200 to Meta.
 *
 * Eligibility gates (any → silent no-op):
 *   - AI off / auto-reply disabled for the account
 *   - a human agent is assigned (they own the thread)
 *   - auto-reply was disabled for this conversation (prior handoff)
 *   - the per-conversation reply cap is reached
 *   - there's nothing to reply to
 *
 * The 24h WhatsApp session window is inherently open here — we're
 * reacting to a customer message that just landed — so no separate
 * window check is needed.
 */
export async function dispatchInboundToAiReply(
  args: DispatchArgs,
): Promise<void> {
  const {
    accountId,
    conversationId,
    contactId,
    configOwnerUserId,
    inboundMessageId,
  } = args

  try {
    const db = supabaseAdmin()

    const config = await loadAiConfig(db, accountId)
    if (!config || !config.autoReplyEnabled) return
    // The account-wide pause switch beats every per-thread setting.
    if (await isAiPaused(db, accountId)) return

    const { data: conv, error: convErr } = await db
      .from('conversations')
      .select('assigned_agent_id, ai_autoreply_disabled, ai_reply_count')
      .eq('id', conversationId)
      .maybeSingle()
    if (convErr || !conv) return
    if (conv.assigned_agent_id) return // a human owns this thread
    if (conv.ai_autoreply_disabled) return // handed off / turned off here
    // Cheap early-out; the authoritative cap check is the atomic claim
    // below (this read can race a concurrent inbound).
    if (conv.ai_reply_count >= config.autoReplyMaxPerConversation) return

    let messages = await buildConversationContext(db, conversationId)
    if (messages.length === 0) return

    // Account-wide throttle on the shared BYO key. The per-conversation
    // cap bounds one thread; this bounds a burst across many threads (a
    // marketing blast landing 200 replies at once) so we never run the
    // owner's key past the provider's rate limit. Over the limit → skip
    // the auto-reply; the inbound still sits in the inbox for a human.
    const acctLimit = checkRateLimit(
      `ai-autoreply:${accountId}`,
      RATE_LIMITS.aiAutoReplyAccount,
    )
    if (!acctLimit.success) {
      console.warn(
        `[ai auto-reply] account ${accountId} hit the per-account rate limit — skipping this inbound.`,
      )
      return
    }

    // SaaS: a lapsed/suspended account gets no AI replies, and replies on
    // GrowthXAi's own key stop at the plan's monthly allowance. Either way
    // the inbound stays in the inbox for a human — nothing is lost.
    const ent = await getEntitlements(db, accountId)
    if (ent && !ent.writable) return
    if (
      config.keySource === 'platform' &&
      ent &&
      remaining(ent, 'ai_replies_monthly') < 1
    ) {
      console.warn(
        `[ai auto-reply] account ${accountId} used its plan's AI replies for this month — skipping.`,
      )
      return
    }

    // Every gate has passed — we're committed to attempting a reply, so
    // show the customer "typing…" (and mark their message read) while the
    // retrieval + LLM round trips run. Meta clears the indicator after
    // 25 s or when our reply lands, whichever is first, so there's
    // nothing to undo on the handoff / no-text path. Strictly
    // best-effort: a failed indicator must never cost us the reply.
    if (inboundMessageId) {
      await showTypingIndicator(db, accountId, inboundMessageId)
    }

    // Ground the reply in the account's knowledge base (best-effort).
    const knowledge = await retrieveKnowledge(
      db,
      accountId,
      config,
      latestUserMessage(messages),
    )

    // Lead qualification makes the reply "agentic": the model answers with a
    // JSON decision that code validates. With no questions set up, nothing
    // below differs from the plain-text path.
    const qualFields = await loadQualificationFields(db, accountId).catch(() => [] as QualField[])
    const booking = await loadBookingContext(db, accountId, contactId).catch(() => null)
    // A "cancel it" the team has since acted on is not a request any more.
    if (booking?.cancelled) {
      const cancelledAt = booking.cancelled.cancelledAt
      messages = await buildConversationContext(db, conversationId, undefined, cancelledAt).catch(() => messages)
    }
    // Stages the owner lets the AI move this lead's deal into (Settings → Deals).
    const menu = await loadAllowedStages(db, accountId).catch(() => EMPTY_MENU)
    const agentic = qualFields.length > 0 || booking !== null || menu.stages.length > 0

    // The owner's price list, read with the service-role client. Only the list prices reach
    // the model; the private minimums stay in code and are used to check the reply below.
    const prices = await loadPrices(db, accountId).catch(() => ({ bands: [], listing: [] }) as LoadedPrices)
    const priceList = renderPriceList(prices.listing)

    let systemPrompt = buildSystemPrompt({
      userPrompt: config.systemPrompt,
      mode: 'auto_reply',
      knowledge,
    })
    if (priceList) systemPrompt = `${systemPrompt}\n\n${priceList}`
    // Someone who came from an ad may be due the ad's own prices.
    const adLead = await loadAdLead(db, contactId)
    if (adLead) systemPrompt = `${systemPrompt}\n\n${adLead}`
    if (agentic) {
      const state = await loadLeadQualification(db, accountId, contactId).catch(() => EMPTY_QUALIFICATION)
      systemPrompt = withQualification(systemPrompt, qualFields, state, booking, menu)
    }

    const generated = await generateReply({
      config,
      systemPrompt,
      messages,
    })
    const { knowledgeGap, usage } = generated
    let text = generated.text
    let handoff = generated.handoff
    let reason = ''
    if (agentic) {
      let outcome = readAgenticReply(generated.text, generated.handoff, qualFields, booking, menu)
      const nudge = retryNudge(outcome)
      if (nudge) {
        // It noted the answer (say, a name) but wrote nothing back, or its
        // answer could not be read. Ask once
        // more rather than dropping the customer into the human queue. If the
        // retry fails, the hand-over below still applies.
        try {
          const retry = await generateReply({
            config,
            systemPrompt: `${systemPrompt}\n\n${nudge}`,
            messages,
          })
          void logAiUsage(db, {
            accountId,
            conversationId,
            mode: 'auto_reply',
            provider: config.provider,
            model: config.model,
            usage: retry.usage,
            keySource: config.keySource,
          })
          outcome = mergeRetry(outcome, readAgenticReply(retry.text, retry.handoff, qualFields, booking, menu))
        } catch (err) {
          console.warn('[ai auto-reply] retry after an empty or unreadable reply failed:', err)
        }
      }
      text = outcome.text
      handoff = outcome.handoff
      if (handoff || !text) reason = handoffReason(outcome)
      const ran = await runQualificationActions(db, {
        accountId,
        contactId,
        fields: qualFields,
        decision: outcome.decision,
        booking,
        channel: 'whatsapp',
        conversationId,
      })
      if (ran.replyOverride && !handoff) text = ran.replyOverride
    }

    // Price safety, only for accounts that keep a price list. A reply that names a priced item with
    // an amount below its private minimum, or states a price the owner never wrote down, is not sent:
    // the chat goes to a person instead. The customer's own numbers do not count as the owner's.
    if (!handoff && text && prices.bands.length > 0) {
      const floorBreach = findFloorBreach(text, prices.bands, extractAmounts(text).map((n) => n * 100))
      if (floorBreach) {
        handoff = true
        void logAiActivity(db, {
          accountId,
          channel: 'whatsapp',
          kind: 'blocked',
          detail: `Reply held back: it quoted ${formatRupees(floorBreach.amountMinor)} for ${floorBreach.item}, below your minimum`.slice(0, 280),
          contactId,
        })
      } else {
        const check = checkReplyPrices(text, [config.systemPrompt, ...knowledge, priceList])
        if (!check.ok) {
          handoff = true
          void logAiActivity(db, {
            accountId,
            channel: 'whatsapp',
            kind: 'blocked',
            detail: describeUnlisted(check.unlisted).slice(0, 280),
            contactId,
          })
        }
      }
    }

    // Record token spend on the account's BYO key. Fire-and-forget so it
    // never adds latency to the customer-facing send: `logAiUsage`
    // swallows its own errors, so the floating promise can't reject.
    // Logged regardless of handoff — the provider call happened either
    // way.
    void logAiUsage(db, {
      accountId,
      conversationId,
      mode: 'auto_reply',
      provider: config.provider,
      model: config.model,
      usage,
      keySource: config.keySource,
    })

    if (handoff || !text) {
      // The model can't (or shouldn't) answer — stop auto-replying on
      // this thread and hand it to a human. We (a) pause the bot here
      // (sticky until re-enabled), (b) route the conversation to the
      // configured handoff agent — null leaves it in the shared queue —
      // and (c) leave a short internal note so whoever picks it up has
      // context. Assigning fires the `on_conversation_assigned` trigger,
      // which notifies the agent.
      const summary = buildHandoffSummary({
        messages,
        replyCount: conv.ai_reply_count ?? 0,
      })
      await db
        .from('conversations')
        .update({ ai_autoreply_disabled: true, ai_handoff_summary: summary })
        .eq('id', conversationId)
      void logAiActivity(db, { accountId, channel: 'whatsapp', kind: 'handoff', detail: [reason && `Reason: ${reason}`, summary].filter(Boolean).join(' ').slice(0, 280), contactId })
      // WhatsApp alert to the business's owners that a person needs to reply. Never throws.
      if (contactId) {
        await notifyOwners(db, accountId, {
          event: 'needs_reply',
          contactId,
          conversationId,
          reason: 'handoff',
          lastMessage: [...messages].reverse().find((m) => m.role === 'user')?.content ?? null,
          occurrence: new Date().toISOString().slice(0, 10),
        })
      }
      // Only set the assignee when a target is configured AND the thread
      // isn't already owned — never stomp an existing human assignment.
      if (config.handoffAgentId) {
        await db
          .from('conversations')
          .update({ assigned_agent_id: config.handoffAgentId })
          .eq('id', conversationId)
          .is('assigned_agent_id', null)
      }

      if (knowledgeGap) {
        // Log the exact question the bot couldn't answer so the
        // business owner can teach it once, and the next customer who
        // asks the same thing gets an automatic answer.
        const lastUserMessage = [...messages].reverse().find((m) => m.role === 'user')
        const { data: account } = await db
        .from('accounts')
        .select('owner_user_id')
        .eq('id', accountId)
        .single()

        await db
        .from('ai_knowledge_questions')
        .insert({
          account_id: accountId,
          channel: 'whatsapp',
          conversation_id: conversationId,
          contact_id: contactId,
          question: lastUserMessage?.content ?? '(unable to recover the question text)',
        })
        .select('id')
        .single()

        if (account?.owner_user_id) {
          await db.from('notifications').insert({
            account_id: accountId,
            user_id: account.owner_user_id,
            type: 'ai_knowledge_gap',
            conversation_id: conversationId,
            contact_id: contactId,
            title: 'The AI assistant hit a knowledge gap',
            body: lastUserMessage?.content ?? 'A customer asked something the knowledge base does not cover yet.',
          })
        }
      }
        
        
      return
    }

    if (
      inboundMessageId &&
      (await hasNewerInbound(db, conversationId, inboundMessageId))
    ) {
      return
    }

    // Atomically claim a reply slot: the cap check + increment happen in
    // one UPDATE, so concurrent inbounds can never overshoot the cap. If
    // another inbound just took the last slot, `claimed` is false and we
    // skip the send. (We consume a slot slightly before the send lands —
    // fail-safe: under-reply rather than over-reply.)
    const { data: claimed, error: claimErr } = await db.rpc(
      'claim_ai_reply_slot',
      {
        conversation_id: conversationId,
        max_replies: config.autoReplyMaxPerConversation,
      },
    )
    if (claimErr) {
      // A real error here (vs. losing the cap race) is almost always a
      // deploy issue — e.g. `claim_ai_reply_slot` not EXECUTE-able by the
      // service role, or the migration not applied. Log it loudly: a
      // silent return makes "auto-reply never fires" undiagnosable.
      console.error('[ai auto-reply] claim_ai_reply_slot failed:', claimErr)
      return
    }
    if (claimed !== true) return

    await engineSendText({
      accountId,
      userId: configOwnerUserId,
      conversationId,
      contactId,
      text,
      aiGenerated: true,
    })
    void logAiActivity(db, { accountId, channel: 'whatsapp', kind: 'reply', detail: text.slice(0, 280), contactId })
  } catch (err) {
    console.error('[ai auto-reply] dispatch failed:', err)
  }
}

async function hasNewerInbound(
  db: ReturnType<typeof supabaseAdmin>,
  conversationId: string,
  inboundMessageId: string,
): Promise<boolean> {
  const { data, error } = await db
    .from('messages')
    .select('message_id')
    .eq('conversation_id', conversationId)
    .eq('sender_type', 'customer')
    .order('created_at', { ascending: false })
    .limit(1)
  if (error || !data || data.length === 0) return false
  return data[0].message_id !== inboundMessageId
}

/**
 * Best-effort "typing…" for the inbound we're about to answer. Swallows
 * every failure (no WhatsApp config, bad token, Meta 4xx) with a warning
 * — the indicator is cosmetic, the reply is not.
 */
async function showTypingIndicator(
  db: ReturnType<typeof supabaseAdmin>,
  accountId: string,
  inboundMessageId: string,
): Promise<void> {
  try {
    const { phoneNumberId, accessToken } = await loadAccountMetaCredentials(
      db,
      accountId,
    )
    await sendTypingIndicator({
      phoneNumberId,
      accessToken,
      messageId: inboundMessageId,
    })
  } catch (err) {
    console.warn('[ai auto-reply] typing indicator failed (continuing):', err)
  }
}

/** A line telling the model this contact came from an ad, or ''. Never throws. */
async function loadAdLead(db: ReturnType<typeof supabaseAdmin>, contactId: string): Promise<string> {
  try {
    const { data } = await db.from('contacts').select('source, ad_id, ad_headline').eq('id', contactId).maybeSingle()
    return describeAdLead(data as { source: string | null; ad_id: string | null; ad_headline: string | null } | null)
  } catch {
    return ''
  }
}
