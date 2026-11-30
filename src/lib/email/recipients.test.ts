import { describe, expect, it } from 'vitest'
import { fakeDb } from './fake-db.test-util'
import { getCampaignRecipients } from './recipients'

const rows = (n: number, status = 'delivered', campaign = 'camp1', account = 'A') =>
  Array.from({ length: n }, (_, i) => ({
    id: `${campaign}-${status}-${i}`, account_id: account, campaign_id: campaign, email: `u${i}@x.in`,
    status, error: status === 'failed' ? 'Sender not valid' : null, updated_at: '2026-11-30T00:00:00Z',
  }))

const seed = () => ({
  email_recipients: [...rows(3, 'delivered'), ...rows(2, 'failed'), ...rows(1, 'bounced'), ...rows(4, 'sent', 'other'), ...rows(2, 'sent', 'camp1', 'B')],
})

describe('getCampaignRecipients', () => {
  it('counts by status for this campaign and account only', async () => {
    const r = await getCampaignRecipients(fakeDb(seed()).db, 'A', 'camp1')
    expect(r.counts).toMatchObject({ delivered: 3, failed: 2, bounced: 1, sent: 0, opened: 0 })
    expect(r.total).toBe(6)
    expect(r.rows).toHaveLength(6)
    expect(r.hasMore).toBe(false)
  })

  it('returns failure reasons and filters by status', async () => {
    const r = await getCampaignRecipients(fakeDb(seed()).db, 'A', 'camp1', { status: 'failed' })
    expect(r.rows.map((x) => x.error)).toEqual(['Sender not valid', 'Sender not valid'])
  })

  it('pages and ignores an unknown status filter', async () => {
    const db = fakeDb({ email_recipients: rows(5) }).db
    const first = await getCampaignRecipients(db, 'A', 'camp1', { limit: 2 })
    expect(first.rows).toHaveLength(2)
    expect(first.hasMore).toBe(true)
    const last = await getCampaignRecipients(db, 'A', 'camp1', { limit: 2, offset: 4, status: 'bogus' })
    expect(last.rows).toHaveLength(1)
    expect(last.hasMore).toBe(false)
  })

  it('throws on database errors', async () => {
    await expect(getCampaignRecipients(fakeDb(seed(), 'email_recipients.select').db, 'A', 'camp1')).rejects.toBeDefined()
  })
})
