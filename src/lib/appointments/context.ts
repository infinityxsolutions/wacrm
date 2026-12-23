import type { SupabaseClient } from '@supabase/supabase-js'
import {
  availableSlots,
  formatDay,
  formatSlot,
  freeTimesByDay,
  spreadSlots,
  type AppointmentSettings,
  type Slot,
} from './slots'
import { loadAppointmentSettings, loadBusyRanges, loadRecentlyCancelled, loadUpcomingForContact, type CancelledAppointment, type UpcomingAppointment } from './store'

export interface BookingContext {
  settings: AppointmentSettings
  /** Every slot bookable right now; what a proposed booking is checked against. */
  slots: Slot[]
  /** When this was worked out, so the model knows what "tomorrow" means. */
  now: Date
  /** The contact's next booking, when they already have one. */
  upcoming: UpcomingAppointment | null
  /** A booking of theirs that was cancelled lately, so an old "cancel it" isn't acted on twice. */
  cancelled?: CancelledAppointment | null
}

/** Booking context for a conversation, or null when the account has booking switched off. */
export async function loadBookingContext(
  db: SupabaseClient,
  accountId: string,
  contactId: string | null,
  now: Date = new Date(),
): Promise<BookingContext | null> {
  const settings = await loadAppointmentSettings(db, accountId)
  if (!settings.enabled) return null
  const horizon = new Date(now.getTime() + (settings.maxDaysAhead + 1) * 24 * 3_600_000)
  const busy = await loadBusyRanges(db, accountId, now, horizon)
  const slots = availableSlots(settings, busy, now)
  const cancelled = contactId ? await loadRecentlyCancelled(db, accountId, contactId, now) : null
  const upcoming = contactId ? await loadUpcomingForContact(db, accountId, contactId, now) : null
  return { settings, slots, now, upcoming, cancelled }
}

function cancelledLine(c: CancelledAppointment, zone: string): string {
  return `Their booking for ${c.service || 'an appointment'} on ${formatSlot(c.startsAt, zone)} is ALREADY CANCELLED in the system. Any request to cancel it is done: do not hand over for it. Answer what they are asking now.`
}

/** Days whose free times are written out one by one. */
const SPELLED_OUT_DAYS = 7

/** What the model is told about booking: only times that really are free, and the rules. */
export function renderBookingPrompt(ctx: BookingContext, hasContact: boolean): string {
  const lines = ['Appointments. You can book the customer into a free time.']
  if (ctx.upcoming) {
    lines.push(
      `This customer already has a booking: ${ctx.upcoming.service || 'appointment'} on ${formatSlot(ctx.upcoming.startsAt, ctx.settings.timezone)}. Do not book another one.`,
      'If they ask for that same day and time again, or ask whether it is booked, it is done: confirm the booking in "reply" and do not hand over. Answer any other question as usual, prices included.',
      'Hand over only if their newest message asks to cancel it or move it to a different day or time.',
    )
    if (ctx.cancelled) lines.push(cancelledLine(ctx.cancelled, ctx.settings.timezone))
    return lines.join('\n')
  }
  if (!hasContact) {
    lines.push('You can only book once you have the customer\'s phone number, so ask for it first.')
    return lines.join('\n')
  }
  if (ctx.slots.length === 0) {
    lines.push(
      'There are no free times right now. Say so honestly, say the team will confirm a time, and hand over to a person. Never promise a time.',
    )
    return lines.join('\n')
  }
  const zone = ctx.settings.timezone
  lines.push(
    `Today is ${formatDay(ctx.now, zone)} (business time zone ${zone}). This is the COMPLETE list of free start times, in 24-hour time:`,
    ...freeTimesByDay(ctx.slots, zone, ctx.settings.slotMinutes, SPELLED_OUT_DAYS).map((d) => `- ${d}`),
    'How to use it: every listed time, and every start time inside a range, is free; anything else is not. Before you say a time is not available, check its day on the list.',
    'The list is live and overrides the chat: if an earlier message here said a time was not available or offered other times, that is out of date. Go by the list.',
    ...(hasContact
      ? ['This customer has NO upcoming booking. If this chat mentions one, it was already cancelled or is over, so there is nothing to cancel: just book the new time. Never hand over to cancel or change a booking they do not have.']
      : []),
    ...(ctx.cancelled
      ? [cancelledLine(ctx.cancelled, zone)]
      : []),
    'If the customer names a day and a time that is free, do not offer other times: book it once you know the service. If that time is not free, offer the two or three free times closest to it, the same day first.',
    'If they name only a day, or say any time is fine, offer two or three times on that day, spread over morning, afternoon and evening. If they have not said when, ask which day and time suits them, or offer a few varied times.',
    'To book, use the book_appointment action with the slot written as the date and 24-hour start time, for example "2026-12-24 17:00", and in "reply" confirm the same day and time in plain words (such as 5:00 pm). Do not book until they have chosen a time and you know the service. Never say it is booked unless you include the action.',
  )
  return lines.join('\n')
}

/** Message used when the chosen time was taken in the moment between asking and booking. */
export function bookingTakenReply(ctx: BookingContext): string {
  const options = spreadSlots(ctx.slots, ctx.settings.timezone, 2, 2).slice(0, 3)
  if (options.length === 0) {
    return 'Sorry, that time was just taken and I have no other free times right now. Our team will get back to you shortly with a time that works.'
  }
  const list = options.map((s) => formatSlot(s.startsAt, ctx.settings.timezone)).join(', ')
  return `Sorry, that time was just taken. These are still free: ${list}. Which one suits you?`
}
