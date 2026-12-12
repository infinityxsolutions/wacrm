import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { markReadyToBook, saveAnswer } from './crm-actions'
import { loadLeadQualification, loadQualificationFields, recordQualification } from './qualification-store'
import type { QualField } from './qualification'

const field = (key: string, over: Partial<QualField> = {}): QualField => ({ id: key, key, label: key, question: '', kind: 'text', choices: [], required: true, ...over })
const fields = [field('treatment'), field('location')]

function fakeDb(row: unknown, rpcError: unknown = null) {
  const rpc = vi.fn(async () => ({ error: rpcError }))
  const chain: Record<string, unknown> = {}
  const result = { data: row, error: null }
  for (const m of ['select', 'eq', 'order', 'limit']) chain[m] = () => chain
  chain.maybeSingle = async () => result
  chain.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: row, error: null }).then(res)
  return { db: { from: () => chain, rpc } as unknown as SupabaseClient, rpc }
}

describe('qualification store', () => {
  it('loads fields as QualFields and tolerates null choices', async () => {
    const { db } = fakeDb([{ id: '1', key: 'treatment', label: 'T', question: '', kind: 'text', choices: null, required: true }])
    expect(await loadQualificationFields(db, 'A')).toEqual([{ id: '1', key: 'treatment', label: 'T', question: '', kind: 'text', choices: [], required: true }])
  })
  it('returns an empty qualification when the contact has none', async () => {
    const { db } = fakeDb(null)
    expect(await loadLeadQualification(db, 'A', 'C')).toEqual({ answers: {}, ready: false, score: 0, status: 'new' })
  })
  it('merges the new answer into the current ones and sends the recomputed score', async () => {
    const { db, rpc } = fakeDb({ answers: { treatment: 'Acne' }, ready_to_book: false, score: 35, status: 'qualifying' })
    const r = await recordQualification(db, { accountId: 'A', contactId: 'C', fields, key: 'location', value: 'Indiranagar' })
    expect(r.ok).toBe(true)
    expect(rpc).toHaveBeenCalledWith('save_lead_answer', {
      p_account_id: 'A', p_contact_id: 'C', p_key: 'location', p_value: 'Indiranagar', p_ready: null, p_score: 70, p_status: 'qualified',
    })
  })
  it('reports a failure instead of throwing', async () => {
    const { db } = fakeDb(null, { message: 'boom' })
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect((await recordQualification(db, { accountId: 'A', contactId: 'C', fields, key: 'location', value: 'x' })).ok).toBe(false)
    spy.mockRestore()
  })
})

describe('qualification actions', () => {
  it('saveAnswer needs a CRM contact', async () => {
    const { db, rpc } = fakeDb(null)
    const r = await saveAnswer(db, { accountId: 'A', contactId: null, fields, field: fields[0]!, value: 'Acne' })
    expect(r.ok).toBe(false)
    expect(r.detail).toContain('no CRM contact')
    expect(rpc).not.toHaveBeenCalled()
  })
  it('saveAnswer and markReadyToBook log the score and status', async () => {
    const { db } = fakeDb({ answers: { treatment: 'Acne', location: 'x' }, ready_to_book: false, score: 70, status: 'qualified' })
    const a = await saveAnswer(db, { accountId: 'A', contactId: 'C', fields, field: fields[0]!, value: 'Acne' })
    expect(a).toMatchObject({ ok: true })
    expect(a.detail).toContain('score 70')
    const b = await markReadyToBook(db, { accountId: 'A', contactId: 'C', fields })
    expect(b.ok).toBe(true)
    expect(b.detail).toContain('wants to book (score 100, ready)')
  })
})
