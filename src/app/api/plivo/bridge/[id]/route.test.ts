import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  call: null as Record<string, unknown> | null,
  config: null as Record<string, unknown> | null,
  updates: [] as { values: Record<string, unknown>; eq: [string, unknown] }[],
  recordings: [] as Record<string, unknown>[],
}))

vi.mock('@/lib/plivo/config', () => ({
  supabaseAdmin: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: h.call, error: null }) }),
      }),
      update: (values: Record<string, unknown>) => ({
        eq: async (col: string, val: unknown) => {
          h.updates.push({ values, eq: [col, val] })
          return { error: null }
        },
      }),
    }),
  }),
  loadDecryptedPlivoConfig: async () => h.config,
}))

vi.mock('@/lib/plivo/client', () => ({
  startCallRecording: async (args: Record<string, unknown>) => {
    h.recordings.push(args)
  },
}))

import { POST } from './route'

const ctx = { params: Promise.resolve({ id: 'call-1' }) }

function answer(fields: Record<string, string>) {
  return POST(
    new Request('http://t/api/plivo/bridge/call-1', { method: 'POST', body: new URLSearchParams(fields) }),
    ctx,
  )
}

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://crm.example.com')
  h.call = { id: 'call-1', account_id: 'acc-1', pstn_number: '+919876543210', status: 'ringing' }
  h.config = { authId: 'AID', authToken: 'TOKEN', plivoPhoneNumber: '+911234567890' }
  h.updates = []
  h.recordings = []
})

afterEach(() => vi.unstubAllEnvs())

describe('POST /api/plivo/bridge/[id] (agent answered)', () => {
  it('dials the contact from the Plivo number', async () => {
    const res = await answer({ CallUUID: 'real-uuid' })
    expect(res.headers.get('Content-Type')).toBe('text/xml; charset=UTF-8')
    const xml = await res.text()
    expect(xml).toContain('<Dial callerId="+911234567890" timeout="30">')
    expect(xml).toContain('<Number>+919876543210</Number>')
  })

  it('stores the real CallUUID and marks the call in progress', async () => {
    await answer({ CallUUID: 'real-uuid' })
    expect(h.updates).toHaveLength(1)
    expect(h.updates[0].eq).toEqual(['id', 'call-1'])
    expect(h.updates[0].values).toMatchObject({ status: 'in_progress', plivo_call_uuid: 'real-uuid' })
  })

  it('starts recording the agent leg', async () => {
    await answer({ CallUUID: 'real-uuid' })
    expect(h.recordings).toEqual([
      {
        authId: 'AID',
        authToken: 'TOKEN',
        callUuid: 'real-uuid',
        callbackUrl: 'https://crm.example.com/api/plivo/webhook?event=recording',
      },
    ])
  })

  it('does not start a recording without a CallUUID', async () => {
    await answer({})
    expect(h.recordings).toEqual([])
    expect(h.updates[0].values.plivo_call_uuid).toBeNull()
  })

  it('hangs up when the call row is missing', async () => {
    h.call = null
    const xml = await (await answer({ CallUUID: 'real-uuid' })).text()
    expect(xml).toContain('<Hangup/>')
    expect(xml).not.toContain('<Dial')
    expect(h.updates).toEqual([])
  })

  it('hangs up when the account has no Plivo number', async () => {
    h.config = { ...h.config, plivoPhoneNumber: null }
    const xml = await (await answer({ CallUUID: 'real-uuid' })).text()
    expect(xml).toContain('<Hangup/>')
    expect(xml).not.toContain('<Dial')
  })
})
