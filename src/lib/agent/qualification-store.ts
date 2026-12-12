import type { SupabaseClient } from '@supabase/supabase-js'
import { scoreLead, type Answers, type QualField, type QualStatus } from './qualification'

export const QUAL_FIELD_COLUMNS = 'id, key, label, question, kind, choices, required, sort_order, active'

interface FieldRow {
  id: string
  key: string
  label: string
  question: string
  kind: 'text' | 'choice' | 'yesno'
  choices: string[] | null
  required: boolean
}

export const toQualField = (r: FieldRow): QualField => ({
  id: r.id,
  key: r.key,
  label: r.label,
  question: r.question,
  kind: r.kind,
  choices: r.choices ?? [],
  required: r.required,
})

/** The account's active qualification questions, in the owner's order. Server-side (service role). */
export async function loadQualificationFields(db: SupabaseClient, accountId: string): Promise<QualField[]> {
  const { data, error } = await db
    .from('qualification_fields')
    .select(QUAL_FIELD_COLUMNS)
    .eq('account_id', accountId)
    .eq('active', true)
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: true })
    .limit(30)
  if (error || !data) return []
  return (data as FieldRow[]).map(toQualField)
}

export interface LeadQualification {
  answers: Answers
  ready: boolean
  score: number
  status: QualStatus
}

export const EMPTY_QUALIFICATION: LeadQualification = { answers: {}, ready: false, score: 0, status: 'new' }

export async function loadLeadQualification(db: SupabaseClient, accountId: string, contactId: string): Promise<LeadQualification> {
  const { data } = await db
    .from('lead_qualification')
    .select('answers, ready_to_book, score, status')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
    .maybeSingle()
  const r = data as { answers: Record<string, string> | null; ready_to_book: boolean; score: number; status: QualStatus } | null
  if (!r) return EMPTY_QUALIFICATION
  return { answers: r.answers ?? {}, ready: r.ready_to_book, score: r.score, status: r.status }
}

/**
 * Save one answer and/or the ready flag, recomputing the score from what is
 * stored. The merge itself is atomic in SQL (save_lead_answer); the score is
 * computed here from the current state plus this change.
 */
export async function recordQualification(
  db: SupabaseClient,
  args: { accountId: string; contactId: string; fields: readonly QualField[]; key?: string; value?: string; ready?: boolean },
): Promise<{ ok: boolean; detail: string; result?: LeadQualification }> {
  try {
    const current = await loadLeadQualification(db, args.accountId, args.contactId)
    const answers: Record<string, string> = { ...current.answers }
    if (args.key && args.value) answers[args.key] = args.value
    const ready = args.ready ?? current.ready
    const { score, status } = scoreLead(args.fields, answers, ready)
    const { error } = await db.rpc('save_lead_answer', {
      p_account_id: args.accountId,
      p_contact_id: args.contactId,
      p_key: args.key ?? null,
      p_value: args.value ?? null,
      p_ready: args.ready ?? null,
      p_score: score,
      p_status: status,
    })
    if (error) throw error
    return { ok: true, detail: '', result: { answers, ready, score, status } }
  } catch (err) {
    console.error('[agent] saving qualification failed:', err instanceof Error ? err.message : err)
    return { ok: false, detail: 'could not save' }
  }
}
