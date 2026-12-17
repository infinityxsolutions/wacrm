import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { fakeDb, type Row } from '@/lib/instagram/fake-db.test-util'
import { enqueueCallback, runDueCallbacks, type RunDeps } from './queue'

const A = 'acc-1'
const C = 'contact-1'
const OPEN = new Date('2026-12-12T06:00:00Z') // 11:30 India
const CLOSED = new Date('2026-12-12T16:00:00Z') // 21:30 India

const settingsRow = (over: Row = {}): Row => ({
  account_id: A,
  enabled: true,
  timezone: 'Asia/Kolkata',
  hours_start_min: 540,
  hours_end_min: 1200,
  delay_minutes: 5,
  max_attempts: 2,
  retry_after_minutes: 180,
  notice_template: 'callback_notice',
  notice_language: 'en',
  sources: ['website', 'instagram'],
  business_name: 'Gloss Garage',
  ...over,
})

const seed = (over: Record<string, Row[]> = {}) => ({
  callback_settings: [settingsRow()],
  contacts: [{ id: C, account_id: A, name: 'Ravi Kumar', phone: '919800000001', call_opt_out: false }],
  accounts: [{ id: A, name: 'Gloss Garage Pvt' }],
  nurture_contacts: [],
  callback_attempts: [],
  ...over,
})

const db = (s = seed()) => fakeDb(s)
const asClient = (d: ReturnType<typeof fakeDb>): SupabaseClient => d.db

function deps(d: ReturnType<typeof fakeDb>, now: Date, over: Partial<RunDeps> = {}): RunDeps {
  return {
    db: asClient(d),
    now: () => now,
    sendNotice: vi.fn(async () => undefined),
    placeCall: vi.fn(async () => ({ callId: 'call-1' })),
    ...over,
  }
}

const attempts = (d: ReturnType<typeof fakeDb>) => d.tables.callback_attempts as Row[]

describe('enqueueCallback', () => {
  it('queues a lead from an enabled source', async () => {
    const d = db()
    expect(await enqueueCallback(asClient(d), { accountId: A, contactId: C, source: 'website', service: 'ceramic coating', now: OPEN })).toBe('queued')
    expect(attempts(d)).toHaveLength(1)
    expect(attempts(d)[0]).toMatchObject({ status: 'queued', attempt_no: 1, service: 'ceramic coating', source: 'website' })
  })
  it('queues nothing while the AI is paused', async () => {
    const d = db(seed({ ai_controls: [{ account_id: A, paused: true }] }))
    expect(await enqueueCallback(asClient(d), { accountId: A, contactId: C, source: 'website', now: OPEN })).toBe('off')
    expect(attempts(d)).toHaveLength(0)
  })
  it('does nothing while calling is off', async () => {
    const d = db(seed({ callback_settings: [settingsRow({ enabled: false })] }))
    expect(await enqueueCallback(asClient(d), { accountId: A, contactId: C, source: 'website' })).toBe('off')
    expect(attempts(d)).toHaveLength(0)
  })
  it('does nothing when no settings exist at all', async () => {
    const d = db(seed({ callback_settings: [] }))
    expect(await enqueueCallback(asClient(d), { accountId: A, contactId: C, source: 'website' })).toBe('off')
  })
  it('ignores a source that is not switched on', async () => {
    expect(await enqueueCallback(asClient(db()), { accountId: A, contactId: C, source: 'google_lead_form' })).toBe('source_off')
  })
  it('does not queue the same lead twice, even a week of repeats', async () => {
    const d = db()
    await enqueueCallback(asClient(d), { accountId: A, contactId: C, source: 'website', now: OPEN })
    expect(await enqueueCallback(asClient(d), { accountId: A, contactId: C, source: 'website', now: OPEN })).toBe('duplicate')
    attempts(d)[0]!.status = 'completed'
    expect(await enqueueCallback(asClient(d), { accountId: A, contactId: C, source: 'website', now: new Date(OPEN.getTime() + 3 * 86_400_000) })).toBe('duplicate')
    expect(attempts(d)).toHaveLength(1)
  })
  it('queues again once a week has passed', async () => {
    const d = db()
    await enqueueCallback(asClient(d), { accountId: A, contactId: C, source: 'website', now: OPEN })
    attempts(d)[0]!.status = 'completed'
    attempts(d)[0]!.created_at = OPEN.toISOString()
    expect(await enqueueCallback(asClient(d), { accountId: A, contactId: C, source: 'website', now: new Date(OPEN.getTime() + 8 * 86_400_000) })).toBe('queued')
  })
})

