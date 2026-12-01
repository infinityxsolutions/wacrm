import { describe, expect, it, vi } from 'vitest'
import type { InstagramApi } from './instagram.types'
import { fakeDb, UNIQUE, type Row } from './fake-db.test-util'
import { processInstagramWebhook, DEFAULT_PUBLIC_REPLIES } from './processor'
import { getAccessToken } from './tokens'

const crypto = { encrypt: (s: string) => `enc(${s})`, decrypt: (s: string) => s.replace(/^enc\((.*)\)$/, '$1') }
const NOW = new Date('2026-12-01T10:00:00Z')

const conn = (over: Row = {}): Row => ({
  id: 'conn1', account_id: 'A', ig_user_id: 'IG1', status: 'active', access_token_enc: 'enc(tok)', token_expires_at: '2027-02-01T00:00:00Z', ...over,
})
const rule = (over: Row = {}): Row => ({
  id: 'r1', connection_id: 'conn1', trigger_source: 'dm', trigger_type: 'keyword', trigger_value: 'price', media_id: null,
  reply_mode: 'both', dm_message: 'Prices start at Rs 499.', public_replies: [], is_active: true, hit_count: 0, ...over,
})

function api(over: Partial<Record<keyof InstagramApi, unknown>> = {}) {
  return {
    enabled: true,
    sendDm: vi.fn(async () => ({ ok: true, id: 'out1' })),
    replyToComment: vi.fn(async () => ({ ok: true, id: 'rc1' })),
    getUsername: vi.fn(async () => 'asha_k'),
    refreshToken: vi.fn(),
    ...over,
  } as unknown as InstagramApi & { sendDm: ReturnType<typeof vi.fn>; replyToComment: ReturnType<typeof vi.fn>; refreshToken: ReturnType<typeof vi.fn> }
}

const setup = (rules: Row[] = [rule()], conns: Row[] = [conn()], writable = true, a = api()) => {
  const f = fakeDb({ instagram_connections: conns, instagram_automations: rules }, UNIQUE, () => NOW)
  const deps = { db: f.db, api: a, crypto, isWritable: async () => writable, now: () => NOW, random: () => 0 }
  return { ...f, a, run: (body: unknown) => processInstagramWebhook(deps, body) }
}

const dm = (mid: string, text: string, sender = 'U1', entryId = 'IG1') => ({
  entry: [{ id: entryId, messaging: [{ sender: { id: sender }, timestamp: 1, message: { mid, text } }] }],
})
const comment = (id: string, text: string, over: Row = {}) => ({
  entry: [{ id: 'IG1', changes: [{ field: 'comments', value: { id, text, from: { id: 'U2', username: 'ravi' }, media: { id: 'M1' }, ...over } }] }],
})

describe('DMs', () => {
  it('stores the message, answers a keyword, records the reply and counts the hit', async () => {
    const t = setup()
    const s = await t.run(dm('mid1', 'What is the PRICE?'))
    expect(s).toMatchObject({ stored: 1, dmsSent: 1, failed: 0 })
    expect(t.a.sendDm).toHaveBeenCalledWith('tok', { id: 'U1' }, 'Prices start at Rs 499.')
    expect(t.tables.instagram_messages!.map((m) => [m.direction, m.source])).toEqual([['in', 'user'], ['out', 'automation']])
    expect(t.tables.instagram_conversations![0]).toMatchObject({ ig_sender_id: 'U1', sender_username: 'asha_k', account_id: 'A' })
    expect(t.tables.instagram_conversations![0]!.last_inbound_at).toBeTruthy()
    expect(t.tables.instagram_automations![0]!.hit_count).toBe(1)
  })

  it('never answers the same event twice, so a redelivery cannot send a second DM', async () => {
    const t = setup()
    await t.run(dm('mid1', 'price'))
    const again = await t.run(dm('mid1', 'price'))
    expect(again).toMatchObject({ dmsSent: 0, skipped: 1 })
    expect(t.a.sendDm).toHaveBeenCalledTimes(1)
  })

  it('does not re-answer a second keyword message inside the cooldown', async () => {
    const t = setup()
    await t.run(dm('mid1', 'price'))
    const s = await t.run(dm('mid2', 'price please'))
    expect(s.dmsSent).toBe(0)
    expect(t.a.sendDm).toHaveBeenCalledTimes(1)
  })

  it('stores but does not answer when nothing matches or the plan is read-only', async () => {
    const none = setup()
    expect((await none.run(dm('m1', 'good morning'))).dmsSent).toBe(0)
    expect(none.tables.instagram_messages).toHaveLength(1)
    const lapsed = setup([rule()], [conn()], false)
    expect(await lapsed.run(dm('m1', 'price'))).toMatchObject({ stored: 1, dmsSent: 0 })
  })

  it('ignores echoes, its own messages, and non-text events', async () => {
    const t = setup()
    const own = await t.run(dm('m1', 'price', 'IG1'))
    const echo = await t.run({ entry: [{ id: 'IG1', messaging: [{ sender: { id: 'U1' }, message: { mid: 'm2', text: 'price', is_echo: true } }] }] })
    const read = await t.run({ entry: [{ id: 'IG1', messaging: [{ sender: { id: 'U1' }, read: { mid: 'm3' } }] }] })
    expect([own.stored, echo.stored, read.stored]).toEqual([0, 0, 0])
    expect(t.a.sendDm).not.toHaveBeenCalled()
  })

  it('marks the connection expired when Instagram rejects the token', async () => {
    const t = setup([rule()], [conn()], true, api({ sendDm: vi.fn(async () => ({ ok: false, failure: 'token_invalid', error: 'expired' })) }))
    expect((await t.run(dm('m1', 'price'))).failed).toBe(1)
    expect(t.tables.instagram_connections![0]!.status).toBe('expired')
  })
})

