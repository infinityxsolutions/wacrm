import { describe, expect, it } from 'vitest'
import { fakeDb } from '@/lib/instagram/fake-db.test-util'
import { findOpenDealId, openLeadDeal } from './lead-deal'

const A = 'acct-a'
const B = 'acct-b'

function seed() {
  return {
    accounts: [
      { id: A, owner_user_id: 'owner-a', default_currency: 'INR' },
      { id: B, owner_user_id: 'owner-b', default_currency: 'USD' },
    ],
    pipelines: [{ id: 'pipe-a', account_id: A }, { id: 'pipe-b', account_id: B }],
    pipeline_stages: [{ id: 'stage-a', pipeline_id: 'pipe-a' }, { id: 'stage-b', pipeline_id: 'pipe-b' }],
    deals: [] as Record<string, unknown>[],
  }
}

describe('openLeadDeal', () => {
  it('opens a deal in the chosen stage, owned by the account owner', async () => {
    const f = fakeDb(seed())
    const r = await openLeadDeal(f.db, { accountId: A, contactId: 'c1', pipelineId: 'pipe-a', stageId: 'stage-a', title: 'Lead ad: Ravi' })
    expect(r?.created).toBe(true)
    expect(f.tables.deals).toHaveLength(1)
    expect(f.tables.deals[0]).toMatchObject({ account_id: A, user_id: 'owner-a', pipeline_id: 'pipe-a', stage_id: 'stage-a', contact_id: 'c1', currency: 'INR', status: 'open' })
  })

  it('reuses the contact’s open deal instead of opening a second', async () => {
    const s = seed()
    s.deals.push({ id: 'd-old', account_id: A, contact_id: 'c1', status: 'open' })
    const f = fakeDb(s)
    const r = await openLeadDeal(f.db, { accountId: A, contactId: 'c1', pipelineId: 'pipe-a', stageId: 'stage-a', title: 'x' })
    expect(r).toEqual({ dealId: 'd-old', created: false })
    expect(f.tables.deals).toHaveLength(1)
  })

  it('opens a new deal when the old one is closed', async () => {
    const s = seed()
    s.deals.push({ id: 'd-won', account_id: A, contact_id: 'c1', status: 'won' })
    const f = fakeDb(s)
    expect((await openLeadDeal(f.db, { accountId: A, contactId: 'c1', pipelineId: 'pipe-a', stageId: 'stage-a', title: 'x' }))?.created).toBe(true)
  })

  it('never uses another business’s pipeline or a stage from another pipeline', async () => {
    const f = fakeDb(seed())
    expect(await openLeadDeal(f.db, { accountId: A, contactId: 'c1', pipelineId: 'pipe-b', stageId: 'stage-b', title: 'x' })).toBeNull()
    expect(await openLeadDeal(f.db, { accountId: A, contactId: 'c1', pipelineId: 'pipe-a', stageId: 'stage-b', title: 'x' })).toBeNull()
    expect(f.tables.deals).toHaveLength(0)
  })

  it('does nothing when no stage is chosen', async () => {
    const f = fakeDb(seed())
    expect(await openLeadDeal(f.db, { accountId: A, contactId: 'c1', pipelineId: null, stageId: null, title: 'x' })).toBeNull()
  })
})

describe('findOpenDealId', () => {
  it('finds only an open deal in this business', async () => {
    const s = seed()
    s.deals.push({ id: 'd-b', account_id: B, contact_id: 'c1', status: 'open' }, { id: 'd-lost', account_id: A, contact_id: 'c1', status: 'lost' })
    const f = fakeDb(s)
    expect(await findOpenDealId(f.db, A, 'c1')).toBeNull()
    expect(await findOpenDealId(f.db, B, 'c1')).toBe('d-b')
  })
})