describe('runDueCallbacks: message first, then the call', () => {
  const queued = (over: Row = {}): Row => ({ id: 'att-1', account_id: A, contact_id: C, source: 'website', status: 'queued', attempt_no: 1, run_at: OPEN.toISOString(), ...over })

  it('sends the message first, with the first name and the business, and waits the delay', async () => {
    const d = db(seed({ callback_attempts: [queued()] }))
    const run = deps(d, OPEN)
    const s = await runDueCallbacks(run)
    expect(s).toMatchObject({ examined: 1, noticed: 1, called: 0 })
    expect(run.sendNotice).toHaveBeenCalledWith(
      expect.objectContaining({ phone: '919800000001', template: 'callback_notice', language: 'en', params: ['Ravi', 'Gloss Garage'] }),
    )
    expect(run.placeCall).not.toHaveBeenCalled()
    expect(attempts(d)[0]).toMatchObject({ status: 'notice_sent', run_at: new Date(OPEN.getTime() + 5 * 60_000).toISOString() })
  })

  it('does not call before the delay has passed', async () => {
    const d = db(seed({ callback_attempts: [queued()] }))
    await runDueCallbacks(deps(d, OPEN))
    const run = deps(d, new Date(OPEN.getTime() + 2 * 60_000))
    expect((await runDueCallbacks(run)).examined).toBe(0)
    expect(run.placeCall).not.toHaveBeenCalled()
  })

  it('calls once the delay has passed', async () => {
    const d = db(seed({ callback_attempts: [queued()] }))
    await runDueCallbacks(deps(d, OPEN))
    const later = new Date(OPEN.getTime() + 6 * 60_000)
    const run = deps(d, later)
    const s = await runDueCallbacks(run)
    expect(s.called).toBe(1)
    expect(run.placeCall).toHaveBeenCalledWith({ accountId: A, contactId: C, phone: '919800000001', attemptId: 'att-1' })
    expect(attempts(d)[0]).toMatchObject({ status: 'calling', call_id: 'call-1' })
  })

  it('no message, no call: a failed message ends the attempt', async () => {
    const d = db(seed({ callback_attempts: [queued()] }))
    const run = deps(d, OPEN, { sendNotice: vi.fn(async () => { throw new Error('template not approved') }) })
    const s = await runDueCallbacks(run)
    expect(s.failed).toBe(1)
    expect(run.placeCall).not.toHaveBeenCalled()
    expect(attempts(d)[0]).toMatchObject({ status: 'failed' })
    expect(String(attempts(d)[0]!.detail)).toContain('template not approved')
  })

  it('marks the attempt failed when the call cannot be placed', async () => {
    const d = db(seed({ callback_attempts: [queued({ status: 'notice_sent' })] }))
    const run = deps(d, OPEN, { placeCall: vi.fn(async () => { throw new Error('Plivo is not set up') }) })
    expect((await runDueCallbacks(run)).failed).toBe(1)
    expect(attempts(d)[0]).toMatchObject({ status: 'failed' })
  })
})

