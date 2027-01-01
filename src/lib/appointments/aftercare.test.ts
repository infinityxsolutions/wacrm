import { describe, it, expect, vi } from 'vitest'
import { fakeDb, type Row } from '@/lib/instagram/fake-db.test-util'
import {
  DEFAULT_AFTERCARE_SETTINGS,
  checkInDue,
  formatVisitDate,
  localHour,
  parseAftercareInput,
  recallDue,
  reviewDue,
  runAftercare,
  toAftercareSettings,
  withinSendHours,
  type AftercareSettings,
} from './aftercare'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const s: AftercareSettings = { ...DEFAULT_AFTERCARE_SETTINGS, enabled: true }

describe('timing rules', () => {
  const now = new Date('2027-01-10T06:00:00Z')
  const ago = (ms: number) => new Date(now.getTime() - ms)

  it('check-in: after the wait, not after a week', () => {
    expect(checkInDue(ago(23 * HOUR), now, s)).toBe(false)
    expect(checkInDue(ago(25 * HOUR), now, s)).toBe(true)
    expect(checkInDue(ago(8 * DAY), now, s)).toBe(false)
  })

  it('review: after its wait, not after two weeks', () => {
    expect(reviewDue(ago(48 * HOUR), now, s)).toBe(false)
    expect(reviewDue(ago(4 * DAY), now, s)).toBe(true)
    expect(reviewDue(ago(15 * DAY), now, s)).toBe(false)
  })

  it('recall: when due, and only for 90 days after that', () => {
    expect(recallDue(ago(179 * DAY), now, s)).toBe(false)
    expect(recallDue(ago(181 * DAY), now, s)).toBe(true)
    expect(recallDue(ago(271 * DAY), now, s)).toBe(false)
  })

  it('sends only between 9 am and 8 pm in the business time zone', () => {
    expect(withinSendHours(new Date('2027-01-10T04:00:00Z'), 'Asia/Kolkata')).toBe(true) // 9:30
    expect(withinSendHours(new Date('2027-01-10T03:00:00Z'), 'Asia/Kolkata')).toBe(false) // 8:30 am
    expect(withinSendHours(new Date('2027-01-10T14:29:00Z'), 'Asia/Kolkata')).toBe(true) // 7:59 pm
    expect(withinSendHours(new Date('2027-01-10T14:30:00Z'), 'Asia/Kolkata')).toBe(false) // 8:00 pm
    expect(localHour(new Date('2027-01-10T04:00:00Z'), 'Asia/Kolkata')).toBe(9)
    expect(withinSendHours(new Date('2027-01-10T04:00:00Z'), 'Not/AZone')).toBe(true) // falls back to IST
  })

  it('formats the visit day', () => {
    expect(formatVisitDate(new Date('2026-12-20T05:30:00Z'), 'Asia/Kolkata')).toBe('20 Dec')
  })
})

describe('settings', () => {
  it('reads a row and falls back to switched-off defaults', () => {
    expect(toAftercareSettings(null)).toEqual(DEFAULT_AFTERCARE_SETTINGS)
    expect(toAftercareSettings({ aftercare_enabled: true, checkin_after_hours: 12, review_enabled: false, review_after_hours: 96, recall_enabled: true, recall_after_days: 90 })).toEqual({
      enabled: true, checkInAfterHours: 12, reviewEnabled: false, reviewAfterHours: 96, recallEnabled: true, recallAfterDays: 90,
    })
  })

  it('validates the form against the database limits', () => {
    expect(parseAftercareInput(s).ok).toBe(true)
    expect(parseAftercareInput({ ...s, checkInAfterHours: 0 }).ok).toBe(false)
    expect(parseAftercareInput({ ...s, reviewAfterHours: 337 }).ok).toBe(false)
    expect(parseAftercareInput({ ...s, recallAfterDays: 29 }).ok).toBe(false)
    expect(parseAftercareInput({ ...s, recallAfterDays: 90.5 }).ok).toBe(false)
    expect(parseAftercareInput({ ...s, enabled: 'yes' }).ok).toBe(false)
    expect(parseAftercareInput(null).ok).toBe(false)
  })
})

// Sunday 10 Jan 2027, 11:30 am IST.
const now = new Date('2027-01-10T06:00:00Z')
const iso = (ms: number) => new Date(now.getTime() - ms).toISOString()

const acct: Row = {
  account_id: 'A', timezone: 'Asia/Kolkata', aftercare_enabled: true, checkin_after_hours: 24,
  review_enabled: true, review_after_hours: 72, recall_enabled: true, recall_after_days: 180,
}
const tmpl = (name: string): Row => ({ account_id: 'A', name, status: 'APPROVED' })
const visit = (over: Row = {}): Row => ({
  id: 'ap1', account_id: 'A', contact_id: 'c1', service: 'Cleaning', status: 'completed',
  starts_at: iso(2 * DAY + HOUR), ends_at: iso(2 * DAY), completed_at: iso(2 * DAY),
  checkin_sent_at: null, review_sent_at: null, recall_sent_at: null, ...over,
})
const world = (seed: Record<string, Row[]> = {}) =>
  fakeDb({
    appointment_settings: [acct],
    message_templates: [tmpl('treatment_check_in'), tmpl('review_request'), tmpl('checkup_recall')],
    contacts: [{ id: 'c1', name: 'Priya Rao' }],
    conversations: [{ id: 'cv1', account_id: 'A', contact_id: 'c1', created_at: '2026-12-01T00:00:00Z' }],
    appointments: [visit()],
    ...seed,
  })

