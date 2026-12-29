import crypto from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'

export type Row = Record<string, unknown>

/** In-memory stand-in for the Supabase builder calls the Instagram code uses. */
export function fakeDb(seed: Record<string, Row[]> = {}, unique: Record<string, string[]> = {}, clock: () => Date = () => new Date()) {
  const tables: Record<string, Row[]> = structuredClone(seed)
  const rpcCalls: { fn: string; args: unknown }[] = []
  const from = (table: string) => {
    tables[table] ??= []
    const preds: ((r: Row) => boolean)[] = []
    let op: 'select' | 'insert' | 'update' | 'upsert' = 'select'
    let conflictKey = ''
    let payload: Row = {}
    let limit = Infinity
    let head = false
    let wantCount = false
    let orderBy: [string, boolean] | null = null
    const run = () => {
      const rows = tables[table]!
      if (op === 'upsert') {
        const existing = rows.find((r) => r[conflictKey] === payload[conflictKey])
        if (existing) Object.assign(existing, payload)
        else rows.push({ id: crypto.randomUUID(), created_at: clock().toISOString(), ...payload })
        return { data: null, error: null }
      }
      if (op === 'insert') {
        const keys = unique[table]
        if (keys && keys.every((k) => payload[k] != null) && rows.some((r) => keys.every((k) => r[k] === payload[k]))) {
          return { data: null, error: { code: '23505', message: 'duplicate key' } }
        }
        const row = { id: crypto.randomUUID(), created_at: clock().toISOString(), ...payload }
        rows.push(row)
        return { data: [row], error: null }
      }
      const hit = rows.filter((r) => preds.every((p) => p(r)))
      if (op === 'update') {
        hit.forEach((r) => Object.assign(r, payload))
        return { data: hit, error: null }
      }
      const sorted = orderBy ? [...hit].sort((a, b) => (Number(a[orderBy![0]]) - Number(b[orderBy![0]])) * (orderBy![1] ? 1 : -1)) : hit
      return { data: head ? null : sorted.slice(0, limit), error: null, count: wantCount ? hit.length : null }
    }
    const b = {
      select: (_c?: string, o?: { count?: string; head?: boolean }) => {
        head = o?.head === true
        wantCount = o?.count !== undefined
        return b
      },
      insert: (p: Row) => ((op = 'insert'), (payload = p), b),
      update: (p: Row) => ((op = 'update'), (payload = p), b),
      upsert: (p: Row, o?: { onConflict?: string }) => ((op = 'upsert'), (payload = p), (conflictKey = o?.onConflict ?? 'id'), b),
      eq: (k: string, v: unknown) => (preds.push((r) => r[k] === v), b),
      // As in SQL, a NULL is neither equal nor unequal.
      neq: (k: string, v: unknown) => (preds.push((r) => r[k] != null && r[k] !== v), b),
      /** Only `not(column, 'is', null)`. */
      not: (k: string, _op: 'is', v: null) => (preds.push((r) => (r[k] ?? null) !== v), b),
      /** Only the `col.is.null` and `col.lt.value` terms. */
      or: (expr: string) => {
        const terms = expr.split(',').map((t) => /^(\w+)\.(is|lt)\.(.*)$/.exec(t)!)
        preds.push((r) => terms.some(([, k, o, v]) => (o === 'is' ? r[k!] == null : r[k!] != null && String(r[k!]) < v!)))
        return b
      },
      gte: (k: string, v: string) => (preds.push((r) => String(r[k]) >= v), b),
      is: (k: string, v: unknown) => (preds.push((r) => (r[k] ?? null) === v), b),
      lte: (k: string, v: string) => (preds.push((r) => String(r[k]) <= v), b),
      lt: (k: string, v: string) => (preds.push((r) => String(r[k]) < v), b),
      gt: (k: string, v: string) => (preds.push((r) => String(r[k]) > v), b),
      in: (k: string, vs: unknown[]) => (preds.push((r) => vs.includes(r[k])), b),
      like: (k: string, v: string) => (preds.push((r) => String(r[k] ?? '').startsWith(v.replace(/%$/, ''))), b),
      order: (k: string, o?: { ascending?: boolean }) => ((orderBy = [k, o?.ascending !== false]), b),
      limit: (x: number) => ((limit = x), b),
      maybeSingle: async () => {
        const r = run()
        return { data: (r.data as Row[] | null)?.[0] ?? null, error: r.error }
      },
      single: async () => {
        const r = run()
        const row = (r.data as Row[] | null)?.[0]
        return row ? { data: row, error: null } : { data: null, error: r.error ?? { message: 'no rows' } }
      },
      then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
    }
    return b
  }
  const rpc = async (fn: string, args: unknown) => {
    rpcCalls.push({ fn, args })
    if (fn === 'bump_instagram_automation') {
      const rule = tables.instagram_automations?.find((r) => r.id === (args as { p_id: string }).p_id)
      if (rule) rule.hit_count = Number(rule.hit_count ?? 0) + 1
    }
    if (fn === 'claim_instagram_ai_reply') {
      const a = args as { p_conversation: string; p_max: number }
      const c = tables.instagram_conversations?.find((r) => r.id === a.p_conversation)
      if (c && c.ai_disabled !== true && Number(c.ai_reply_count ?? 0) < a.p_max) {
        c.ai_reply_count = Number(c.ai_reply_count ?? 0) + 1
        return { data: true, error: null }
      }
      return { data: false, error: null }
    }
    if (fn === 'save_lead_answer') {
      const a = args as { p_account_id: string; p_contact_id: string; p_key: string | null; p_value: string | null; p_ready: boolean | null; p_score: number; p_status: string }
      tables.lead_qualification ??= []
      let row = tables.lead_qualification.find((r) => r.contact_id === a.p_contact_id)
      if (!row) {
        row = { id: crypto.randomUUID(), account_id: a.p_account_id, contact_id: a.p_contact_id, answers: {}, ready_to_book: false }
        tables.lead_qualification.push(row)
      }
      if (a.p_key) (row.answers as Record<string, string>)[a.p_key] = a.p_value ?? ''
      if (a.p_ready !== null) row.ready_to_book = a.p_ready
      row.score = a.p_score
      row.status = a.p_status
      return { data: row, error: null }
    }
    if (fn === 'book_appointment') {
      const a = args as { p_account_id: string; p_contact_id: string; p_service: string; p_starts_at: string; p_ends_at: string; p_capacity: number; p_source: string; p_channel: string; p_notes: string }
      tables.appointments ??= []
      const live = tables.appointments.filter(
        (r) => r.account_id === a.p_account_id && ['booked', 'confirmed'].includes(String(r.status)) && String(r.starts_at) < a.p_ends_at && String(r.ends_at) > a.p_starts_at,
      )
      if (live.some((r) => r.contact_id === a.p_contact_id) || live.length >= a.p_capacity) return { data: null, error: null }
      const row = { id: crypto.randomUUID(), account_id: a.p_account_id, contact_id: a.p_contact_id, service: a.p_service, starts_at: a.p_starts_at, ends_at: a.p_ends_at, status: 'booked', source: a.p_source, channel: a.p_channel, notes: a.p_notes }
      tables.appointments.push(row)
      return { data: row.id, error: null }
    }
    return { data: null, error: null }
  }
  return { db: { from, rpc } as unknown as SupabaseClient, tables, rpcCalls }
}

export const UNIQUE = {
  instagram_event_log: ['event_key'],
  instagram_messages: ['ig_message_id'],
  instagram_leads: ['conversation_id'],
}
