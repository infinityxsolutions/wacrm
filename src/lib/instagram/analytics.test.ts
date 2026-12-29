import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { getInstagramAnalytics } from './analytics'
import { fakeDb, type Row } from './fake-db.test-util'
import { leadDestinationValid } from './lead-destination'
import { dealStatusFor, isLeadStatus, parseLeadUpdate } from './lead-status'

const NOW = new Date('2026-12-01T10:00:00Z')
const day = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString()
const A = 'A'

const seed = (): Record<string, Row[]> => ({
  instagram_conversations: [
    { id: 'c1', account_id: A, created_at: day(2), last_message_at: day(1) },
    { id: 'c2', account_id: A, created_at: day(3), last_message_at: day(3) },
    { id: 'c3', account_id: A, created_at: day(90), last_message_at: day(80) }, // outside the 30 days
    { id: 'x', account_id: 'OTHER', created_at: day(1), last_message_at: day(1) },
  ],
  instagram_messages: [
    { account_id: A, direction: 'in', source: 'user', content: 'price?', created_at: day(1) },
    { account_id: A, direction: 'in', source: 'user', content: '💬 Comment: link', created_at: day(2) },
    { account_id: A, direction: 'out', source: 'automation', content: 'Rs 499', created_at: day(1) },
    { account_id: A, direction: 'out', source: 'inbox', content: 'manual', created_at: day(1) },
    { account_id: A, direction: 'out', source: 'ai', content: 'ai reply', created_at: day(1) },
    { account_id: A, direction: 'in', source: 'user', content: 'old', created_at: day(60) },
    { account_id: 'OTHER', direction: 'in', source: 'user', content: 'other tenant', created_at: day(1) },
  ],
  instagram_leads: [
    { account_id: A, status: 'new', automation_id: 'r1', captured_at: day(1) },
    { account_id: A, status: 'booked', automation_id: 'r1', captured_at: day(2) },
    { account_id: A, status: 'won', automation_id: 'r2', captured_at: day(2) },
    { account_id: A, status: 'lost', automation_id: null, captured_at: day(3) },
    { account_id: A, status: 'won', automation_id: 'r1', captured_at: day(100) }, // outside the window
    { account_id: 'OTHER', status: 'won', automation_id: 'r1', captured_at: day(1) },
  ],
  instagram_automations: [
    { id: 'r1', account_id: A, name: 'Price DM', hit_count: 12 },
    { id: 'r2', account_id: A, name: 'Story', hit_count: 30 },
    { id: 'r3', account_id: 'OTHER', name: 'Not mine', hit_count: 99 },
  ],
})

describe('getInstagramAnalytics', () => {
  it('counts only this business and period, and builds the funnel', async () => {
    const r = await getInstagramAnalytics(fakeDb(seed()).db, A, 30, NOW)
    expect(r).toMatchObject({
      days: 30,
      engaged: 2,
      newConversations: 2,
      inboundMessages: 2,
      commentsHandled: 1,
      automatedReplies: 1,
      aiReplies: 1,
      leads: { total: 4, new: 1, booked: 1, won: 1, lost: 1, contacted: 0 },
      funnel: { engaged: 2, leads: 4, booked: 2, won: 1 },
    })
    expect(r.rates).toEqual({ leadRate: 200, winRate: 25 })
  })

  it('ranks automations by use with the leads each produced', async () => {
    const r = await getInstagramAnalytics(fakeDb(seed()).db, A, 30, NOW)
    expect(r.topAutomations).toEqual([
      { id: 'r2', name: 'Story', hits: 30, leads: 1 },
      { id: 'r1', name: 'Price DM', hits: 12, leads: 2 },
    ])
  })

  it('handles an empty business and clamps the period', async () => {
    const r = await getInstagramAnalytics(fakeDb().db, A, 9999, NOW)
    expect(r.days).toBe(365)
    expect(r.rates).toEqual({ leadRate: 0, winRate: 0 })
    expect(r.leads.total).toBe(0)
  })

  it('throws on database errors', async () => {
    // Every filter returns the same query, so all the counts start and fail together, as on a real outage.
    const query: Record<string, unknown> = {}
    for (const method of ['select', 'eq', 'gte', 'like', 'order', 'limit']) query[method] = () => query
    query.then = (resolve: (v: unknown) => void) => resolve({ count: null, data: null, error: new Error('boom') })
    await expect(getInstagramAnalytics({ from: () => query } as never, A, 30, NOW)).rejects.toThrow('boom')
  })
})

describe('lead status helpers', () => {
  it('maps lead status to deal status', () => {
    expect([dealStatusFor('new'), dealStatusFor('booked'), dealStatusFor('won'), dealStatusFor('lost')]).toEqual(['open', 'open', 'won', 'lost'])
    expect(isLeadStatus('won')).toBe(true)
    expect(isLeadStatus('maybe')).toBe(false)
  })
  it('validates updates', () => {
    expect(parseLeadUpdate({ status: 'booked' })).toEqual({ ok: true, value: { status: 'booked' } })
    expect(parseLeadUpdate({ notes: '  called ' })).toEqual({ ok: true, value: { notes: 'called' } })
    expect(parseLeadUpdate({ notes: '' })).toEqual({ ok: true, value: { notes: null } })
    expect(parseLeadUpdate({ status: 'nope' })).toEqual({ ok: false })
    expect(parseLeadUpdate({})).toEqual({ ok: false })
    expect(parseLeadUpdate({ notes: 5 })).toEqual({ ok: false })
  })
})

describe('leadDestinationValid', () => {
  const P = randomUUID(), S = randomUUID(), T = randomUUID()
  const world = () => fakeDb({
    pipelines: [{ id: P, account_id: A }, { id: 'PX', account_id: 'OTHER' }],
    pipeline_stages: [{ id: S, pipeline_id: P }],
    tags: [{ id: T, account_id: A }],
  }).db
  it('accepts the business\'s own pipeline, stage and tag', async () => {
    expect(await leadDestinationValid(world(), A, { lead_pipeline_id: P, lead_stage_id: S, lead_tag_id: T })).toBe(true)
    expect(await leadDestinationValid(world(), A, { lead_pipeline_id: null, lead_stage_id: null, lead_tag_id: null })).toBe(true)
  })
  it('rejects another business\'s ids and a stage from a different pipeline', async () => {
    expect(await leadDestinationValid(world(), A, { lead_pipeline_id: 'PX', lead_stage_id: S, lead_tag_id: null })).toBe(false)
    expect(await leadDestinationValid(world(), A, { lead_pipeline_id: P, lead_stage_id: randomUUID(), lead_tag_id: null })).toBe(false)
    expect(await leadDestinationValid(world(), A, { lead_pipeline_id: null, lead_stage_id: null, lead_tag_id: randomUUID() })).toBe(false)
  })
})
