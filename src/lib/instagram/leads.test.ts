import crypto from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { fakeDb, UNIQUE, type Row } from './fake-db.test-util'
import { captureLead, resolveOwnerUserId, type LeadRule } from './leads'

const id = () => crypto.randomUUID()
const A = id(), U = id(), TAG = id(), PIPE = id(), STAGE = id(), CONVO = id(), CONN = id()

const rule: LeadRule = { id: id(), trigger_source: 'comment', lead_pipeline_id: PIPE, lead_stage_id: STAGE, lead_tag_id: TAG }
const input = (over: Record<string, unknown> = {}) => ({
  accountId: A, connectionId: CONN, ownerUserId: U, conversationId: CONVO, username: 'rahul_verma',
  phone: '919876543210', rule, source: 'comment' as const, ...over,
})
const seed = (extra: Record<string, Row[]> = {}) => ({
  accounts: [{ id: A, default_currency: 'INR' }],
  tags: [{ id: TAG, account_id: A }],
  ...extra,
})

describe('captureLead', () => {
  it('creates the contact, tags it, opens a deal and records the lead', async () => {
    const f = fakeDb(seed(), UNIQUE)
    const r = await captureLead(f.db, input())
    expect(r.createdContact).toBe(true)
    expect(f.tables.contacts![0]).toMatchObject({ account_id: A, user_id: U, phone: '+919876543210', name: 'rahul verma' })
    expect(f.tables.contact_tags![0]).toMatchObject({ contact_id: r.contactId, tag_id: TAG })
    expect(f.tables.deals![0]).toMatchObject({ account_id: A, pipeline_id: PIPE, stage_id: STAGE, contact_id: r.contactId, currency: 'INR', status: 'open', title: 'Instagram lead: @rahul_verma' })
    expect(f.tables.instagram_leads![0]).toMatchObject({ conversation_id: CONVO, phone: '919876543210', source: 'comment', contact_id: r.contactId, deal_id: r.dealId })
  })

  it('reuses an existing CRM contact with the same number', async () => {
    const existing = id()
    const f = fakeDb(seed({ contacts: [{ id: existing, account_id: A, phone: '+919876543210', phone_normalized: '919876543210' }] }), UNIQUE)
    const r = await captureLead(f.db, input())
    expect(r.createdContact).toBe(false)
    expect(r.contactId).toBe(existing)
    expect(f.tables.contacts).toHaveLength(1)
  })

  it('saves the lead even when there is no pipeline or tag, and without an owner', async () => {
    const f = fakeDb(seed(), UNIQUE)
    const r = await captureLead(f.db, input({ rule: null, ownerUserId: null }))
    expect(r.contactId).toBeNull()
    expect(f.tables.instagram_leads).toHaveLength(1)
    expect(f.tables.deals ?? []).toHaveLength(0)
  })

  it('updates the same lead instead of creating a second one for a conversation', async () => {
    const f = fakeDb(seed(), UNIQUE)
    const first = await captureLead(f.db, input())
    const again = await captureLead(f.db, input({ phone: '919811111111' }))
    expect(again.leadId).toBe(first.leadId)
    expect(f.tables.instagram_leads).toHaveLength(1)
    expect(f.tables.instagram_leads![0]!.phone).toBe('919811111111')
  })

  it('never loses the lead when tagging or the deal fails', async () => {
    const f = fakeDb({ accounts: [{ id: A, default_currency: 'INR' }] }, UNIQUE) // tag does not exist
    const r = await captureLead(f.db, input())
    expect(r.leadId).toBeTruthy()
    expect(f.tables.contact_tags ?? []).toHaveLength(0)
  })
})

describe('resolveOwnerUserId', () => {
  it('prefers the connecting user, else the business owner', async () => {
    expect(await resolveOwnerUserId(fakeDb().db, A, U)).toBe(U)
    const f = fakeDb({ profiles: [{ account_id: A, role: 'owner', user_id: 'OWNER' }, { account_id: A, role: 'agent', user_id: 'AGENT' }] })
    expect(await resolveOwnerUserId(f.db, A, null)).toBe('OWNER')
    expect(await resolveOwnerUserId(fakeDb().db, A, null)).toBeNull()
  })
})
