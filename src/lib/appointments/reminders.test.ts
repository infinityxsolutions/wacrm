import { describe, it, expect, vi } from 'vitest'
import { fakeDb, type Row } from '@/lib/instagram/fake-db.test-util'
import { REMINDER_TEMPLATE, reminderText, sendDueReminders } from './reminders'
import { STUDIO_HOURS } from './slots'

const now = new Date('2026-12-11T06:00:00Z') // Fri 11:30 IST, 23.5h before the booking
const settings = {
  account_id: 'A', enabled: true, timezone: 'Asia/Kolkata', hours: STUDIO_HOURS, slot_minutes: 60, capacity: 1,
  min_notice_hours: 2, max_days_ahead: 14, reminder_hours_before: 24, reminders_enabled: true,
}
const appt = (over: Row = {}): Row => ({
  id: 'ap1', account_id: 'A', contact_id: 'c1', service: 'PPF', status: 'booked', reminder_sent_at: null,
  starts_at: '2026-12-12T05:30:00.000Z', ends_at: '2026-12-12T06:30:00.000Z', ...over,
})
const world = (seed: Record<string, Row[]> = {}) =>
  fakeDb({
    appointment_settings: [settings],
    contacts: [{ id: 'c1', name: 'Ravi Kumar' }],
    conversations: [{ id: 'cv1', account_id: 'A', contact_id: 'c1', created_at: '2026-12-01T00:00:00Z' }],
    messages: [{ conversation_id: 'cv1', sender_type: 'customer', created_at: '2026-12-11T03:00:00.000Z' }],
    appointments: [appt()],
    ...seed,
  })

describe('sendDueReminders', () => {
  it('sends a plain reminder inside the 24h window and marks it sent', async () => {
    const t = world()
    const send = vi.fn(async () => true)
    const s = await sendDueReminders({ db: t.db, send, now })
    expect(s).toEqual({ checked: 1, sent: 1, skipped: 0, failed: 0 })
    expect(send).toHaveBeenCalledWith({ accountId: 'A', conversationId: 'cv1', firstName: 'Ravi', service: 'PPF', when: expect.stringMatching(/11:00 am$/), withinWindow: true })
    expect(t.tables.appointments![0]!.reminder_sent_at).toBe(now.toISOString())
  })

  it('does not send the same reminder twice', async () => {
    const t = world()
    const send = vi.fn(async () => true)
    await sendDueReminders({ db: t.db, send, now })
    await sendDueReminders({ db: t.db, send, now })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('waits until the reminder lead time', async () => {
    const t = world({ appointments: [appt({ starts_at: '2026-12-13T05:30:00.000Z', ends_at: '2026-12-13T06:30:00.000Z' })] })
    const send = vi.fn(async () => true)
    const s = await sendDueReminders({ db: t.db, send, now })
    expect(send).not.toHaveBeenCalled()
    expect(s.skipped).toBe(1)
  })

  it('skips past, cancelled and switched-off cases', async () => {
    const send = vi.fn(async () => true)
    const cases: Record<string, Row[]>[] = [
      { appointments: [appt({ starts_at: '2026-12-11T03:00:00.000Z' })] },
      { appointments: [appt({ status: 'cancelled' })] },
      { appointment_settings: [{ ...settings, reminders_enabled: false }] },
    ]
    for (const seed of cases) {
      await sendDueReminders({ db: world(seed).db, send, now })
    }
    expect(send).not.toHaveBeenCalled()
  })

  it('needs an approved template outside the 24h window, and skips without one', async () => {
    const stale = { messages: [{ conversation_id: 'cv1', sender_type: 'customer', created_at: '2026-12-01T03:00:00.000Z' }] }
    const send = vi.fn(async () => true)

    const none = world(stale)
    expect((await sendDueReminders({ db: none.db, send, now })).skipped).toBe(1)
    expect(send).not.toHaveBeenCalled()

    const draft = world({ ...stale, message_templates: [{ id: 't1', account_id: 'A', name: REMINDER_TEMPLATE, status: 'PENDING' }] })
    expect((await sendDueReminders({ db: draft.db, send, now })).skipped).toBe(1)

    const ok = world({ ...stale, message_templates: [{ id: 't1', account_id: 'A', name: REMINDER_TEMPLATE, status: 'APPROVED' }] })
    expect((await sendDueReminders({ db: ok.db, send, now })).sent).toBe(1)
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ withinWindow: false }))
  })

  it('skips a contact with no WhatsApp conversation', async () => {
    const t = world({ conversations: [] })
    const send = vi.fn(async () => true)
    expect((await sendDueReminders({ db: t.db, send, now })).skipped).toBe(1)
    expect(send).not.toHaveBeenCalled()
  })

  it('leaves the reminder unsent when sending fails, and never throws', async () => {
    const t = world()
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const s = await sendDueReminders({ db: t.db, send: vi.fn(async () => { throw new Error('meta down') }), now })
    expect(s.failed).toBe(1)
    expect(t.tables.appointments![0]!.reminder_sent_at).toBeNull()
    spy.mockRestore()
  })
})

describe('reminderText', () => {
  it('reads naturally', () => {
    expect(reminderText({ firstName: 'Ravi', service: 'PPF', when: 'Sat 12 Dec, 11:00 am' })).toBe(
      'Hi Ravi, a reminder of your PPF appointment on Sat 12 Dec, 11:00 am. See you soon! Reply here if you need to change the time.',
    )
  })
})