describe('runAftercare', () => {
  it('sends the check-in with the first name and visit day, and marks it sent', async () => {
    const t = world()
    const send = vi.fn(async () => true)
    const r = await runAftercare({ db: t.db, send, now })
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith({
      accountId: 'A', conversationId: 'cv1', contactId: 'c1', appointmentId: 'ap1',
      kind: 'check_in', template: 'treatment_check_in', params: ['Priya', '8 Jan'],
    })
    expect(r.sent).toBe(1)
    expect(t.tables.appointments![0]!.checkin_sent_at).toBe(now.toISOString())
  })

  it('never sends the same message twice', async () => {
    const t = world()
    const send = vi.fn(async () => true)
    await runAftercare({ db: t.db, send, now })
    await runAftercare({ db: t.db, send, now })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('puts the visit back in line when the send fails', async () => {
    const t = world()
    const r = await runAftercare({ db: t.db, send: async () => false, now })
    expect(r.failed).toBe(1)
    expect(t.tables.appointments![0]!.checkin_sent_at).toBeNull()
    const thrown = await runAftercare({ db: t.db, send: async () => { throw new Error('meta down') }, now })
    expect(thrown.failed).toBe(1)
    expect(t.tables.appointments![0]!.checkin_sent_at).toBeNull()
  })

  it('does nothing while the account has aftercare off, or outside sending hours', async () => {
    const send = vi.fn(async () => true)
    await runAftercare({ db: world({ appointment_settings: [{ ...acct, aftercare_enabled: false }] }).db, send, now })
    await runAftercare({ db: world().db, send, now: new Date('2027-01-10T16:00:00Z') }) // 9:30 pm IST
    expect(send).not.toHaveBeenCalled()
  })

  it('stops when the AI pause switch is on', async () => {
    const send = vi.fn(async () => true)
    await runAftercare({ db: world({ ai_controls: [{ account_id: 'A', paused: true }] }).db, send, now })
    expect(send).not.toHaveBeenCalled()
  })

  it('skips a kind whose template is not approved, and a patient who opted out', async () => {
    const send = vi.fn(async () => true)
    await runAftercare({ db: world({ message_templates: [{ account_id: 'A', name: 'treatment_check_in', status: 'PENDING' }] }).db, send, now })
    await runAftercare({ db: world({ nurture_contacts: [{ account_id: 'A', contact_id: 'c1', opted_out: true }] }).db, send, now })
    expect(send).not.toHaveBeenCalled()
  })

  it('skips visits that are not completed, a contact with no chat, and a visit too old for any message yet', async () => {
    const send = vi.fn(async () => true)
    await runAftercare({ db: world({ appointments: [visit({ status: 'booked' })] }).db, send, now })
    await runAftercare({ db: world({ conversations: [] }).db, send, now })
    await runAftercare({ db: world({ appointments: [visit({ ends_at: iso(20 * DAY), completed_at: iso(20 * DAY) })] }).db, send, now })
    expect(send).not.toHaveBeenCalled()
  })

  it('asks for a review after the wait, but not once the patient has written back', async () => {
    const base = { appointments: [visit({ ends_at: iso(4 * DAY), completed_at: iso(4 * DAY), checkin_sent_at: iso(3 * DAY) })] }
    const t = world(base)
    const send = vi.fn(async () => true)
    await runAftercare({ db: t.db, send, now })
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ kind: 'review', template: 'review_request', params: ['Priya'] }))

    const replied = world({ ...base, messages: [{ id: 'm1', conversation_id: 'cv1', sender_type: 'customer', created_at: iso(2 * DAY) }] })
    const send2 = vi.fn(async () => true)
    await runAftercare({ db: replied.db, send: send2, now })
    expect(send2).not.toHaveBeenCalled()
  })

  it('recalls a patient who is due back, but not one who has booked again', async () => {
    const old = visit({ ends_at: iso(200 * DAY), starts_at: iso(200 * DAY + HOUR), completed_at: iso(200 * DAY), checkin_sent_at: iso(199 * DAY), review_sent_at: iso(197 * DAY) })
    const send = vi.fn(async () => true)
    await runAftercare({ db: world({ appointments: [old] }).db, send, now })
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ kind: 'recall', template: 'checkup_recall', params: ['Priya'] }))

    const later = visit({ id: 'ap2', status: 'booked', starts_at: iso(-3 * DAY), ends_at: iso(-3 * DAY + HOUR), completed_at: null })
    const send2 = vi.fn(async () => true)
    await runAftercare({ db: world({ appointments: [old, later] }).db, send: send2, now })
    expect(send2).not.toHaveBeenCalled()
  })

  it('does not chase a visit older than the recall grace period', async () => {
    const send = vi.fn(async () => true)
    await runAftercare({ db: world({ appointments: [visit({ ends_at: iso(400 * DAY), starts_at: iso(400 * DAY + HOUR), completed_at: iso(400 * DAY) })] }).db, send, now })
    expect(send).not.toHaveBeenCalled()
  })

  it('messages one person at most once in three days across different visits', async () => {
    const recent = visit({ id: 'ap0', ends_at: iso(20 * DAY), starts_at: iso(20 * DAY + HOUR), completed_at: iso(20 * DAY), checkin_sent_at: iso(DAY), review_sent_at: iso(DAY), recall_sent_at: iso(DAY) })
    const send = vi.fn(async () => true)
    await runAftercare({ db: world({ appointments: [recent, visit()] }).db, send, now })
    expect(send).not.toHaveBeenCalled()
  })

  it('switches off the review and recall separately', async () => {
    const send = vi.fn(async () => true)
    const reviewVisit = visit({ ends_at: iso(4 * DAY), completed_at: iso(4 * DAY), checkin_sent_at: iso(3 * DAY) })
    await runAftercare({ db: world({ appointment_settings: [{ ...acct, review_enabled: false }], appointments: [reviewVisit] }).db, send, now })
    expect(send).not.toHaveBeenCalled()
  })
})
