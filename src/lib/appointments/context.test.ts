import { describe, it, expect } from 'vitest'
import { fakeDb } from '@/lib/instagram/fake-db.test-util'
import { bookingTakenReply, loadBookingContext, renderBookingPrompt } from './context'
import { STUDIO_HOURS, zonedToUtc } from './slots'

// Fri 2026-12-11 08:00 IST
const now = new Date('2026-12-11T02:30:00Z')
const settings = {
  account_id: 'A',
  enabled: true,
  timezone: 'Asia/Kolkata',
  hours: STUDIO_HOURS,
  slot_minutes: 60,
  capacity: 1,
  min_notice_hours: 2,
  max_days_ahead: 7,
  reminder_hours_before: 24,
  reminders_enabled: true,
}

describe('loadBookingContext', () => {
  it('is null when the account has no settings or booking is off', async () => {
    expect(await loadBookingContext(fakeDb().db, 'A', null, now)).toBeNull()
    expect(await loadBookingContext(fakeDb({ appointment_settings: [{ ...settings, enabled: false }] }).db, 'A', null, now)).toBeNull()
  })

  it('offers free slots and leaves out one that is booked', async () => {
    const ten = zonedToUtc(2026, 12, 11, 10 * 60, 'Asia/Kolkata')
    const { db } = fakeDb({
      appointment_settings: [settings],
      appointments: [{ account_id: 'A', contact_id: 'c9', status: 'booked', starts_at: ten.toISOString(), ends_at: new Date(ten.getTime() + 3_600_000).toISOString() }],
    })
    const ctx = await loadBookingContext(db, 'A', null, now)
    expect(ctx).not.toBeNull()
    expect(ctx!.slots.some((s) => s.startsAt.getTime() === ten.getTime())).toBe(false)
    expect(ctx!.slots[0]!.startsAt.toISOString()).toBe('2026-12-11T05:30:00.000Z')
    expect(ctx!.upcoming).toBeNull()
  })

  it('ignores cancelled bookings and other accounts', async () => {
    const ten = zonedToUtc(2026, 12, 11, 10 * 60, 'Asia/Kolkata')
    const end = new Date(ten.getTime() + 3_600_000).toISOString()
    const { db } = fakeDb({
      appointment_settings: [settings],
      appointments: [
        { account_id: 'A', contact_id: 'c1', status: 'cancelled', starts_at: ten.toISOString(), ends_at: end },
        { account_id: 'B', contact_id: 'c2', status: 'booked', starts_at: ten.toISOString(), ends_at: end },
      ],
    })
    const ctx = await loadBookingContext(db, 'A', null, now)
    expect(ctx!.slots.some((s) => s.startsAt.getTime() === ten.getTime())).toBe(true)
  })

  it('finds the contact\'s next booking', async () => {
    const later = zonedToUtc(2026, 12, 12, 11 * 60, 'Asia/Kolkata')
    const { db } = fakeDb({
      appointment_settings: [settings],
      appointments: [{ id: 'ap1', account_id: 'A', contact_id: 'c1', service: 'PPF', status: 'confirmed', starts_at: later.toISOString(), ends_at: new Date(later.getTime() + 3_600_000).toISOString() }],
    })
    const ctx = await loadBookingContext(db, 'A', 'c1', now)
    expect(ctx!.upcoming).toMatchObject({ id: 'ap1', service: 'PPF', status: 'confirmed' })
  })
})

describe('renderBookingPrompt', () => {
  const slotCtx = async () => (await loadBookingContext(fakeDb({ appointment_settings: [settings] }).db, 'A', null, now))!

  it('lists every free time, evenings included, with the rules', async () => {
    const text = renderBookingPrompt(await slotCtx(), true)
    expect(text).toContain('Today is Fri, 11 Dec')
    expect(text).toContain('Sat, 12 Dec = 2026-12-12: 09:00, 10:00, 11:00, 12:00, 13:00, 14:00, 15:00, 16:00, 17:00')
    // Two hours' notice from 8:00, so today starts later.
    expect(text).toContain('Fri, 11 Dec = 2026-12-11: 10:00, 11:00')
    expect(text).not.toContain('13 Dec =') // closed on Sunday
    expect(text).toContain('book_appointment')
    expect(text).toContain('Never say it is booked unless you include the action')
  })

  it('tells the model the list beats an older message, and that a cancelled booking is gone', async () => {
    const text = renderBookingPrompt(await slotCtx(), true)
    expect(text).toContain('overrides the chat')
    expect(text).toContain('NO upcoming booking')
  })

  it('says a cancelled booking is already cancelled', async () => {
    const start = '2026-12-12T04:30:00.000Z'
    const row = { account_id: 'A', contact_id: 'c1', service: 'PPF', status: 'cancelled', starts_at: start, ends_at: start, updated_at: '2026-12-11T02:00:00.000Z' }
    const load = (appointments: Record<string, unknown>[]) => loadBookingContext(fakeDb({ appointment_settings: [settings], appointments }).db, 'A', 'c1', now)
    const ctx = await load([row])
    expect(ctx!.cancelled?.cancelledAt.toISOString()).toBe('2026-12-11T02:00:00.000Z')
    expect(renderBookingPrompt(ctx!, true)).toContain('PPF on Sat, 12 Dec, 10:00 am is ALREADY CANCELLED')
    // Someone else's, or one from long ago, says nothing about this chat.
    expect((await load([{ ...row, contact_id: 'c2' }]))!.cancelled).toBeNull()
    expect((await load([{ ...row, updated_at: '2026-10-01T00:00:00.000Z' }]))!.cancelled).toBeNull()
  })

  it('asks for a phone number first when there is no contact', async () => {
    const text = renderBookingPrompt(await slotCtx(), false)
    expect(text).toContain('phone number')
    expect(text).not.toContain('Free times')
  })

  it('says so honestly when nothing is free', async () => {
    const ctx = { ...(await slotCtx()), slots: [] }
    expect(renderBookingPrompt(ctx, true)).toContain('no free times')
  })

  it('does not offer a second booking to someone who already has one', async () => {
    const ctx = { ...(await slotCtx()), upcoming: { id: 'x', service: 'PPF', startsAt: new Date('2026-12-12T05:30:00Z'), endsAt: new Date('2026-12-12T06:30:00Z'), status: 'booked' as const } }
    const text = renderBookingPrompt(ctx, true)
    expect(text).toContain('already has a booking')
    expect(text).toContain('same day and time again')
    const cancelled = { service: 'PPF', startsAt: new Date('2026-12-12T04:30:00Z'), cancelledAt: now }
    expect(renderBookingPrompt({ ...ctx, cancelled }, true)).toContain('10:00 am is ALREADY CANCELLED')
    expect(text).not.toContain('Free times')
  })
})

describe('bookingTakenReply', () => {
  it('apologises and lists what is still free', async () => {
    const ctx = (await loadBookingContext(fakeDb({ appointment_settings: [settings] }).db, 'A', null, now))!
    const text = bookingTakenReply(ctx)
    expect(text).toContain('just taken')
    expect(text).toContain('still free')
  })

  it('hands over to the team when nothing is left', async () => {
    const ctx = { ...(await loadBookingContext(fakeDb({ appointment_settings: [settings] }).db, 'A', null, now))!, slots: [] }
    expect(bookingTakenReply(ctx)).toContain('team will get back')
  })
})
