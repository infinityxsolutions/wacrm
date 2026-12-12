import { describe, expect, it, vi } from 'vitest'
import { fakeDb, type Row } from '@/lib/instagram/fake-db.test-util'
import { finalizeCallbackCall, summarise, wasAnswered } from './post-call'
import { EMPTY_CALL_STATE } from './voice-agent'

const A = 'acc-1'
const C = 'contact-1'
const NOW = new Date('2026-12-12T06:00:00Z')

const talk = [
  { role: 'assistant', content: 'Hello' },
  { role: 'user', content: 'Yes, tell me the price' },
]

const seed = (callOver: Row = {}, over: Record<string, Row[]> = {}) => ({
  callback_settings: [{ account_id: A, enabled: true, timezone: 'Asia/Kolkata', hours_start_min: 540, hours_end_min: 1200, delay_minutes: 5, max_attempts: 2, retry_after_minutes: 180, notice_template: 'callback_notice', notice_language: 'en', sources: ['website'], business_name: '' }],
  callback_attempts: [{ id: 'att-1', account_id: A, contact_id: C, attempt_no: 1, service: 'ceramic coating', status: 'calling' }],
  calls: [{ id: 'call-1', account_id: A, contact_id: C, conversation_id: 'conv-1', callback_attempt_id: 'att-1', ai_state: {}, ai_transcript: talk, duration_seconds: 90, ...callOver }],
  contacts: [{ id: C, account_id: A, name: 'Ravi', phone: '919800000001', call_opt_out: false }],
  accounts: [{ id: A, owner_user_id: 'owner-1' }],
  contact_notes: [],
  tasks: [],
  messages: [],
  ...over,
})

const run = async (s: ReturnType<typeof seed>, sendText?: (a: { accountId: string; conversationId: string; text: string }) => Promise<boolean>) => {
  const d = fakeDb(s)
  const result = await finalizeCallbackCall({ db: d.db, now: () => NOW, ...(sendText ? { sendText } : {}) }, 'call-1')
  return { d, result }
}
const rows = (d: ReturnType<typeof fakeDb>, t: string) => d.tables[t] as Row[]

describe('wasAnswered', () => {
  it('needs a call with time on it and something the person said', () => {
    expect(wasAnswered(talk, 90)).toBe(true)
    expect(wasAnswered(talk, 0)).toBe(false)
    expect(wasAnswered([{ role: 'assistant', content: 'Hello' }], 30)).toBe(false)
    expect(wasAnswered([{ role: 'user', content: '  ' }], 30)).toBe(false)
    expect(wasAnswered(null, 30)).toBe(false)
  })
})

describe('summarise', () => {
  it('writes one plain line with the quote, notes and what happened', () => {
    const text = summarise(
      { ...EMPTY_CALL_STATE, quotes: { 'ceramic coating': 17_000_00 }, notes: ['Has a Creta'], handedOver: 'wants a discount', optedOut: false, turns: 3 },
      95,
      'ceramic coating',
    )
    expect(text).toContain('95s')
    expect(text).toContain('ceramic coating at 17,000 rupees')
    expect(text).toContain('wants a discount')
    expect(text).toContain('Has a Creta')
  })
  it('stays short', () => {
    expect(summarise({ ...EMPTY_CALL_STATE, notes: Array.from({ length: 10 }, () => 'x'.repeat(200)) }, 10, '').length).toBeLessThanOrEqual(780)
  })
})

describe('finalizeCallbackCall: no answer', () => {
  it('tries again later when attempts are left', async () => {
    const { d, result } = await run(seed({ ai_transcript: [{ role: 'assistant', content: 'Hello' }], duration_seconds: 20 }))
    expect(result).toBe('retry')
    expect(rows(d, 'callback_attempts')[0]).toMatchObject({ status: 'notice_sent', attempt_no: 2, run_at: new Date(NOW.getTime() + 180 * 60_000).toISOString() })
    expect(rows(d, 'contact_notes')).toHaveLength(0)
  })
  it('stops after the maximum', async () => {
    const { d, result } = await run(seed({ ai_transcript: [], duration_seconds: 0 }, { callback_attempts: [{ id: 'att-1', account_id: A, contact_id: C, attempt_no: 2, service: '', status: 'calling' }] }))
    expect(result).toBe('no_answer')
    expect(rows(d, 'callback_attempts')[0]).toMatchObject({ status: 'no_answer' })
  })
})

