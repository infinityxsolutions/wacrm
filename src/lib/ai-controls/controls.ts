import type { SupabaseClient } from '@supabase/supabase-js'

export interface AiControls {
  paused: boolean
  pausedAt: string | null
  reason: string
}

export const REASON_MAX = 300

/** Postgres "undefined table" and PostgREST "table not in schema cache". */
const MISSING_TABLE_CODES = new Set(['42P01', 'PGRST205'])

/**
 * Is the AI paused for this account? Every autonomous send asks this first.
 *
 * A read error fails CLOSED (paused): when we cannot tell, the AI does not act. The one exception
 * is a table that does not exist yet, which is "not paused" so a deploy that lands before the
 * migration is applied does not silently switch every account's AI off.
 */
export async function isAiPaused(db: SupabaseClient, accountId: string): Promise<boolean> {
  const { data, error } = await db.from('ai_controls').select('paused').eq('account_id', accountId).maybeSingle()
  if (error) {
    if (MISSING_TABLE_CODES.has((error as { code?: string }).code ?? '')) return false
    console.error('[ai-controls] could not read the pause state; treating the AI as paused:', error.message)
    return true
  }
  return (data as { paused?: boolean } | null)?.paused === true
}

export async function loadAiControls(db: SupabaseClient, accountId: string): Promise<AiControls> {
  const { data } = await db.from('ai_controls').select('paused, paused_at, reason').eq('account_id', accountId).maybeSingle()
  const row = data as { paused?: boolean; paused_at?: string | null; reason?: string } | null
  return { paused: row?.paused === true, pausedAt: row?.paused_at ?? null, reason: row?.reason ?? '' }
}

export type PauseInput = { paused: boolean; reason: string }

export function parsePauseInput(input: unknown): PauseInput | null {
  if (!input || typeof input !== 'object') return null
  const o = input as Record<string, unknown>
  if (typeof o.paused !== 'boolean') return null
  const reason = typeof o.reason === 'string' ? o.reason.trim().slice(0, REASON_MAX) : ''
  return { paused: o.paused, reason: o.paused ? reason : '' }
}

/** Write the switch. Returns false when the write failed, so the caller can say so. */
export async function setAiPaused(
  db: SupabaseClient,
  a: { accountId: string; userId: string | null; input: PauseInput; now?: Date },
): Promise<boolean> {
  const now = (a.now ?? new Date()).toISOString()
  const { error } = await db.from('ai_controls').upsert(
    {
      account_id: a.accountId,
      paused: a.input.paused,
      paused_at: a.input.paused ? now : null,
      paused_by: a.input.paused ? a.userId : null,
      reason: a.input.reason,
    },
    { onConflict: 'account_id' },
  )
  if (error) {
    console.error('[ai-controls] could not save the pause state:', error.message)
    return false
  }
  await logAiActivity(db, {
    accountId: a.accountId,
    channel: 'system',
    kind: a.input.paused ? 'paused' : 'resumed',
    detail: a.input.paused ? (a.input.reason || 'Paused by an admin') : 'Resumed by an admin',
  })
  return true
}

export type ActivityChannel = 'whatsapp' | 'instagram' | 'call' | 'system' | 'facebook'
export type ActivityKind = 'reply' | 'handoff' | 'blocked' | 'paused' | 'resumed' | 'tag' | 'deal_move'

/** Best-effort: a logging failure must never stop or break a customer reply. */
export async function logAiActivity(
  db: SupabaseClient,
  e: { accountId: string; channel: ActivityChannel; kind: ActivityKind; detail?: string; contactId?: string | null },
): Promise<void> {
  try {
    const { error } = await db.from('ai_activity').insert({
      account_id: e.accountId,
      channel: e.channel,
      kind: e.kind,
      detail: (e.detail ?? '').slice(0, 300),
      contact_id: e.contactId ?? null,
    })
    if (error) console.error('[ai-controls] could not log the activity:', error.message)
  } catch (err) {
    console.error('[ai-controls] could not log the activity:', err instanceof Error ? err.message : err)
  }
}
