import type { SupabaseClient } from '@supabase/supabase-js'
import {
  availableSlots,
  formatSlot,
  slotId,
  spreadSlots,
  type AppointmentSettings,
  type Slot,
} from './slots'
import { loadAppointmentSettings, loadBusyRanges, loadUpcomingForContact, type UpcomingAppointment } from './store'

export interface BookingContext {
  settings: AppointmentSettings
  /** Every slot bookable right now; what a proposed booking is checked against. */
  slots: Slot[]
  /** The handful shown to the customer. */
  offered: Slot[]
  /** The contact's next booking, when they already have one. */
  upcoming: UpcomingAppointment | null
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
  const upcoming = contactId ? await loadUpcomingForContact(db, accountId, contactId, now) : null
  return { settings, slots, offered: spreadSlots(slots, settings.timezone), upcoming }
}

/** What the model is told about booking: only times that really are free, and the rules. */
export function renderBookingPrompt(ctx: BookingContext, hasContact: boolean): string {
  const lines = ['Appointments. You can book the customer into a free time.']
  if (ctx.upcoming) {
    lines.push(
      `This customer already has a booking: ${ctx.upcoming.service || 'appointment'} on ${formatSlot(ctx.upcoming.startsAt, ctx.settings.timezone)}. Do not book another one; if they want to change it, hand over to a person.`,
    )
    return lines.join('\n')
  }
  if (!hasContact) {
    lines.push('You can only book once you have the customer\'s phone number, so ask for it first.')
    return lines.join('\n')
  }
  if (ctx.offered.length === 0) {
    lines.push(
      'There are no free times right now. Say so honestly, say the team will confirm a time, and hand over to a person. Never promise a time.',
    )
    return lines.join('\n')
  }
  lines.push(
    `Free times (business time zone ${ctx.settings.timezone}). Each time shows the text to say to the customer, then its id in brackets:`,
    ...ctx.offered.map((s) => `- ${formatSlot(s.startsAt, ctx.settings.timezone)} [${slotId(s.startsAt)}]`),
    'Rules: offer two or three of these times, never one you made up. When the customer picks one, book it with the book_appointment action using that id, and in "reply" confirm the day and time in plain words. Do not book until they have chosen a time and you know the service. Never say it is booked unless you include the action.',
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