describe('runDueCallbacks: rules are re-checked at every step', () => {
  const queued = (over: Row = {}): Row => ({ id: 'att-1', account_id: A, contact_id: C, source: 'website', status: 'queued', attempt_no: 1, run_at: OPEN.toISOString(), ...over })

  it('switching calling off stops a pending call', async () => {
    const d = db(seed({ callback_attempts: [queued({ status: 'notice_sent' })], callback_settings: [settingsRow({ enabled: false })] }))
    const run = deps(d, OPEN)
    expect((await runDueCallbacks(run)).skipped).toBe(1)
    expect(run.placeCall).not.toHaveBeenCalled()
    expect(run.sendNotice).not.toHaveBeenCalled()
    expect(attempts(d)[0]).toMatchObject({ status: 'skipped' })
  })
  it('a do-not-call contact is never called, and is recorded as opted out', async () => {
    const d = db(seed({ callback_attempts: [queued({ status: 'notice_sent' })], contacts: [{ id: C, account_id: A, name: 'R', phone: '919800000001', call_opt_out: true }] }))
    const run = deps(d, OPEN)
    await runDueCallbacks(run)
    expect(run.placeCall).not.toHaveBeenCalled()
    expect(attempts(d)[0]).toMatchObject({ status: 'opted_out' })
  })
  it('someone who replied STOP to the message is not called', async () => {
    const d = db(seed({ callback_attempts: [queued({ status: 'notice_sent' })], nurture_contacts: [{ id: 'n1', contact_id: C, opted_out: true }] }))
    const run = deps(d, OPEN)
    await runDueCallbacks(run)
    expect(run.placeCall).not.toHaveBeenCalled()
    expect(attempts(d)[0]).toMatchObject({ status: 'opted_out' })
  })
  it('outside calling hours the lead waits for the next morning, no message and no call', async () => {
    const d = db(seed({ callback_attempts: [queued({ run_at: CLOSED.toISOString() })] }))
    const run = deps(d, CLOSED)
    expect((await runDueCallbacks(run)).deferred).toBe(1)
    expect(run.sendNotice).not.toHaveBeenCalled()
    expect(attempts(d)[0]).toMatchObject({ status: 'queued', run_at: '2026-12-13T03:30:00.000Z' })
  })
  it('a deleted contact ends the attempt quietly', async () => {
    const d = db(seed({ callback_attempts: [queued()], contacts: [] }))
    expect((await runDueCallbacks(deps(d, OPEN))).skipped).toBe(1)
  })
  it('a contact with no phone is skipped', async () => {
    const d = db(seed({ callback_attempts: [queued()], contacts: [{ id: C, account_id: A, name: 'R', phone: null, call_opt_out: false }] }))
    const run = deps(d, OPEN)
    await runDueCallbacks(run)
    expect(run.sendNotice).not.toHaveBeenCalled()
    expect(attempts(d)[0]).toMatchObject({ status: 'skipped' })
  })
  it('two overlapping runs never do the same step twice', async () => {
    const d = db(seed({ callback_attempts: [queued()] }))
    const run = deps(d, OPEN)
    const [a, b] = await Promise.all([runDueCallbacks(run), runDueCallbacks(run)])
    expect(a.noticed + b.noticed).toBe(1)
    expect(run.sendNotice).toHaveBeenCalledTimes(1)
  })
  it('only picks up attempts that are due', async () => {
    const d = db(seed({ callback_attempts: [queued({ run_at: new Date(OPEN.getTime() + 3_600_000).toISOString() })] }))
    expect((await runDueCallbacks(deps(d, OPEN))).examined).toBe(0)
  })
})

describe('runDueCallbacks while the AI is paused', () => {
  it('sends no notice and places no call, and ends the pending attempt', async () => {
    const d = db(
      seed({
        ai_controls: [{ account_id: A, paused: true }],
        callback_attempts: [{ id: 'a1', account_id: A, contact_id: C, source: 'website', status: 'queued', attempt_no: 1, run_at: OPEN.toISOString() }],
      }),
    )
    const dp = deps(d, OPEN)
    await runDueCallbacks(dp)
    expect(dp.sendNotice).not.toHaveBeenCalled()
    expect(dp.placeCall).not.toHaveBeenCalled()
    expect(attempts(d)[0]!.status).toBe('skipped')
  })

  it('carries on normally once resumed', async () => {
    const d = db(
      seed({
        ai_controls: [{ account_id: A, paused: false }],
        callback_attempts: [{ id: 'a1', account_id: A, contact_id: C, source: 'website', status: 'queued', attempt_no: 1, run_at: OPEN.toISOString() }],
      }),
    )
    const dp = deps(d, OPEN)
    await runDueCallbacks(dp)
    expect(dp.sendNotice).toHaveBeenCalledTimes(1)
  })
})

