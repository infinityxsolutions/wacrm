import { beforeEach, describe, expect, it, vi } from 'vitest'

// Covers the three mid-call controls: hangup, DTMF and recording pause/resume.

const h = vi.hoisted(() => ({
  leg: null as unknown,
  role: 'agent' as string,
  unauthorized: false,
  plivoCalls: [] as { fn: string; args: unknown[] }[],
  plivoError: null as Error | null,
  updates: [] as { values: Record<string, unknown>; eq: [string, unknown]; in?: [string, unknown[]] }[],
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
    requireRole: async () => {
      if (h.unauthorized) throw new UnauthorizedError('no session')
      return { accountId: 'acc-1', userId: 'user-1', role: h.role }
    },
    toErrorResponse: () => ({ body: { error: 'Unauthorized' }, status: 401 }),
  }
})

vi.mock('@/lib/plivo/live-call', () => ({
  loadLiveCallLeg: async () => h.leg,
}))

vi.mock('@/lib/plivo/config', () => ({
  supabaseAdmin: () => ({
    from: () => ({
      update: (values: Record<string, unknown>) => ({
        eq: (col: string, val: unknown) => ({
          in: async (inCol: string, inVals: unknown[]) => {
            h.updates.push({ values, eq: [col, val], in: [inCol, inVals] })
            return { error: null }
          },
        }),
      }),
    }),
  }),
}))

vi.mock('@/lib/plivo/client', () => {
  class PlivoApiError extends Error {
    constructor(
      message: string,
      public status: number,
    ) {
      super(message)
    }
  }
  const record =
    (fn: string) =>
    async (...args: unknown[]) => {
      h.plivoCalls.push({ fn, args })
      if (h.plivoError) throw h.plivoError
    }
  return {
    PlivoApiError,
    hangupCall: record('hangupCall'),
    sendDigits: record('sendDigits'),
    pauseRecording: record('pauseRecording'),
    resumeRecording: record('resumeRecording'),
  }
})

import { POST as hangup } from './hangup/route'
import { POST as dtmf } from './dtmf/route'
import { POST as recording } from './recording/route'
import { PlivoApiError } from '@/lib/plivo/client'

type Res = { status: number; body: Record<string, unknown> }
const LIVE = { ok: true, plivoCallUuid: 'uuid-1', config: { authId: 'AID', authToken: 'TOKEN' } }
const ctx = { params: Promise.resolve({ id: 'call-1' }) }

function req(body?: unknown) {
  return new Request('http://t/api/plivo/call/call-1/x', {
    method: 'POST',
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

beforeEach(() => {
  h.leg = LIVE
  h.unauthorized = false
  h.plivoCalls = []
  h.plivoError = null
  h.updates = []
})

describe('POST /api/plivo/call/[id]/hangup', () => {
  it('hangs up the Plivo leg and marks a live call completed', async () => {
    const res = (await hangup(req(), ctx)) as unknown as Res
    expect(res).toEqual({ status: 200, body: { ok: true } })
    expect(h.plivoCalls).toEqual([{ fn: 'hangupCall', args: ['AID', 'TOKEN', 'uuid-1'] }])
    expect(h.updates).toHaveLength(1)
    expect(h.updates[0].values.status).toBe('completed')
    expect(h.updates[0].eq).toEqual(['id', 'call-1'])
    // Never overwrites a status the hangup webhook already wrote.
    expect(h.updates[0].in).toEqual(['status', ['ringing', 'connecting', 'in_progress']])
  })

  it('treats an already-ended call as success without calling Plivo', async () => {
    h.leg = { ok: false, status: 409, error: 'This call has already ended' }
    const res = (await hangup(req(), ctx)) as unknown as Res
    expect(res).toEqual({ status: 200, body: { ok: true, alreadyEnded: true } })
    expect(h.plivoCalls).toEqual([])
  })

  it('treats a Plivo 404 (leg already gone) as success', async () => {
    h.plivoError = new PlivoApiError('not found', 404, null)
    const res = (await hangup(req(), ctx)) as unknown as Res
    expect(res.status).toBe(200)
    expect(h.updates).toHaveLength(1)
  })

  it('returns 502 on any other Plivo error', async () => {
    h.plivoError = new PlivoApiError('server error', 500, null)
    const res = (await hangup(req(), ctx)) as unknown as Res
    expect(res.status).toBe(502)
    expect(h.updates).toEqual([])
  })

  it('passes through a 404 for a call in another account', async () => {
    h.leg = { ok: false, status: 404, error: 'Call not found' }
    const res = (await hangup(req(), ctx)) as unknown as Res
    expect(res.status).toBe(404)
    expect(h.plivoCalls).toEqual([])
  })

  it('rejects a request with no session', async () => {
    h.unauthorized = true
    const res = (await hangup(req(), ctx)) as unknown as Res
    expect(res.status).toBe(401)
    expect(h.plivoCalls).toEqual([])
  })
})

describe('POST /api/plivo/call/[id]/dtmf', () => {
  it('sends valid digits to the live leg', async () => {
    const res = (await dtmf(req({ digits: '1,2*#' }), ctx)) as unknown as Res
    expect(res.status).toBe(200)
    expect(h.plivoCalls).toEqual([{ fn: 'sendDigits', args: ['AID', 'TOKEN', 'uuid-1', '1,2*#'] }])
  })

  it.each([[''], ['12a'], ['1'.repeat(31)], [12], [undefined]])('rejects digits %j', async (digits) => {
    const res = (await dtmf(req({ digits }), ctx)) as unknown as Res
    expect(res.status).toBe(400)
    expect(h.plivoCalls).toEqual([])
  })

  it('rejects a body that is not JSON', async () => {
    const res = (await dtmf(new Request('http://t', { method: 'POST', body: 'x' }), ctx)) as unknown as Res
    expect(res.status).toBe(400)
  })

  it('refuses an ended call', async () => {
    h.leg = { ok: false, status: 409, error: 'This call has already ended' }
    const res = (await dtmf(req({ digits: '1' }), ctx)) as unknown as Res
    expect(res.status).toBe(409)
    expect(h.plivoCalls).toEqual([])
  })
})

describe('POST /api/plivo/call/[id]/recording', () => {
  it('pauses the recording', async () => {
    const res = (await recording(req({ action: 'pause' }), ctx)) as unknown as Res
    expect(res).toEqual({ status: 200, body: { ok: true, recording: false } })
    expect(h.plivoCalls).toEqual([{ fn: 'pauseRecording', args: ['AID', 'TOKEN', 'uuid-1'] }])
  })

  it('resumes the recording', async () => {
    const res = (await recording(req({ action: 'resume' }), ctx)) as unknown as Res
    expect(res).toEqual({ status: 200, body: { ok: true, recording: true } })
    expect(h.plivoCalls).toEqual([{ fn: 'resumeRecording', args: ['AID', 'TOKEN', 'uuid-1'] }])
  })

  it('rejects an unknown action', async () => {
    const res = (await recording(req({ action: 'stop' }), ctx)) as unknown as Res
    expect(res.status).toBe(400)
    expect(h.plivoCalls).toEqual([])
  })

  it('returns 502 when Plivo fails', async () => {
    h.plivoError = new PlivoApiError('boom', 500, null)
    const res = (await recording(req({ action: 'pause' }), ctx)) as unknown as Res
    expect(res.status).toBe(502)
  })
})