describe('tenant safety', () => {
  it('ignores events for an Instagram account that is not connected, and for disconnected ones', async () => {
    const t = setup()
    expect((await t.run(dm('m1', 'price', 'U1', 'SOMEONE-ELSE'))).skipped).toBe(1)
    const off = setup([rule()], [conn({ status: 'disconnected' })])
    expect((await off.run(dm('m1', 'price'))).stored).toBe(0)
    expect(off.a.sendDm).not.toHaveBeenCalled()
  })

  it('only uses automations and tokens of the matching connection', async () => {
    const f = setup(
      [rule({ id: 'mine' }), rule({ id: 'theirs', connection_id: 'conn2', dm_message: 'WRONG TENANT' })],
      [conn(), conn({ id: 'conn2', account_id: 'B', ig_user_id: 'IG2', access_token_enc: 'enc(other)' })],
    )
    await f.run(dm('m1', 'price'))
    expect(f.a.sendDm).toHaveBeenCalledWith('tok', { id: 'U1' }, 'Prices start at Rs 499.')
  })

  it('survives malformed bodies', async () => {
    const t = setup()
    for (const body of [null, {}, { entry: 'x' }, { entry: [{}] }, { entry: [{ id: 'IG1', changes: [{ field: 'comments' }] }] }]) {
      await expect(t.run(body)).resolves.toBeDefined()
    }
  })
})

describe('comments', () => {
  const cRule = (over: Row = {}) => rule({ id: 'c1', trigger_source: 'comment', trigger_value: 'link', ...over })

  it('replies publicly and DMs the commenter privately using the comment id', async () => {
    const t = setup([cRule({ public_replies: ['Sent!'] })])
    const s = await t.run(comment('cm1', 'Please send the LINK'))
    expect(s).toMatchObject({ commentsReplied: 1, dmsSent: 1 })
    expect(t.a.replyToComment).toHaveBeenCalledWith('tok', 'cm1', 'Sent!')
    expect(t.a.sendDm).toHaveBeenCalledWith('tok', { commentId: 'cm1' }, 'Prices start at Rs 499.')
    expect(t.tables.instagram_conversations![0]).toMatchObject({ ig_sender_id: 'U2', sender_username: 'ravi' })
    // a comment does not open the 24-hour DM window
    expect(t.tables.instagram_conversations![0]!.last_inbound_at).toBeFalsy()
  })

  it('uses the built-in replies when none are set, and honours dm_only and public_only', async () => {
    const both = setup([cRule()])
    await both.run(comment('cm1', 'link'))
    expect(DEFAULT_PUBLIC_REPLIES).toContain(both.a.replyToComment.mock.calls[0]![2])
    const dmOnly = setup([cRule({ reply_mode: 'dm_only' })])
    await dmOnly.run(comment('cm1', 'link'))
    expect(dmOnly.a.replyToComment).not.toHaveBeenCalled()
    expect(dmOnly.a.sendDm).toHaveBeenCalledTimes(1)
    const pub = setup([cRule({ reply_mode: 'public_only', dm_message: '' })])
    await pub.run(comment('cm1', 'link'))
    expect(pub.a.sendDm).not.toHaveBeenCalled()
    expect(pub.a.replyToComment).toHaveBeenCalledTimes(1)
  })

  it('limits a rule to one post when set, and skips replies-to-comments and our own comments', async () => {
    const t = setup([cRule({ media_id: 'M9' })])
    expect((await t.run(comment('cm1', 'link'))).skipped).toBe(1)
    const all = setup([cRule()])
    await all.run(comment('cm2', 'link', { parent_id: 'cm1' }))
    await all.run(comment('cm3', 'link', { from: { id: 'IG1', username: 'me' } }))
    expect(all.a.replyToComment).not.toHaveBeenCalled()
  })

  it('never answers the same comment twice, and not the same person twice in 24 hours', async () => {
    const t = setup([cRule()])
    await t.run(comment('cm1', 'link'))
    await t.run(comment('cm1', 'link'))
    await t.run(comment('cm2', 'link again'))
    expect(t.a.replyToComment).toHaveBeenCalledTimes(1)
    expect(t.a.sendDm).toHaveBeenCalledTimes(1)
  })
})

describe('getAccessToken', () => {
  const row = (exp: string | null) => ({ id: 'conn1', access_token_enc: 'enc(old)', token_expires_at: exp })
  it('returns the token as is when it is not near expiry', async () => {
    const a = api()
    const { db } = fakeDb({ instagram_connections: [conn()] })
    expect(await getAccessToken(db, a, row('2027-02-01T00:00:00Z'), crypto, NOW)).toBe('old')
    expect(a.refreshToken).not.toHaveBeenCalled()
  })
  it('refreshes inside the last 7 days and stores the new encrypted token', async () => {
    const a = api({ refreshToken: vi.fn(async () => ({ accessToken: 'new', expiresIn: 5184000 })) })
    const f = fakeDb({ instagram_connections: [conn({ access_token_enc: 'enc(old)' })] })
    expect(await getAccessToken(f.db, a, row('2026-12-03T00:00:00Z'), crypto, NOW)).toBe('new')
    expect(f.tables.instagram_connections![0]!.access_token_enc).toBe('enc(new)')
  })
  it('keeps using the old token if the refresh fails', async () => {
    const a = api({ refreshToken: vi.fn(async () => { throw new Error('nope') }) })
    expect(await getAccessToken(fakeDb().db, a, row('2026-12-03T00:00:00Z'), crypto, NOW)).toBe('old')
  })
})
