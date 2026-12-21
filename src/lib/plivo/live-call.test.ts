import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  call: null as Record<string, unknown> | null,
  config: null as Record<string, unknown> | null,
  queriedId: null as string | null,
}))

vi.mock('@/lib/plivo/config', () => ({
  supabaseAdmin: () => ({
    from: () => ({
      select: () => ({
        eq: (_col: string, id: string) => {
          h.queriedId = id
          return { maybeSingle: async () => ({ data: h.call, error: null }) }
        },
      }),
    }),
  }),
  loadDecryptedPlivoConfig: async () => h.config,
}))

import { loadLiveCallLeg } from './live-call'

const CONFIG = { authId: 'AID', authToken: 'TOKEN', plivoPhoneNumber: '+911234567890' }

beforeEach(() => {
  h.call = { id: 'call-1', account_id: 'acc-1', provider: 'plivo', status: 'in_progress', plivo_call_uuid: 'uuid-1' }
  h.config = CONFIG
  h.queriedId = null
})

describe('loadLiveCallLeg', () => {
  it('returns the Plivo uuid and config for a live call in this account', async () => {
    const res = await loadLiveCallLeg('acc-1', 'call-1')
    expect(h.queriedId).toBe('call-1')
    expect(res).toEqual({ ok: true, plivoCallUuid: 'uuid-1', config: CONFIG })
  })

  it('hides a call that belongs to another account as 404', async () => {
    h.call = { ...h.call, account_id: 'acc-2' }
    expect(await loadLiveCallLeg('acc-1', 'call-1')).toMatchObject({ ok: false, status: 404 })
  })

  it('returns 404 for a missing call', async () => {
    h.call = null
    expect(await loadLiveCallLeg('acc-1', 'call-1')).toMatchObject({ ok: false, status: 404 })
  })

  it('rejects a non-Plivo call or one with no Plivo uuid', async () => {
    h.call = { ...h.call, provider: 'whatsapp' }
    expect(await loadLiveCallLeg('acc-1', 'call-1')).toMatchObject({ ok: false, status: 400 })
    h.call = { ...h.call, provider: 'plivo', plivo_call_uuid: null }
    expect(await loadLiveCallLeg('acc-1', 'call-1')).toMatchObject({ ok: false, status: 400 })
  })

  it.each(['completed', 'missed', 'failed'])('returns 409 for a call that is %s', async (status) => {
    h.call = { ...h.call, status }
    expect(await loadLiveCallLeg('acc-1', 'call-1')).toMatchObject({ ok: false, status: 409 })
  })

  it('returns 400 when the account has no Plivo config', async () => {
    h.config = null
    expect(await loadLiveCallLeg('acc-1', 'call-1')).toMatchObject({ ok: false, status: 400 })
  })
})
