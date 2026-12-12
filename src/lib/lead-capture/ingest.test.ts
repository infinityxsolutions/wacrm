import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { CaptureLead } from './input'

const mocks = vi.hoisted(() => ({ existing: null as { id: string } | null }))
vi.mock('@/lib/contacts/dedupe', async (orig) => {
  const actual = await orig<typeof import('@/lib/contacts/dedupe')>()
  return { ...actual, findExistingContact: vi.fn(async () => mocks.existing) }
})

import { ingestLead } from './ingest'

interface Calls {
  captures: Record<string, unknown>[]
  contacts: Record<string, unknown>[]
  captureUpdates: { id: unknown; patch: Record<string, unknown> }[]
}

/** Just enough of the Supabase client for the three tables the ingest step touches. */
function stubDb(opts: { captureError?: { code: string; message: string }; contactError?: { code: string; message: string } } = {}) {
  const calls: Calls = { captures: [], contacts: [], captureUpdates: [] }
  const db = {
    from(table: string) {
      return {
        insert(row: Record<string, unknown>) {
          const result =
            table === 'lead_captures'
              ? (calls.captures.push(row), opts.captureError ? { data: null, error: opts.captureError } : { data: { id: 'cap-1' }, error: null })
              : (calls.contacts.push(row), opts.contactError ? { data: null, error: opts.contactError } : { data: { id: 'contact-1' }, error: null })
          return { select: () => ({ single: async () => result }) }
        },
        update(patch: Record<string, unknown>) {
          return { eq: async (_c: string, id: unknown) => (calls.captureUpdates.push({ id, patch }), { error: null }) }
        },
        select() {
          return { eq: () => ({ single: async () => ({ data: { owner_user_id: 'owner-1' }, error: null }) }) }
        },
      }
    },
  } as unknown as SupabaseClient
  return { db, calls }
}

const lead = (over: Partial<CaptureLead> = {}): CaptureLead => ({
  channel: 'website',
  externalId: null,
  name: 'Asha Rao',
  phoneRaw: '98765 43210',
  email: 'asha@example.com',
  campaign: 'festival',
  service: 'Ceramic coating',
  details: { message: 'hi' },
  isTest: false,
  ...over,
})

function setup(dbOpts?: Parameters<typeof stubDb>[0]) {
  const { db, calls } = stubDb(dbOpts)
  const onNewContact = vi.fn(async () => {})
  const onLead = vi.fn(async () => {})
  return { calls, onNewContact, onLead, deps: { db, accountId: 'acc-1', defaultCountryCode: '91', onNewContact, onLead } }
}

beforeEach(() => {
  mocks.existing = null
})

describe('ingestLead', () => {
  it('records the lead, creates the contact, runs automations and the first message', async () => {
    const { deps, calls, onNewContact, onLead } = setup()
    const r = await ingestLead(deps, lead())
    expect(r).toEqual({ status: 'created', contactId: 'contact-1' })
    expect(calls.captures[0]).toMatchObject({ account_id: 'acc-1', channel: 'website', phone: '+919876543210', campaign: 'festival', is_test: false })
    expect(calls.contacts[0]).toMatchObject({ account_id: 'acc-1', user_id: 'owner-1', name: 'Asha Rao', phone: '+919876543210', email: 'asha@example.com', source: 'website' })
    expect(calls.captureUpdates).toEqual([{ id: 'cap-1', patch: { contact_id: 'contact-1' } }])
    expect(onNewContact).toHaveBeenCalledWith('contact-1')
    expect(onLead).toHaveBeenCalledWith('contact-1', 'Ceramic coating')
  })

  it('tags Google leads with their own source and a fallback name', async () => {
    const { deps, calls } = setup()
    await ingestLead(deps, lead({ channel: 'google', externalId: 'G1', name: null }))
    expect(calls.contacts[0]).toMatchObject({ source: 'google_lead_form', name: 'Google lead' })
    expect(calls.captures[0]).toMatchObject({ channel: 'google', external_id: 'G1' })
  })

  it('reuses a contact that already has the number: no new contact, no new-contact automations, still the first message', async () => {
    mocks.existing = { id: 'old-1' }
    const { deps, calls, onNewContact, onLead } = setup()
    const r = await ingestLead(deps, lead())
    expect(r).toEqual({ status: 'existing', contactId: 'old-1' })
    expect(calls.contacts).toHaveLength(0)
    expect(onNewContact).not.toHaveBeenCalled()
    expect(onLead).toHaveBeenCalledWith('old-1', 'Ceramic coating')
  })

  it('saves an enquiry that has no usable phone number, without a contact or a message', async () => {
    const { deps, calls, onLead } = setup()
    const r = await ingestLead(deps, lead({ phoneRaw: '12345' }))
    expect(r).toEqual({ status: 'no_phone', contactId: null })
    expect(calls.captures).toHaveLength(1)
    expect(calls.captures[0]).toMatchObject({ phone: '12345', email: 'asha@example.com' })
    expect(calls.contacts).toHaveLength(0)
    expect(onLead).not.toHaveBeenCalled()
  })

  it('saves an email-only enquiry', async () => {
    const { deps, calls } = setup()
    const r = await ingestLead(deps, lead({ phoneRaw: null }))
    expect(r.status).toBe('no_phone')
    expect(calls.captures[0]).toMatchObject({ phone: null, email: 'asha@example.com' })
  })

  it('records a Google test lead and creates nothing else', async () => {
    const { deps, calls, onLead } = setup()
    const r = await ingestLead(deps, lead({ channel: 'google', externalId: 'T1', isTest: true }))
    expect(r).toEqual({ status: 'test', contactId: null })
    expect(calls.captures[0]).toMatchObject({ is_test: true })
    expect(calls.contacts).toHaveLength(0)
    expect(onLead).not.toHaveBeenCalled()
  })

  it('stops at a retried Google lead', async () => {
    const { deps, calls, onLead } = setup({ captureError: { code: '23505', message: 'duplicate key value violates unique constraint' } })
    const r = await ingestLead(deps, lead({ channel: 'google', externalId: 'G1' }))
    expect(r).toEqual({ status: 'duplicate', contactId: null })
    expect(calls.contacts).toHaveLength(0)
    expect(onLead).not.toHaveBeenCalled()
  })

  it('surfaces a real database failure on the first write, so the sender can retry', async () => {
    const { deps } = setup({ captureError: { code: '08006', message: 'connection lost' } })
    await expect(ingestLead(deps, lead())).rejects.toMatchObject({ message: 'connection lost' })
  })

  it('keeps the saved enquiry when the contact cannot be created', async () => {
    const { deps, calls, onLead } = setup({ contactError: { code: 'P0001', message: 'contact limit reached' } })
    const r = await ingestLead(deps, lead())
    expect(r).toEqual({ status: 'no_contact', contactId: null })
    expect(calls.captures).toHaveLength(1)
    expect(onLead).not.toHaveBeenCalled()
  })

  it('does not lose the lead when the optional steps fail', async () => {
    const { deps, onNewContact, onLead } = setup()
    onNewContact.mockRejectedValueOnce(new Error('automation exploded'))
    onLead.mockRejectedValueOnce(new Error('meta down'))
    const r = await ingestLead(deps, lead())
    expect(r).toEqual({ status: 'created', contactId: 'contact-1' })
    expect(onLead).toHaveBeenCalledTimes(1)
  })
})
