import { expect, it, vi } from 'vitest'
import { scanNurtureCandidates } from './scan'

const NOW = Date.parse('2027-01-02T06:00:00Z')
const HOUR = 3_600_000
const ago = (h: number, now = NOW) => new Date(now - h * HOUR).toISOString()
const person = (id: string, channel: 'whatsapp' | 'instagram', silentHours: number, patch = {}) => ({
  id, account_id: 'A', channel, conversation_id: `v-${id}`, contact_id: null, stage: 'lead', last_inbound_at: ago(silentHours),
  last_nudge_at: null, nudges_sent: 0, engaged_since_last_nudge: false, refusal: null, refused_at: null, ...patch,
})

function setup(rows: unknown[], sent: boolean) {
  const order = vi.fn()
  const q: Record<string, unknown> = {
    insert: async () => ({}), update: () => ({ eq: async () => ({}) }), limit: async () => ({ data: rows, error: null }),
  }
  for (const k of ['select', 'eq', 'lt']) q[k] = () => q
  q.order = (...a: unknown[]) => (order(...a), q)
  const generateMessage = vi.fn(async () => 'hello')
  const isEnabled = vi.fn(async () => true)
  const run = (now: number) =>
    scanNurtureCandidates({
      db: { from: () => q } as never, now: () => new Date(now), isEnabled, outsideServiceWindow: async () => false, generateMessage, send: async () => sent,
    })
  return { run, order, generateMessage, isEnabled }
}

it('starts with the people who wrote last, and spends nothing on those whose time has not come', async () => {
  const s = setup([person('a1', 'whatsapp', 2), person('a2', 'whatsapp', 30)], true)
  expect(await s.run(NOW)).toEqual({ scanned: 2, sent: 1, skipped: 1, failed: 0 })
  expect(s.order).toHaveBeenCalledWith('last_inbound_at', { ascending: false })
  expect(s.isEnabled).toHaveBeenCalledTimes(1)
})

it('writes nothing for an Instagram chat that Meta has closed', async () => {
  const s = setup([person('b1', 'instagram', 8 * 24)], true)
  expect(await s.run(NOW)).toMatchObject({ sent: 0, skipped: 1 })
  expect(s.generateMessage).not.toHaveBeenCalled()
})

it('tries a refused message again a day later, not on the next run', async () => {
  const s = setup([person('c1', 'instagram', 30)], false)
  expect(await s.run(NOW)).toMatchObject({ failed: 1 })
  expect(await s.run(NOW + HOUR)).toMatchObject({ failed: 0, skipped: 1 })
  expect(s.generateMessage).toHaveBeenCalledTimes(1)
  expect(await s.run(NOW + 25 * HOUR)).toMatchObject({ failed: 1 })
})
