import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

const mocks = vi.hoisted(() => ({
  enqueue: vi.fn(async (): Promise<string> => 'queued'),
  firstTouch: vi.fn(async () => ({ status: 'sent' })),
  notifyOwners: vi.fn(async () => undefined),
}))

vi.mock('./queue', () => ({ enqueueCallback: mocks.enqueue }))
vi.mock('@/lib/first-touch/first-touch', () => ({ sendFirstTouch: mocks.firstTouch }))
vi.mock('@/lib/first-touch/deps', () => ({ buildFirstTouchDeps: () => ({}) }))
vi.mock('@/lib/owner-alerts/send', () => ({ notifyOwners: mocks.notifyOwners }))

import { onNewLead } from './new-lead'

const db = {} as SupabaseClient
const lead = { accountId: 'acc-1', contactId: 'c1', source: 'website', service: 'ceramic coating' }

beforeEach(() => {
  mocks.enqueue.mockReset().mockResolvedValue('queued')
  mocks.firstTouch.mockClear()
  mocks.notifyOwners.mockClear()
})

describe('onNewLead', () => {
  it('queues a call-back and does not also send the plain welcome', async () => {
    await onNewLead(db, lead)
    expect(mocks.enqueue).toHaveBeenCalledWith(db, { accountId: 'acc-1', contactId: 'c1', source: 'website', service: 'ceramic coating' })
    expect(mocks.firstTouch).not.toHaveBeenCalled()
  })
  it.each(['off', 'source_off', 'duplicate', 'failed'])('falls back to the instant welcome when the call-back is %s', async (result) => {
    mocks.enqueue.mockResolvedValue(result)
    await onNewLead(db, lead)
    expect(mocks.firstTouch).toHaveBeenCalledTimes(1)
    expect(mocks.firstTouch.mock.calls[0] as unknown[]).toEqual([{}, { accountId: 'acc-1', contactId: 'c1', source: 'website', service: 'ceramic coating' }])
  })
  it('still sends the welcome when queueing throws', async () => {
    mocks.enqueue.mockRejectedValue(new Error('db down'))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await onNewLead(db, lead)
    expect(mocks.firstTouch).toHaveBeenCalledTimes(1)
    spy.mockRestore()
  })
  it("alerts the business's owners about every new lead", async () => {
    await onNewLead(db, lead)
    expect(mocks.notifyOwners).toHaveBeenCalledWith(db, 'acc-1', {
      event: 'new_lead',
      contactId: 'c1',
      source: 'website',
      askedAbout: 'ceramic coating',
    })
  })
  it('passes no service as null to the welcome', async () => {
    mocks.enqueue.mockResolvedValue('off')
    await onNewLead(db, { accountId: 'acc-1', contactId: 'c1', source: 'instagram' })
    expect((mocks.firstTouch.mock.calls[0] as unknown[])[1]).toMatchObject({ service: null })
  })
})
