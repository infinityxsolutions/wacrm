// ============================================================
// Nurture scan job - the scheduled piece that turns engine.ts's decisions
// into actual sends. Runs periodically (cron) across both channels against
// the shared `nurture_contacts` table (071_nurture.sql).
//
// Deliberately thin: all judgment lives in decideNurture(); this module's
// only jobs are (1) pull candidates, (2) ask the engine, (3) generate the
// message via the business's own AI context (same goal/knowledge-base used
// for live replies, injected so this stays testable), (4) send through the
// channel's own API, (5) record what happened so the engine (and the funnel
// report) can see it next time.
//
// Channel sending and AI generation are injected rather than imported
// directly: WhatsApp needs an approved template outside its 24h service
// window and Instagram does not, and both already have their own
// send/generate plumbing (whatsapp/send-message.ts, instagram/processor.ts's
// AiDeps) that this job reuses rather than duplicating.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { decideNurture, MAX_NUDGES, type Channel, type NudgeKind, type NurtureStage } from './engine'

export interface NurtureCandidate {
  id: string
  accountId: string
  channel: Channel
  conversationId: string
  contactId: string | null
  stage: NurtureStage
  lastInboundAt: string
  lastNudgeAt: string | null
  nudgesSent: number
  engagedSinceLastNudge: boolean
  /** When they politely said no, if they did (121_lead_refusals.sql). */
  softRefusedAt: string | null
}

export interface NurtureScanDeps {
  db: SupabaseClient
  now?: () => Date
/** The owner's per-channel on/off switch (Settings → AI). Checked before
   *  anything else so a disabled channel costs nothing beyond the lookup
      *  itself — no AI call, no send attempt, no nudge-count burn. Optional
         *  only so existing tests that don't care about the toggle can omit it;
            *  the cron route always provides it. */
    isEnabled?: (c: NurtureCandidate) => Promise<boolean>
    /** Per-channel: is this conversation currently outside WhatsApp's 24h
       *  service window? Always false/ignored for Instagram. */
    outsideServiceWindow: (c: NurtureCandidate) => Promise<boolean>
  generateMessage: (c: NurtureCandidate, kind: NudgeKind, opts: { requiresTemplate: boolean }) => Promise<string | null>
  send: (c: NurtureCandidate, message: string, kind: NudgeKind, opts: { requiresTemplate: boolean }) => Promise<boolean>
}

export interface NurtureScanSummary {
  scanned: number
  sent: number
  skipped: number
  failed: number
}

/**
 * Everyone who may still get a follow-up, newest first. This used to be the 200 who wrote longest
 * ago: people waiting for their next follow-up filled those places, so newer leads never got one.
 */
const BATCH_SIZE = 1000

/** Meta takes nothing on Instagram later than this after the person last wrote, not even from an ad chat. */
const INSTAGRAM_LIMIT_MS = 7 * 24 * 60 * 60 * 1000

/** A message that was refused is not written again (an AI call each time) on every run, only once a day. */
const RETRY_FAILED_AFTER_MS = 24 * 60 * 60 * 1000
const failedAt = new Map<string, number>()

export async function scanNurtureCandidates(deps: NurtureScanDeps): Promise<NurtureScanSummary> {
  const now = deps.now ? deps.now() : new Date()
  const s: NurtureScanSummary = { scanned: 0, sent: 0, skipped: 0, failed: 0 }

const { data, error } = await deps.db
  .from('nurture_contacts')
  .select('id, account_id, channel, conversation_id, contact_id, stage, last_inbound_at, last_nudge_at, nudges_sent, engaged_since_last_nudge, refusal, refused_at')
  .eq('opted_out', false)
  .lt('nudges_sent', MAX_NUDGES)
  .order('last_inbound_at', { ascending: false })
  .limit(BATCH_SIZE)

if (error) {
  console.error('[nurture scan] could not load candidates:', error.message)
  return s
}

for (const row of (data ?? []) as Array<{
  id: string
  account_id: string
  channel: Channel
  conversation_id: string
  contact_id: string | null
  stage: NurtureStage
  last_inbound_at: string
  last_nudge_at: string | null
  nudges_sent: number
  engaged_since_last_nudge: boolean
  refusal: 'soft' | 'hard' | null
  refused_at: string | null
}>) {
  s.scanned++
  const c: NurtureCandidate = {
    id: row.id,
    accountId: row.account_id,
    channel: row.channel,
    conversationId: row.conversation_id,
    contactId: row.contact_id,
    stage: row.stage,
    lastInboundAt: row.last_inbound_at,
    lastNudgeAt: row.last_nudge_at,
    nudgesSent: row.nudges_sent,
    engagedSinceLastNudge: row.engaged_since_last_nudge,
    softRefusedAt: row.refusal === 'soft' ? row.refused_at : null,
  }

  const silenceMs = now.getTime() - new Date(c.lastInboundAt).getTime()
  const state = {
    stage: c.stage,
    channel: c.channel,
    silenceMs,
    nudgesSent: c.nudgesSent,
    sinceLastNudgeMs: c.lastNudgeAt ? now.getTime() - new Date(c.lastNudgeAt).getTime() : undefined,
    engagedSinceLastNudge: c.engagedSinceLastNudge,
    softRefusal: c.softRefusedAt
      ? {
          sinceMs: now.getTime() - new Date(c.softRefusedAt).getTime(),
          nudgedSince: !!c.lastNudgeAt && new Date(c.lastNudgeAt) > new Date(c.softRefusedAt),
        }
      : undefined,
  }

  try {
    // Whether it is time needs no look-up, so most people cost nothing here.
    const lastFailure = failedAt.get(c.id)
    if (
      !decideNurture(state).act ||
      (c.channel === 'instagram' && silenceMs > INSTAGRAM_LIMIT_MS) ||
      (lastFailure !== undefined && silenceMs > now.getTime() - lastFailure && now.getTime() - lastFailure < RETRY_FAILED_AFTER_MS)
    ) {
      s.skipped++
      continue
    }
if (deps.isEnabled && !(await deps.isEnabled(c))) {
          s.skipped++
                    continue
}
    
          const outsideWindow = c.channel === 'whatsapp' ? await deps.outsideServiceWindow(c) : false
    const decision = decideNurture({ ...state, outsideServiceWindow: outsideWindow })

  if (!decision.act || !decision.kind) {
    s.skipped++
    continue
  }

  const message = await deps.generateMessage(c, decision.kind, { requiresTemplate: !!decision.requiresTemplate })
    if (!message) {
      s.skipped++
      continue
    }

  const sent = await deps.send(c, message, decision.kind, { requiresTemplate: !!decision.requiresTemplate })
    if (!sent) {
      s.failed++
      failedAt.set(c.id, now.getTime())
      continue
    }

  await deps.db.from('nurture_sends').insert({
    account_id: c.accountId,
    nurture_contact_id: c.id,
    kind: decision.kind,
    message,
  })
    await deps.db
    .from('nurture_contacts')
    .update({
      last_nudge_at: now.toISOString(),
      nudges_sent: c.nudgesSent + 1,
      last_nudge_kind: decision.kind,
      engaged_since_last_nudge: false,
    })
    .eq('id', c.id)
    failedAt.delete(c.id)
    s.sent++
  } catch (err) {
    s.failed++
    console.error('[nurture scan] candidate failed:', c.id, err instanceof Error ? err.message : err)
  }
}

return s
}