describe('one outbound call per person per hour', () => {
  const due = (over: Row = {}): Row => ({ id: 'a1', account_id: A, contact_id: C, source: 'website', status: 'notice_sent', attempt_no: 1, run_at: OPEN.toISOString(), ...over })
  const call = (minutesAgo: number, over: Row = {}): Row => ({ id: `c${minutesAgo}`, contact_id: C, direction: 'outbound', status: 'completed', created_at: new Date(OPEN.getTime() - minutesAgo * 60_000).toISOString(), ...over })

  it('does not ring someone who was called by anything in the last hour, and waits instead', async () => {
    const d = db(seed({ callback_attempts: [due()], calls: [call(20)] }))
    const dp = deps(d, OPEN)
    const summary = await runDueCallbacks(dp)
    expect(dp.placeCall).not.toHaveBeenCalled()
    expect(summary.deferred).toBe(1)
    expect(attempts(d)[0]).toMatchObject({ status: 'notice_sent', run_at: new Date(OPEN.getTime() + 60 * 60_000).toISOString() })
  })

  it('calls when the last outbound call was long ago, or was one that failed, or was inbound', async () => {
    for (const calls of [[call(120)], [call(10, { status: 'failed' })], [call(10, { direction: 'inbound' })]]) {
      const d = db(seed({ callback_attempts: [due()], calls }))
      const dp = deps(d, OPEN)
      await runDueCallbacks(dp)
      expect(dp.placeCall).toHaveBeenCalledTimes(1)
    }
  })

  it("is not blocked by someone else's call", async () => {
    const d = db(seed({ callback_attempts: [due()], calls: [call(5, { contact_id: 'other' })] }))
    const dp = deps(d, OPEN)
    await runDueCallbacks(dp)
    expect(dp.placeCall).toHaveBeenCalledTimes(1)
  })
})

describe('runDueCallbacks and the plan limits', () => {
  const ent = (over: Row = {}) => ({
    is_comped: false,
    writable: true,
    limits: { voice_minutes_monthly: 60 },
    usage: { voice_minutes_monthly: 10 },
    ...over,
  })
  const withPlan = (e: Row | null) => {
    const d = db(
      seed({
        callback_attempts: [{ id: 'a1', account_id: A, contact_id: C, source: 'website', status: 'queued', attempt_no: 1, run_at: OPEN.toISOString() }],
      }),
    )
    ;(d.db as unknown as { rpc: unknown }).rpc = vi.fn(async () => ({ data: e, error: null }))
    return d
  }

  it('no message and no call once the month\'s voice minutes are used up', async () => {
    const d = withPlan(ent({ usage: { voice_minutes_monthly: 60 } }))
    const dp = deps(d, OPEN)
    await runDueCallbacks(dp)
    expect(dp.sendNotice).not.toHaveBeenCalled()
    expect(dp.placeCall).not.toHaveBeenCalled()
    expect(attempts(d)[0]).toMatchObject({ status: 'skipped' })
    expect(String(attempts(d)[0]!.detail)).toMatch(/voice minutes/)
  })

  it('a read-only account is not messaged or called', async () => {
    const d = withPlan(ent({ writable: false }))
    const dp = deps(d, OPEN)
    await runDueCallbacks(dp)
    expect(dp.sendNotice).not.toHaveBeenCalled()
    expect(attempts(d)[0]).toMatchObject({ status: 'skipped' })
  })

  it('carries on while minutes remain, and when the plan cannot be read', async () => {
    for (const e of [ent(), null]) {
      const d = withPlan(e)
      const dp = deps(d, OPEN)
      await runDueCallbacks(dp)
      expect(dp.sendNotice).toHaveBeenCalledTimes(1)
    }
  })

  it('a complimentary account is never limited', async () => {
    const d = withPlan(ent({ is_comped: true, usage: { voice_minutes_monthly: 999 } }))
    const dp = deps(d, OPEN)
    await runDueCallbacks(dp)
    expect(dp.sendNotice).toHaveBeenCalledTimes(1)
  })
})
