// ============================================================
// Nurture decision engine - shared by WhatsApp and Instagram.
//
// This is the "sales machine" brain: given a lead/cold-lead's current state
// (stage, silence, engagement signal, how many nudges already sent), it
// decides whether to act now, and if so what kind of nudge to send. It does
// NOT send anything itself and does NOT touch the database - callers (one
// per channel, since WhatsApp and Instagram have different sending
// constraints) pass in state and get a decision back. Keeping this pure
// makes it trivial to test the actual judgment calls without any DB or API
// mocking.
//
// Design intent, per the business owner's brief:
//   - Two stages: `cold` (commented/DM'd/replied, no phone yet) and
//     `lead` (phone captured). Both get nurtured, lead more aggressively
//     since they're closer to a sale.
//   - The engine owns timing/cadence/content-type decisions. It is not a
//     fixed cron that fires every N hours; it scores each contact and only
//     acts when acting is likely to help, never past the cap, never inside
//     the cooldown, never after a stop/opt-out.
//   - Must never feel spammy: hard cap on total nudges, strictly increasing
//     gaps between them, immediate and permanent stop on any opt-out signal.
// ============================================================

export type NurtureStage = 'cold' | 'lead'
export type Channel = 'whatsapp' | 'instagram'

/** What kind of content to send for this nudge. The caller's AI reply
   *  generator (same goal/knowledge-base context as live replies) turns this
   *  into actual text; this engine only picks the *strategy*. */
export type NudgeKind =
  | 'soft_check_in'
| 'value_content'
| 'offer'
| 'final_call'

export interface NurtureState {
  stage: NurtureStage
  channel: Channel
  silenceMs: number
  nudgesSent: number
  sinceLastNudgeMs?: number
  engagedSinceLastNudge?: boolean
  optedOut?: boolean
  outsideServiceWindow?: boolean
  /** They politely said no: how long ago, and whether we have followed up since. */
  softRefusal?: { sinceMs: number; nudgedSince: boolean }
}

export interface NurtureDecision {
  act: boolean
  kind?: NudgeKind
  requiresTemplate?: boolean
  reason: string
}

export const MAX_NUDGES = 4

const FIRST_NUDGE_AFTER_MS = 24 * 60 * 60 * 1000

const FOLLOWUP_GAPS_MS = [3, 5, 7].map((d) => d * 24 * 60 * 60 * 1000)

/** How long to leave someone alone after a polite no. */
export const SOFT_REFUSAL_PAUSE_MS = 30 * 24 * 60 * 60 * 1000

const STAGE_SPEED = { lead: 1, cold: 1.6 } as const

const ENGAGEMENT_EXTENSION = 1.5

function gapForNudge(stage: NurtureStage, nudgeIndex: number, engaged: boolean): number {
  const base = nudgeIndex === 0 ? FIRST_NUDGE_AFTER_MS : FOLLOWUP_GAPS_MS[Math.min(nudgeIndex - 1, FOLLOWUP_GAPS_MS.length - 1)]
  const speed = STAGE_SPEED[stage]
  const extension = engaged ? ENGAGEMENT_EXTENSION : 1
  return base * speed * extension
}

function kindForNudge(stage: NurtureStage, nudgeIndex: number): NudgeKind {
  if (nudgeIndex === 0) return 'soft_check_in'
  if (nudgeIndex === MAX_NUDGES - 1) return 'final_call'
  if (stage === 'lead') return nudgeIndex === 1 ? 'value_content' : 'offer'
  return nudgeIndex === 1 ? 'value_content' : nudgeIndex === 2 ? 'value_content' : 'offer'
}

export function decideNurture(state: NurtureState): NurtureDecision {
  if (state.optedOut) return { act: false, reason: 'contact opted out - never nurture again' }

if (state.nudgesSent >= MAX_NUDGES) {
  return { act: false, reason: `hit the ${MAX_NUDGES}-nudge cap - stop for good rather than nag` }
}

// "No thanks" replaces the usual cadence: a long pause, one easy way back, then nothing.
if (state.softRefusal) {
  if (state.softRefusal.nudgedSince) return { act: false, reason: 'said no and was followed up once - leave them be' }
  if (state.softRefusal.sinceMs < SOFT_REFUSAL_PAUSE_MS) return { act: false, reason: 'said no recently - waiting about a month' }
  return {
    act: true,
    kind: 'final_call',
    requiresTemplate: state.channel === 'whatsapp' && !!state.outsideServiceWindow,
    reason: 'said no about a month ago - one last gentle follow-up',
  }
}

const requiredGap = gapForNudge(state.stage, state.nudgesSent, state.engagedSinceLastNudge ?? false)

if (state.nudgesSent === 0) {
  if (state.silenceMs < requiredGap) {
    return { act: false, reason: `only ${Math.round(state.silenceMs / 3_600_000)}h silent, waiting for ${Math.round(requiredGap / 3_600_000)}h` }
  }
} else {
  const sinceLast = state.sinceLastNudgeMs ?? 0
  if (sinceLast < requiredGap) {
    return { act: false, reason: `only ${Math.round(sinceLast / 3_600_000)}h since last nudge, waiting for ${Math.round(requiredGap / 3_600_000)}h` }
  }
}

const kind = kindForNudge(state.stage, state.nudgesSent)
  return {
    act: true,
    kind,
    requiresTemplate: state.channel === 'whatsapp' && !!state.outsideServiceWindow,
    reason: `${state.stage} contact, nudge #${state.nudgesSent + 1} of ${MAX_NUDGES} (${kind})`,
  }
}
