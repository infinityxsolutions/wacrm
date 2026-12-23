import type { SupabaseClient } from '@supabase/supabase-js'
import { findExistingContact, isUniqueViolation } from '@/lib/contacts/dedupe'
import type { CaptureLead } from './input'
import { parseLeadPhone } from './phone'

export type IngestStatus =
  /** A new contact was created. */
  | 'created'
  /** The number already belonged to a contact in this account. */
  | 'existing'
  /** Google retried a lead we already have. */
  | 'duplicate'
  /** A test lead from Google's form builder: recorded, no contact. */
  | 'test'
  /** No usable phone number: the enquiry is saved, but there is nobody to message. */
  | 'no_phone'
  /** The enquiry is saved but the contact could not be created. */
  | 'no_contact'

export interface IngestResult {
  status: IngestStatus
  contactId: string | null
}

export interface IngestDeps {
  db: SupabaseClient
  accountId: string
  defaultCountryCode: string
  /** Fires the new-contact automations. Best effort. */
  onNewContact: (contactId: string) => Promise<unknown>
  /** Sends the instant first message. Best effort. */
  onLead: (contactId: string, service: string | null) => Promise<void>
}

const SOURCE: Record<CaptureLead['channel'], string> = { website: 'website', google: 'google_lead_form' }
const FALLBACK_NAME: Record<CaptureLead['channel'], string> = { website: 'Website lead', google: 'Google lead' }

/**
 * The one path every website and Google lead takes into the CRM.
 *
 * The enquiry is written down FIRST, before anything that can fail, so a lead is never lost to a
 * later error. Google's lead id is unique per account, so a retried delivery stops at that first
 * write. Then the phone number is turned into an international one, a contact is found or
 * created, and the optional steps (new-contact automations, the instant first message) run on
 * their own: a failure in one of them is logged and never undoes the lead.
 */
export async function ingestLead(deps: IngestDeps, lead: CaptureLead): Promise<IngestResult> {
  const { db, accountId } = deps
  const phone = parseLeadPhone(lead.phoneRaw, deps.defaultCountryCode)

  const { data: captured, error: captureErr } = await db
    .from('lead_captures')
    .insert({
      account_id: accountId,
      channel: lead.channel,
      external_id: lead.externalId,
      name: lead.name,
      phone: phone ?? lead.phoneRaw?.slice(0, 32) ?? null,
      email: lead.email,
      campaign: lead.campaign,
      details: lead.details,
      is_test: lead.isTest,
    })
    .select('id')
    .single()
  if (captureErr) {
    if (isUniqueViolation(captureErr)) return { status: 'duplicate', contactId: null }
    throw captureErr
  }
  const captureId = (captured as { id: string }).id

  if (lead.isTest) return { status: 'test', contactId: null }
  if (!phone) return { status: 'no_phone', contactId: null }

  let contactId: string | null = null
  let created = false
  try {
    const existing = await findExistingContact(db, accountId, phone)
    if (existing) {
      contactId = existing.id
    } else {
      const { data: account } = await db.from('accounts').select('owner_user_id').eq('id', accountId).single()
      const { data: row, error } = await db
        .from('contacts')
        .insert({
          account_id: accountId,
          user_id: (account as { owner_user_id?: string } | null)?.owner_user_id,
          name: lead.name ?? FALLBACK_NAME[lead.channel],
          phone,
          email: lead.email,
          source: SOURCE[lead.channel],
        })
        .select('id')
        .single()
      if (error && !isUniqueViolation(error)) throw error
      if (row) {
        contactId = (row as { id: string }).id
        created = true
      } else {
        // Lost a race with another delivery for the same number.
        contactId = (await findExistingContact(db, accountId, phone))?.id ?? null
      }
    }
  } catch (err) {
    console.error('[lead-capture] contact sync failed:', err instanceof Error ? err.message : err)
    return { status: 'no_contact', contactId: null }
  }
  if (!contactId) return { status: 'no_contact', contactId: null }

  await db.from('lead_captures').update({ contact_id: contactId }).eq('id', captureId)

  if (created) {
    try {
      await deps.onNewContact(contactId)
    } catch (err) {
      console.error('[lead-capture] new_contact_created dispatch failed:', err instanceof Error ? err.message : err)
    }
  }
  try {
    await deps.onLead(contactId, lead.service)
  } catch (err) {
    console.error('[lead-capture] first touch failed:', err instanceof Error ? err.message : err)
  }
  return { status: created ? 'created' : 'existing', contactId }
}
