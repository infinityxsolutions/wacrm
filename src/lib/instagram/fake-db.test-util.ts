import crypto from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'

export type Row = Record<string, unknown>

/** In-memory stand-in for the Supabase builder calls the Instagram code uses. */
export function fakeDb(seed: Record<string, Row[]> = {}, unique: Record<string, string[]> = {}, clock: () => Date = () => new Date()) {
  const tables: Record<string, Row[]> = structuredClone(seed)
  const rpcCalls: { fn: string; args: unknown }[] = []
  let n = 0
  const from = (table: string) => {
    tables[table] ??= []
    const preds: ((r: Row) => boolean)[] = []
    let op: 'select' | 'insert' | 'update' = 'select'
    let payload: Row = {}
    let limit = Infinity
    const run = () => {
      const rows = tables[table]!
      if (op === 'insert') {
        const keys = unique[table]
        if (keys && keys.every((k) => payload[k] != null) && rows.some((r) => keys.every((k) => r[k] === payload[k]))) {
          return { data: null, error: { code: '23505', message: 'duplicate key' } }
        }
        n++
        const row = { id: crypto.randomUUID(), created_at: clock().toISOString(), ...payload }
        rows.push(row)
        return { data: [row], error: null }
      }
      const hit = rows.filter((r) => preds.every((p) => p(r)))
      if (op === 'update') {
        hit.forEach((r) => Object.assign(r, payload))
        return { data: hit, error: null }
      }
      return { data: hit.slice(0, limit), error: null }
    }
    const b = {
      select: () => b,
      insert: (p: Row) => ((op = 'insert'), (payload = p), b),
      update: (p: Row) => ((op = 'update'), (payload = p), b),
      eq: (k: string, v: unknown) => (preds.push((r) => r[k] === v), b),
      gte: (k: string, v: string) => (preds.push((r) => String(r[k]) >= v), b),
      in: (k: string, vs: unknown[]) => (preds.push((r) => vs.includes(r[k])), b),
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
    return { data: null, error: null }
  }
  return { db: { from, rpc } as unknown as SupabaseClient, tables, rpcCalls }
}

export const UNIQUE = {
  instagram_event_log: ['event_key'],
  instagram_messages: ['ig_message_id'],
  instagram_leads: ['conversation_id'],
}
