import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  bridgePhone: null as string | null,
  config: null as Record<string, unknown> | null,
  profileQuery: null as [string, unknown] | null,
  inserted: [] as Record<string, unknown>[],
  updates: [] as Record<string, unknown>[],
  placed: [] as Record<string, unknown>[],
  placeError: null as Error | null,
}))

vi.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({ body, status: init?.status ?? 200 }),
  },
}))

vi.mock('@/lib/auth/account', () => {
  class UnauthorizedError extends Error {}
  class ForbiddenError extends Error {}
  return {
    UnauthorizedError,
    ForbiddenError,
    toErrorResponse: () => ({ body: {}, status: 401 }),
    requireRole: async () => ({
      accountId: 'acc-1',
      userId: 'user-1',
      role: 'agent',
      supabase: {
        from: () => ({
          select: () => ({
            eq: (col: string, val: unknown) => {
              h.profileQuery = [col, val]
              return {
                maybeSingle: async () => ({ data: { bridge_phone_number: h.bridgePhone }, error: null }),
              }
            },
          }),
        }),
      },
    }),
  }
})

vi.mock('@/lib/plivo/config', () => ({
  loadDecryptedPlivoConfig: async () => h.config,
  supabaseAdmin: () => ({
    from: () => ({
      insert: (row: Record<string, unknown>) => {
        h.inserted.push(row)
        return { select: () => ({ single: async () => ({ data: { id: 'call-1' }, error: null }) }) }
      },
      update: (values: Record<string, unknown>) => ({
        eq: async () => {
          h.updates.push(values)
          return { error: null }
        },
      }),
    }),
  }),
}))

vi.mock('@/lib/plivo/client', () => {
  class PlivoApiError extends Error {}
  return {
    PlivoApiError,
    placeCall: async (args: Record<string, unknown>) => {
      h.placed.push(args)
      if (h.placeError) throw h.placeError
      return { requestUuid: 'req-uuid' }
    },
  }
})

import { POST } from './route'
import { PlivoApiError } from '@/lib/plivo/client'

type Res = { status: number; body: Record<string, unknown> }

function call(body: Record<string, unknown>) {
  return POST(
    new Request('http://t/api/plivo/call', { method: 'POST', body: JSON.stringify(body) }),
  ) as unknown as Promise<Res>
}

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://crm.example.com')
  h.bridgePhone = '+919999900000'
  h.config = { authId: 'AID', authToken: 'TOKEN', plivoPhoneNumber: '+911234567890' }
  h.profileQuery = null
  h.inserted = []
  h.updates = []
  h.placed = []
  h.placeError = null
})

afterEach(() => vi.unstubAllEnvs())

describe('POST /api/plivo/call (bridged manual call)', () => {
  it("rings the agent's own phone and bridges to the contact on answer", async () => {
    const res = await call({ to: '+919876543210', contactId: 'c-1' })
    expect(res).toEqual({ status: 200, body: { callId: 'call-1', requestUuid: 'req-uuid' } })
    expect(h.profileQuery).toEqual(['user_id', 'user-1'])
    expect(h.placed).toEqual([
      {
        authId: 'AID',
        authToken: 'TOKEN',
        from: '+911234567890',
        to: '+919999900000',
        answerUrl: 'https://crm.example.com/api/plivo/bridge/call-1',
        hangupUrl: 'https://crm.example.com/api/plivo/webhook?call=call-1&event=hangup',
      },
    ])
    // The contact's number is kept on the row for the bridge route to dial.
    expect(h.inserted[0]).toMatchObject({ pstn_number: '+919876543210', status: 'ringing', initiated_by: 'user-1' })
    expect(h.updates).toEqual([{ plivo_call_uuid: 'req-uuid' }])
  })

  it.each([[null], [''], ['   ']])('asks the agent to add a phone when it is %j', async (bridgePhone) => {
    h.bridgePhone = bridgePhone
    const res = await call({ to: '+919876543210' })
    expect(res.status).toBe(400)
    expect(String(res.body.error)).toContain('Settings → Profile')
    expect(h.inserted).toEqual([])
    expect(h.placed).toEqual([])
  })

  it('rejects an invalid contact number before anything else', async () => {
    const res = await call({ to: 'abc' })
    expect(res.status).toBe(400)
    expect(h.profileQuery).toBeNull()
  })

  it('marks the row failed when Plivo refuses the call', async () => {
    h.placeError = new PlivoApiError('no credit', 402, null)
    const res = await call({ to: '+919876543210' })
    expect(res.status).toBe(502)
    expect(h.updates).toEqual([{ status: 'failed' }])
  })
})
