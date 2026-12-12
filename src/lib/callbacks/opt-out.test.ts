import { describe, expect, it } from 'vitest'
import { fakeDb, type Row } from '@/lib/instagram/fake-db.test-util'
import { recordCallOptOut } from './opt-out'

const A = 'acc-1'
const seed = (): Record<string, Row[]> => ({
  contacts: [
    { id: 'c1', account_id: A, call_opt_out: false },
    { id: 'c2', account_id: A, call_opt_out: false },
    { id: 'c3', account_id: 'acc-2', call_opt_out: false },
  ],
  callback_attempts: [
    { id: 'a1', account_id: A, contact_id: 'c1', status: 'notice_sent' },
    { id: 'a2', account_id: A, contact_id: 'c1', status: 'completed' },
    { id: 'a3', account_id: A, contact_id: 'c2', status: 'queued' },
  ],
})

describe('recordCallOptOut', () => {
  it('marks the contact and cancels only their pending call-backs', async () => {
    const d = fakeDb(seed())
    const n = await recordCallOptOut(d.db, { accountId: A, contactId: 'c1', now: new Date('2026-12-12T06:00:00Z') })
    expect(n).toBe(1)
    expect(d.tables.contacts![0]).toMatchObject({ call_opt_out: true, call_opt_out_at: '2026-12-12T06:00:00.000Z' })
    expect(d.tables.contacts![1]).toMatchObject({ call_opt_out: false })
    const attempts = d.tables.callback_attempts!
    expect(attempts[0]).toMatchObject({ status: 'opted_out' })
    expect(attempts[1]).toMatchObject({ status: 'completed' })
    expect(attempts[2]).toMatchObject({ status: 'queued' })
  })
  it('never touches another account', async () => {
    const d = fakeDb(seed())
    await recordCallOptOut(d.db, { accountId: A, contactId: 'c3' })
    expect(d.tables.contacts![2]).toMatchObject({ call_opt_out: false })
  })
  it('is safe to repeat', async () => {
    const d = fakeDb(seed())
    await recordCallOptOut(d.db, { accountId: A, contactId: 'c1' })
    expect(await recordCallOptOut(d.db, { accountId: A, contactId: 'c1' })).toBe(0)
  })
})
