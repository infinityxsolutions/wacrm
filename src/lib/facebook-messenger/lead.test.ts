import { describe, expect, it } from 'vitest'
import { fakeDb } from '@/lib/instagram/fake-db.test-util'
import { captureMessengerLead } from './lead'

const A = 'acct-a'

function seed(dest = true) {
  return {
    accounts: [{ id: A, owner_user_id: 'owner-a', default_currency: 'INR' }],
    pipelines: [{ id: 'pipe-a', account_id: A }],
    pipeline_stages: [{ id: 'stage-new', pipeline_id: 'pipe-a' }],
    facebook_leads_config: [{ account_id: A, lead_pipeline_id: dest ? 'pipe-a' : null, lead_stage_id: dest ? 'stage-new' : null }],
    messenger_conversations: [{ id: 'conv-1', account_id: A, contact_id: null, sender_name: null }],
    contacts: [] as Record<string, unknown>[],
    deals: [] as Record<string, unknown>[],
  }
}

describe('captureMessengerLead', () => {
  it('turns a chat with a phone number into a contact, links it and opens a deal', async () => {
    const f = fakeDb(seed())
    const r = await captureMessengerLead(f.db, { accountId: A, conversationId: 'conv-1', text: 'my number is 98765 43210' })
    expect(r?.createdContact).toBe(true)
    expect(f.tables.contacts[0]).toMatchObject({ account_id: A, user_id: 'owner-a', phone: '+919876543210', source: 'facebook_messenger', name: 'Messenger lead' })
    expect(f.tables.messenger_conversations[0].contact_id).toBe(r?.contactId)
    expect(f.tables.deals[0]).toMatchObject({ stage_id: 'stage-new', contact_id: r?.contactId })
  })

  it('does nothing without a phone number', async () => {
    const f = fakeDb(seed())
    expect(await captureMessengerLead(f.db, { accountId: A, conversationId: 'conv-1', text: 'how much is a cleaning?' })).toBeNull()
    expect(f.tables.contacts).toHaveLength(0)
  })

  it('does nothing once the chat is already a contact', async () => {
    const s = seed()
    s.messenger_conversations[0].contact_id = 'c-existing' as never
    const f = fakeDb(s)
    expect(await captureMessengerLead(f.db, { accountId: A, conversationId: 'conv-1', text: '9876543210' })).toBeNull()
    expect(f.tables.contacts).toHaveLength(0)
  })

  it('still saves the contact when no pipeline stage is chosen', async () => {
    const f = fakeDb(seed(false))
    const r = await captureMessengerLead(f.db, { accountId: A, conversationId: 'conv-1', text: '9876543210' })
    expect(r?.dealId).toBeNull()
    expect(f.tables.contacts).toHaveLength(1)
    expect(f.tables.deals).toHaveLength(0)
  })

  it('ignores a chat from another business', async () => {
    const f = fakeDb(seed())
    expect(await captureMessengerLead(f.db, { accountId: 'acct-other', conversationId: 'conv-1', text: '9876543210' })).toBeNull()
  })
})
