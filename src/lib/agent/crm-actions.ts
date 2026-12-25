import type { SupabaseClient } from '@supabase/supabase-js'
import { addContactTagIfAbsent } from '@/lib/contacts/tag-write'
import type { MenuStage, MenuTag } from './menu'
import type { QualField } from './qualification'
import { recordQualification } from './qualification-store'
import { bookAppointment } from '@/lib/appointments/store'
import { formatSlot, type Slot } from '@/lib/appointments/slots'
import { notifyOwners } from '@/lib/owner-alerts/send'

// ============================================================
// The CRM changes the AI may make. Each one takes an item that already came
// from the owner's menu, re-checks it against the business, and reports what
// happened as plain text for the action log. Nothing here throws.
// ============================================================

export interface CrmActionResult {
  ok: boolean
  /** One line for the owner's action log. */
  detail: string
}

/** Put a tag from the menu on a contact (once). */
export async function tagContact(
  db: SupabaseClient,
  args: { accountId: string; contactId: string | null; tag: MenuTag },
): Promise<CrmActionResult> {
  if (!args.contactId) return { ok: false, detail: `${args.tag.name}: no CRM contact yet (needs a phone number first)` }
  try {
    const added = await addContactTagIfAbsent(db, { accountId: args.accountId, contactId: args.contactId, tagId: args.tag.id })
    return { ok: true, detail: added ? args.tag.name : `${args.tag.name} (already tagged)` }
  } catch (err) {
    console.error('[agent] tagging failed:', err instanceof Error ? err.message : err)
    return { ok: false, detail: `${args.tag.name}: could not tag` }
  }
}

/**
 * Move an open deal to a stage from the menu. The stage must be in the deal's
 * own pipeline, and a deal that is already won or lost is never reopened.
 */
export async function moveDeal(
  db: SupabaseClient,
  args: { accountId: string; dealId: string | null; stage: MenuStage },
): Promise<CrmActionResult> {
  if (!args.dealId) return { ok: false, detail: `${args.stage.name}: no deal for this chat yet` }
  try {
    const { data: deal } = await db
      .from('deals')
      .select('id, pipeline_id, stage_id, status')
      .eq('id', args.dealId)
      .eq('account_id', args.accountId)
      .maybeSingle()
    const d = deal as { id: string; pipeline_id: string; stage_id: string; status: string } | null
    if (!d) return { ok: false, detail: `${args.stage.name}: deal not found` }
    if (d.status !== 'open') return { ok: false, detail: `${args.stage.name}: deal is already ${d.status}` }
    if (d.pipeline_id !== args.stage.pipelineId) return { ok: false, detail: `${args.stage.name}: not a stage of this deal's pipeline` }
    if (d.stage_id === args.stage.id) return { ok: true, detail: `${args.stage.name} (already there)` }

    const { error } = await db
      .from('deals')
      .update({ stage_id: args.stage.id })
      .eq('id', d.id)
      .eq('account_id', args.accountId)
    if (error) throw error
    return { ok: true, detail: args.stage.name }
  } catch (err) {
    console.error('[agent] moving a deal failed:', err instanceof Error ? err.message : err)
    return { ok: false, detail: `${args.stage.name}: could not move the deal` }
  }
}

/** Save a validated qualification answer for the contact and report the new score. */
export async function saveAnswer(
  db: SupabaseClient,
  args: { accountId: string; contactId: string | null; fields: readonly QualField[]; field: QualField; value: string },
): Promise<CrmActionResult> {
  if (!args.contactId) return { ok: false, detail: `${args.field.label}: no CRM contact yet (needs a phone number first)` }
  const r = await recordQualification(db, { accountId: args.accountId, contactId: args.contactId, fields: args.fields, key: args.field.key, value: args.value })
  if (!r.ok || !r.result) return { ok: false, detail: `${args.field.label}: could not save` }
  return { ok: true, detail: `${args.field.label}: ${args.value} (score ${r.result.score}, ${r.result.status})` }
}

/** Record that the customer said they want to book. */
export async function markReadyToBook(
  db: SupabaseClient,
  args: { accountId: string; contactId: string | null; fields: readonly QualField[] },
): Promise<CrmActionResult> {
  if (!args.contactId) return { ok: false, detail: 'ready to book: no CRM contact yet (needs a phone number first)' }
  const r = await recordQualification(db, { accountId: args.accountId, contactId: args.contactId, fields: args.fields, ready: true })
  if (!r.ok || !r.result) return { ok: false, detail: 'ready to book: could not save' }
  return { ok: true, detail: `wants to book (score ${r.result.score}, ${r.result.status})` }
}

/** Book the customer into a validated free slot. A taken slot is reported, never overbooked. */
export async function bookSlot(
  db: SupabaseClient,
  args: {
    accountId: string
    contactId: string | null
    slot: Slot
    service: string
    capacity: number
    channel: string
    timezone: string
  },
): Promise<CrmActionResult & { taken?: boolean }> {
  if (!args.contactId) return { ok: false, detail: 'booking: no CRM contact yet (needs a phone number first)' }
  const r = await bookAppointment(db, {
    accountId: args.accountId,
    contactId: args.contactId,
    service: args.service,
    startsAt: args.slot.startsAt,
    endsAt: args.slot.endsAt,
    capacity: args.capacity,
    source: 'ai',
    channel: args.channel,
  })
  const when = formatSlot(args.slot.startsAt, args.timezone)
  if (r.ok) {
    // WhatsApp alert to the business's owners about the new booking. Never throws.
    await notifyOwners(db, args.accountId, {
      event: 'booking',
      contactId: args.contactId,
      appointmentId: r.id,
      service: args.service,
      startsAt: args.slot.startsAt,
      timezone: args.timezone,
    })
    return { ok: true, detail: `booked ${args.service || 'appointment'} for ${when}` }
  }
  if (r.reason === 'taken') return { ok: false, taken: true, detail: `booking: ${when} was already taken` }
  return { ok: false, detail: `booking: could not save ${when}` }
}