describe('finalizeCallbackCall: answered', () => {
  const agreed = { rounds: {}, quotes: { 'ceramic coating': 17_000_00 }, notes: ['Has a Creta'], handedOver: null, optedOut: false, turns: 4 }

  it('saves the summary on the contact and records the quote', async () => {
    const { d, result } = await run(seed({ ai_state: agreed }))
    expect(result).toBe('completed')
    expect(rows(d, 'callback_attempts')[0]).toMatchObject({ status: 'completed', quote_service: 'ceramic coating', quote_minor: 17_000_00, handed_over: false })
    expect(rows(d, 'contact_notes')[0]).toMatchObject({ account_id: A, contact_id: C, user_id: 'owner-1' })
    expect(String(rows(d, 'contact_notes')[0]!.note_text)).toContain('17,000 rupees')
    expect(rows(d, 'tasks')).toHaveLength(0)
  })
  it('creates a task for a person when the AI handed over', async () => {
    const { d } = await run(seed({ ai_state: { ...agreed, quotes: {}, handedOver: 'wants a bigger discount' } }))
    expect(rows(d, 'tasks')).toHaveLength(1)
    expect(rows(d, 'tasks')[0]).toMatchObject({ contact_id: C, source: 'manual' })
    expect(String(rows(d, 'tasks')[0]!.title)).toContain('wants a bigger discount')
    expect(rows(d, 'callback_attempts')[0]).toMatchObject({ handed_over: true })
  })
  it('records do-not-call on the contact', async () => {
    const { d } = await run(seed({ ai_state: { ...agreed, quotes: {}, optedOut: true } }))
    expect(rows(d, 'contacts')[0]).toMatchObject({ call_opt_out: true })
  })
  it('sends the quote in writing when the WhatsApp window is open', async () => {
    const sendText = vi.fn(async (a: { accountId: string; conversationId: string; text: string }) => Boolean(a))
    const { result } = await run(seed({ ai_state: agreed }, { messages: [{ id: 'm1', conversation_id: 'conv-1', sender_type: 'customer', created_at: new Date(NOW.getTime() - 3_600_000).toISOString() }] }), sendText)
    expect(result).toBe('completed')
    expect(sendText).toHaveBeenCalledTimes(1)
    expect(sendText.mock.calls[0]![0].text).toContain('ceramic coating at 17,000 rupees')
  })
  it('does not message outside the 24-hour window or with no inbound message', async () => {
    const sendText = vi.fn(async (a: { accountId: string; conversationId: string; text: string }) => Boolean(a))
    await run(seed({ ai_state: agreed }, { messages: [{ id: 'm1', conversation_id: 'conv-1', sender_type: 'customer', created_at: new Date(NOW.getTime() - 30 * 3_600_000).toISOString() }] }), sendText)
    await run(seed({ ai_state: agreed }), sendText)
    expect(sendText).not.toHaveBeenCalled()
  })
  it('never messages someone who asked not to be contacted', async () => {
    const sendText = vi.fn(async (a: { accountId: string; conversationId: string; text: string }) => Boolean(a))
    await run(seed({ ai_state: { ...agreed, optedOut: true } }, { messages: [{ id: 'm1', conversation_id: 'conv-1', sender_type: 'customer', created_at: new Date(NOW.getTime() - 3_600_000).toISOString() }] }), sendText)
    expect(sendText).not.toHaveBeenCalled()
  })
  it('survives a failing message send', async () => {
    const sendText = vi.fn(async (a: { accountId: string; conversationId: string; text: string }): Promise<boolean> => { if (a) throw new Error('Meta down'); return true })
    const { result } = await run(seed({ ai_state: agreed }, { messages: [{ id: 'm1', conversation_id: 'conv-1', sender_type: 'customer', created_at: new Date(NOW.getTime() - 3_600_000).toISOString() }] }), sendText)
    expect(result).toBe('completed')
  })
})

describe('finalizeCallbackCall: a repeated hangup', () => {
  it('advances the retry only once when Plivo delivers the hangup twice', async () => {
    const d = fakeDb(seed({ ai_transcript: [], duration_seconds: 0 }, { callback_settings: [{ account_id: A, enabled: true, timezone: 'Asia/Kolkata', hours_start_min: 540, hours_end_min: 1200, delay_minutes: 5, max_attempts: 3, retry_after_minutes: 180, notice_template: 'callback_notice', notice_language: 'en', sources: ['website'], business_name: '' }] }))
    const deps = { db: d.db, now: () => NOW }
    expect(await finalizeCallbackCall(deps, 'call-1')).toBe('retry')
    expect(await finalizeCallbackCall(deps, 'call-1')).toBe('already_done')
    expect(rows(d, 'callback_attempts')[0]).toMatchObject({ status: 'notice_sent', attempt_no: 2 })
  })

  it('saves one note and one task for an answered call, however many hangups arrive', async () => {
    const d = fakeDb(seed({ ai_state: { ...EMPTY_CALL_STATE, handedOver: 'wants a discount' } }))
    const deps = { db: d.db, now: () => NOW }
    expect(await finalizeCallbackCall(deps, 'call-1')).toBe('completed')
    expect(await finalizeCallbackCall(deps, 'call-1')).toBe('already_done')
    expect(await finalizeCallbackCall(deps, 'call-1')).toBe('already_done')
    expect(rows(d, 'contact_notes')).toHaveLength(1)
    expect(rows(d, 'tasks')).toHaveLength(1)
  })
})

describe('finalizeCallbackCall: other calls', () => {
  it('ignores a call that is not a call-back', async () => {
    const { result } = await run(seed({ callback_attempt_id: null }))
    expect(result).toBe('not_a_callback')
  })
  it('ignores a call that does not exist', async () => {
    const d = fakeDb({ calls: [] })
    expect(await finalizeCallbackCall({ db: d.db }, 'nope')).toBe('not_a_callback')
  })
})
