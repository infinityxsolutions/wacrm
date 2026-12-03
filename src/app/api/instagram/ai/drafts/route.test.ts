import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeDb, type Row } from '@/lib/instagram/fake-db.test-util'
import { InstagramRouteError } from '@/lib/instagram/route-errors'

const ID = '11111111-1111-4111-8111-111111111111'
const CONVO = '22222222-2222-4222-8222-222222222222'

const h = vi.hoisted(() => ({
  db: null as unknown,
  sendError: null as unknown,
  sent: [] as { text: string; source: string; pauseAi: boolean; conversationId: string }[],
}))

vi.mock('next/server', () => ({
  NextResponse: { json: (body: unknown, init?: { status?: number }) => ({ body, status: init?.status ?? 200 }) },
}))
vi.mock('@/lib/auth/account', () => ({
  getCurrentAccount: async () => ({ supabase: h.db, accountId: 'A', userId: 'U' }),
  requireRole: async () => ({ supabase: h.db, accountId: 'A', userId: 'U', role: 'agent' }),
  toErrorResponse: (err: unknown) => ({ body: { error: err instanceof Error ? err.message : 'error' }, status: 500 }),
}))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: () => ({ success: true }), rateLimitResponse: () => ({ status: 429 }), RATE_LIMITS: { send: {} } }))
vi.mock('@/lib/billing/entitlements', () => ({ getEntitlements: async () => ({}), assertWritable: () => {} }))
vi.mock('@/lib/platform/admin', () => ({ platformDb: () => ({}) }))
vi.mock('@/lib/instagram/send-message', () => ({
  sendConversationMessage: async (a: { text: string; source: string; pauseAi: boolean; conversationId: string }) => {
    if (h.sendError) throw h.sendError
    h.sent.push({ text: a.text, source: a.source, pauseAi: a.pauseAi, conversationId: a.conversationId })
  },
}))
vi.mock('@/lib/i18n/translate', () => ({ getT: () => (k: string) => k }))

import { GET } from './route'
import { POST } from './[id]/route'

const draft = (over: Row = {}): Row => ({ id: ID, account_id: 'A', conversation_id: CONVO, content: 'We open at 9.', status: 'pending', created_at: '2026-12-03T10:00:00Z', ...over })
const post = (body: unknown, id = ID) =>
  POST({ json: async () => body } as unknown as Request, { params: Promise.resolve({ id }) }) as unknown as Promise<{ status: number; body: Record<string, unknown> }>
const status = (f: ReturnType<typeof fakeDb>) => f.tables.instagram_ai_drafts![0]!.status

beforeEach(() => {
  h.sendError = null
  h.sent = []
})

describe('GET drafts', () => {
  it('lists only this business’s pending drafts', async () => {
    const f = fakeDb({ instagram_ai_drafts: [draft(), draft({ id: 'x', status: 'sent' }), draft({ id: 'y', account_id: 'B' })] })
    h.db = f.db
    const res = (await GET()) as unknown as { body: { drafts: Row[] } }
    expect(res.body.drafts.map((d) => d.id)).toEqual([ID])
  })
})

describe('POST decide a draft', () => {
  it('sends the draft unchanged as an AI message without pausing the AI', async () => {
    const f = fakeDb({ instagram_ai_drafts: [draft()] })
    h.db = f.db
    const res = await post({ action: 'send' })
    expect(res.status).toBe(200)
    expect(h.sent).toEqual([{ text: 'We open at 9.', source: 'ai', pauseAi: false, conversationId: CONVO }])
    expect(status(f)).toBe('sent')
    expect(f.tables.instagram_ai_drafts![0]).toMatchObject({ decided_by: 'U' })
  })

  it('sends an edited reply as a person’s message', async () => {
    const f = fakeDb({ instagram_ai_drafts: [draft()] })
    h.db = f.db
    await post({ action: 'send', text: 'We open at 10.' })
    expect(h.sent[0]).toMatchObject({ text: 'We open at 10.', source: 'inbox' })
  })

  it('dismisses without sending', async () => {
    const f = fakeDb({ instagram_ai_drafts: [draft()] })
    h.db = f.db
    expect((await post({ action: 'dismiss' })).status).toBe(200)
    expect(h.sent).toHaveLength(0)
    expect(status(f)).toBe('dismissed')
  })

  it('cannot be decided twice, so a reply is never sent twice', async () => {
    const f = fakeDb({ instagram_ai_drafts: [draft()] })
    h.db = f.db
    expect((await post({ action: 'send' })).status).toBe(200)
    expect((await post({ action: 'send' })).status).toBe(404)
    expect(h.sent).toHaveLength(1)
  })

  it('does not touch another business’s draft', async () => {
    const f = fakeDb({ instagram_ai_drafts: [draft({ account_id: 'B' })] })
    h.db = f.db
    expect((await post({ action: 'send' })).status).toBe(404)
    expect(h.sent).toHaveLength(0)
    expect(status(f)).toBe('pending')
  })

  it('puts the draft back when sending fails, and expires it once the 24-hour window is closed', async () => {
    const f = fakeDb({ instagram_ai_drafts: [draft()] })
    h.db = f.db
    h.sendError = new InstagramRouteError('send_failed', 502)
    expect((await post({ action: 'send' })).status).toBe(502)
    expect(status(f)).toBe('pending')
    h.sendError = new InstagramRouteError('window_closed', 409)
    expect((await post({ action: 'send' })).status).toBe(409)
    expect(status(f)).toBe('expired')
  })

  it('rejects an unknown action and a bad id', async () => {
    const f = fakeDb({ instagram_ai_drafts: [draft()] })
    h.db = f.db
    expect((await post({ action: 'approve' })).status).toBe(400)
    expect((await post({ action: 'send' }, 'not-a-uuid')).status).toBe(404)
  })
})
