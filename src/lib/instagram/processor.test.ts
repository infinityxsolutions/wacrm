import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type { InstagramApi } from './instagram.types'
import { fakeDb, UNIQUE, type Row } from './fake-db.test-util'
import { processInstagramWebhook, DEFAULT_PUBLIC_REPLIES, DEFAULT_FOLLOW_PROMPT, FOLLOW_STILL_MISSING, DEFAULT_CAPTURE_PROMPT } from './processor'
import { HOURLY_REPLY_CAP } from '@/lib/facebook-comments/process'
import { getAccessToken } from './tokens'

const crypto = { encrypt: (s: string) => `enc(${s})`, decrypt: (s: string) => s.replace(/^enc\((.*)\)$/, '$1') }
const NOW = new Date('2026-12-01T10:00:00Z')

const conn = (over: Row = {}): Row => ({
  id: 'conn1', account_id: 'A', ig_user_id: 'IG1', status: 'active', access_token_enc: 'enc(tok)', token_expires_at: '2027-02-01T00:00:00Z', ...over,
})
const rule = (over: Row = {}): Row => ({
  id: 'r1', connection_id: 'conn1', trigger_source: 'dm', trigger_type: 'keyword', trigger_value: 'price', media_id: null,
  reply_mode: 'both', dm_message: 'Prices start at Rs 499.', public_replies: [], is_active: true, hit_count: 0,
  capture_phone: false, capture_prompt: '', capture_thanks: '', lead_pipeline_id: null, lead_stage_id: null, lead_tag_id: null, require_follow: false, follow_prompt: '', ...over,
})

function api(over: Partial<Record<keyof InstagramApi, unknown>> = {}) {
  return {
    enabled: true,
    sendDm: vi.fn(async () => ({ ok: true, id: 'out1' })),
    replyToComment: vi.fn(async () => ({ ok: true, id: 'rc1' })),
    getUsername: vi.fn(async () => 'asha_k'),
    getFollowStatus: vi.fn(async () => true),
    refreshToken: vi.fn(),
    ...over,
  } as unknown as InstagramApi & { sendDm: ReturnType<typeof vi.fn>; replyToComment: ReturnType<typeof vi.fn>; refreshToken: ReturnType<typeof vi.fn>; getFollowStatus: ReturnType<typeof vi.fn> }
}

const setup = (rules: Row[] = [rule()], conns: Row[] = [conn()], writable = true, a = api(), extra: Record<string, Row[]> = {}) => {
  const f = fakeDb({ instagram_connections: conns, instagram_automations: rules, ...extra }, UNIQUE, () => NOW)
  const deps = { db: f.db, api: a, crypto, isWritable: async () => writable, now: () => NOW, random: () => 0 }
  return { ...f, a, run: (body: unknown) => processInstagramWebhook(deps, body) }
}

const dm = (mid: string, text: string, sender = 'U1', entryId = 'IG1') => ({
  entry: [{ id: entryId, messaging: [{ sender: { id: sender }, timestamp: 1, message: { mid, text } }] }],
})
const story = (mid: string, text: string, storyId = 'ST1', sender = 'U1') => ({
  entry: [{ id: 'IG1', messaging: [{ sender: { id: sender }, message: { mid, text, reply_to: { story: { id: storyId } } } }] }],
})
const mention = (mid: string, sender = 'U1') => ({
  entry: [{ id: 'IG1', messaging: [{ sender: { id: sender }, message: { mid, attachments: [{ type: 'story_mention' }] } }] }],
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


describe('story triggers', () => {
  it('answers a story reply, preferring the rule for that exact story', async () => {
    const t = setup([
      rule({ id: 'any', trigger_source: 'story_reply', trigger_type: 'any', trigger_value: '', dm_message: 'General story reply' }),
      rule({ id: 'st1', trigger_source: 'story_reply', media_id: 'ST1', trigger_value: 'info', dm_message: 'Info for this story' }),
    ])
    const s = await t.run(story('m1', 'need INFO please'))
    expect(s.dmsSent).toBe(1)
    expect(t.a.sendDm).toHaveBeenCalledWith('tok', { id: 'U1' }, 'Info for this story')
    expect(t.tables.instagram_messages![0]!.content).toBe('📖 Story reply: need INFO please')
    const other = setup([rule({ id: 'any', trigger_source: 'story_reply', trigger_type: 'any', trigger_value: '', dm_message: 'General story reply' })])
    await other.run(story('m2', 'hello', 'ST9'))
    expect(other.a.sendDm).toHaveBeenCalledWith('tok', { id: 'U1' }, 'General story reply')
  })

  it('does not run DM rules on a story reply, and lets DM rules answer plain DMs', async () => {
    const t = setup([rule({ trigger_value: 'price' })])
    await t.run(story('m1', 'price?'))
    expect(t.a.sendDm).toHaveBeenCalledTimes(0)
  })

  it('thanks someone who mentions the story, once a day', async () => {
    const t = setup([rule({ id: 'men', trigger_source: 'story_mention', trigger_type: 'any', trigger_value: '', dm_message: 'Thanks for the mention!' })])
    expect((await t.run(mention('m1'))).dmsSent).toBe(1)
    expect(t.tables.instagram_messages![0]!.content).toBe('📣 Mentioned you in a story')
    expect((await t.run(mention('m2'))).dmsSent).toBe(0)
  })
})

describe('lead capture', () => {
  const A = randomUUID(), TAG = randomUUID(), PIPE = randomUUID(), STAGE = randomUUID(), OWNER = randomUUID()
  const cap = (over: Row = {}) =>
    rule({ id: 'cap', trigger_value: 'price', dm_message: 'Prices start at Rs 499.', capture_phone: true, capture_prompt: 'Your number please?',
      capture_thanks: 'Got it, we will WhatsApp you!', lead_pipeline_id: PIPE, lead_stage_id: STAGE, lead_tag_id: TAG, ...over })
  const world = (rules: Row[] = [cap()]) =>
    setup(rules, [conn({ account_id: A, connected_by: OWNER })], true, api(), { accounts: [{ id: A, default_currency: 'INR' }], tags: [{ id: TAG, account_id: A }] })

  it('adds the phone question to the reply and waits for the number', async () => {
    const t = world()
    await t.run(dm('m1', 'price?'))
    expect(t.a.sendDm).toHaveBeenCalledWith('tok', { id: 'U1' }, 'Prices start at Rs 499.\n\nYour number please?')
    expect(t.tables.instagram_conversations![0]).toMatchObject({ awaiting: 'phone', awaiting_automation_id: 'cap', awaiting_attempts: 0 })
  })

  it('turns the number into a CRM contact, tag, deal and lead, then thanks them', async () => {
    const t = world()
    await t.run(dm('m1', 'price?'))
    const s = await t.run(dm('m2', '98765 43210'))
    expect(s.leads).toBe(1)
    expect(t.a.sendDm).toHaveBeenLastCalledWith('tok', { id: 'U1' }, 'Got it, we will WhatsApp you!')
    expect(t.tables.contacts![0]).toMatchObject({ account_id: A, user_id: OWNER, phone: '+919876543210' })
    expect(t.tables.deals![0]).toMatchObject({ pipeline_id: PIPE, stage_id: STAGE, status: 'open' })
    expect(t.tables.contact_tags).toHaveLength(1)
    expect(t.tables.instagram_leads![0]).toMatchObject({ phone: '919876543210', source: 'dm', automation_id: 'cap' })
    expect(t.tables.instagram_conversations![0]).toMatchObject({ awaiting: null, awaiting_attempts: 0 })
  })

  it('does not ask again once a lead exists for the conversation', async () => {
    const t = world()
    await t.run(dm('m1', 'price?'))
    await t.run(dm('m2', '9876543210'))
    NOW.setTime(NOW.getTime() + 2 * 60 * 1000) // past the DM cooldown
    await t.run(dm('m3', 'price again?'))
    expect(t.a.sendDm).toHaveBeenLastCalledWith('tok', { id: 'U1' }, 'Prices start at Rs 499.')
    NOW.setTime(new Date('2026-12-01T10:00:00Z').getTime())
  })

  it('nudges once when the reply is not a number, then stops quietly', async () => {
    const t = world()
    await t.run(dm('m1', 'price?'))
    await t.run(dm('m2', 'hmm let me think'))
    expect(t.a.sendDm).toHaveBeenLastCalledWith('tok', { id: 'U1' }, expect.stringContaining("couldn't read that number"))
    const before = t.a.sendDm.mock.calls.length
    await t.run(dm('m3', 'still thinking'))
    expect(t.a.sendDm.mock.calls.length).toBe(before)
    expect(t.tables.instagram_conversations![0]!.awaiting).toBeNull()
    expect(t.tables.instagram_leads ?? []).toHaveLength(0)
  })

  it('answers a real question instead of nagging for the number', async () => {
    const t = world([cap(), rule({ id: 'hours', trigger_value: 'timing', dm_message: 'We open 9 to 6.' })])
    await t.run(dm('m1', 'price?'))
    await t.run(dm('m2', 'what are your timing'))
    expect(t.a.sendDm).toHaveBeenLastCalledWith('tok', { id: 'U1' }, 'We open 9 to 6.')
    expect(t.tables.instagram_conversations![0]!.awaiting).toBe('phone')
  })

  it('forgets an unanswered question after 24 hours', async () => {
    const t = world()
    await t.run(dm('m1', 'price?'))
    t.tables.instagram_conversations![0]!.awaiting_since = '2026-11-29T00:00:00Z'
    const s = await t.run(dm('m2', '9876543210'))
    expect(s.leads).toBe(0)
    expect(t.tables.instagram_conversations![0]!.awaiting).toBeNull()
  })

  it('collects the number after a comment too, and records the comment as the source', async () => {
    const t = world([cap({ trigger_source: 'comment', trigger_value: 'link' })])
    await t.run(comment('cm1', 'send link'))
    expect(t.a.sendDm).toHaveBeenCalledWith('tok', { commentId: 'cm1' }, 'Prices start at Rs 499.\n\nYour number please?')
    await t.run(dm('m1', '9876543210', 'U2'))
    expect(t.tables.instagram_leads![0]).toMatchObject({ source: 'comment', phone: '919876543210' })
  })

  it('collects leads from story replies and mentions too', async () => {
    const t = world([cap({ trigger_source: 'story_mention', trigger_type: 'any', trigger_value: '' })])
    await t.run(mention('m1'))
    expect(t.tables.instagram_conversations![0]!.awaiting).toBe('phone')
    await t.run(dm('m2', '9876543210'))
    expect(t.tables.instagram_leads![0]).toMatchObject({ source: 'story_mention' })
  })

  it('does not collect on read-only accounts', async () => {
    const t = setup([cap()], [conn({ account_id: A })], false, api(), { accounts: [{ id: A }] })
    await t.run(dm('m1', 'price?'))
    expect(t.a.sendDm).not.toHaveBeenCalled()
    expect(t.tables.instagram_leads ?? []).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// Phase 2b: ice breakers and the AI agent
// ---------------------------------------------------------------------------
import type { AiConfig } from '@/lib/ai/types'
import type { AiDeps } from './processor'

const aiConfig = (over: Partial<AiConfig> = {}): AiConfig => ({
  provider: 'anthropic', model: 'm', baseUrl: null, apiKey: 'k', systemPrompt: 'We are Shine Studio.', isActive: true,
  autoReplyEnabled: false, autoReplyMaxPerConversation: 3, handoffAgentId: null, embeddingsApiKey: null, ...over,
})

function aiDeps(reply: unknown, over: Partial<AiDeps> = {}) {
  const generate = vi.fn(async () => ({ text: typeof reply === 'string' ? reply : JSON.stringify(reply), handoff: false, usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } }))
  const deps = {
    loadConfig: vi.fn(async () => aiConfig()),
    allowed: vi.fn(async () => true),
    retrieve: vi.fn(async () => ['Ceramic coating: Rs 18000']),
    generate,
    logUsage: vi.fn(async () => {}),
    ...over,
  } as unknown as AiDeps & { generate: typeof generate; logUsage: ReturnType<typeof vi.fn>; loadConfig: ReturnType<typeof vi.fn> }
  return deps
}

const aiSettings = (over: Row = {}): Row => ({
  connection_id: 'conn1', enabled: true, max_replies: 2, ask_phone: true, goal: 'book a detailing appointment',
  guardrails: 'Never quote a discount.', lead_pipeline_id: null, lead_stage_id: null, lead_tag_id: null, ...over,
})

function aiWorld(reply: unknown, opts: { rules?: Row[]; settings?: Row | null; ai?: Partial<AiDeps>; account?: string; seed?: Record<string, Row[]> } = {}) {
  const agent = aiDeps(reply, opts.ai)
  const f = fakeDb(
    {
      instagram_connections: [conn({ account_id: opts.account ?? 'A', connected_by: 'OWNER' })],
      instagram_automations: opts.rules ?? [],
      instagram_ai_settings: opts.settings === null ? [] : [opts.settings ?? aiSettings()],
      accounts: [{ id: 'A', default_currency: 'INR' }],
      ...(opts.seed ?? {}),
    },
    UNIQUE,
    () => NOW,
  )
  const a = api()
  const deps = { db: f.db, api: a, crypto, isWritable: async () => true, now: () => NOW, random: () => 0, ai: agent }
  return { ...f, a, agent, run: (body: unknown) => processInstagramWebhook(deps, body) }
}

/** The first model call for a comment is the short public line; later calls are the private answer. */
function publicLine(t: { agent: { generate: ReturnType<typeof vi.fn> } }, text: string, handoff = false) {
  t.agent.generate.mockImplementationOnce(async () => ({ text, handoff, usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } }))
}

describe('ice breakers', () => {
  const ice = (over: Row = {}) => rule({ id: 'ib1', trigger_source: 'ice_breaker', trigger_type: 'any', trigger_value: 'Get a quote', dm_message: 'Sure! Which car do you have?', ...over })
  const tap = (payload: string, mid = 'pb1', via: 'postback' | 'quick' = 'postback') => ({
    entry: [{ id: 'IG1', messaging: [via === 'postback'
      ? { sender: { id: 'U1' }, timestamp: 5, postback: { mid, payload, title: 'Get a quote' } }
      : { sender: { id: 'U1' }, message: { mid, quick_reply: { payload } } }] }],
  })

  it('answers a tapped button with its rule and records what was tapped', async () => {
    const t = setup([ice()])
    const s = await t.run(tap('ICE_BREAKER_ib1'))
    expect(s.dmsSent).toBe(1)
    expect(t.a.sendDm).toHaveBeenCalledWith('tok', { id: 'U1' }, 'Sure! Which car do you have?')
    expect(t.tables.instagram_messages![0]!.content).toBe('🔘 Tapped: Get a quote')
  })

  it('also reads the payload from a quick reply, and can collect a lead', async () => {
    const t = setup([ice({ capture_phone: true, capture_prompt: 'Your number?' })])
    await t.run(tap('ICE_BREAKER_ib1', 'pb2', 'quick'))
    expect(t.a.sendDm).toHaveBeenCalledWith('tok', { id: 'U1' }, 'Sure! Which car do you have?\n\nYour number?')
    expect(t.tables.instagram_conversations![0]!.awaiting).toBe('phone')
  })

  it('ignores unknown, inactive and foreign payloads, and a repeated tap', async () => {
    const t = setup([ice(), ice({ id: 'off', trigger_value: 'Off', is_active: false })])
    expect((await t.run(tap('ICE_BREAKER_nope', 'a'))).dmsSent).toBe(0)
    expect((await t.run(tap('SOMETHING_ELSE', 'b'))).dmsSent).toBe(0)
    expect((await t.run(tap('ICE_BREAKER_off', 'c'))).dmsSent).toBe(0)
    await t.run(tap('ICE_BREAKER_ib1', 'd'))
    await t.run(tap('ICE_BREAKER_ib1', 'd'))
    expect(t.a.sendDm).toHaveBeenCalledTimes(1)
  })
})

describe('AI agent', () => {
  it('answers a message no rule matched, grounded in the goal, rules and knowledge base', async () => {
    const t = aiWorld({ reply: 'Ceramic coating starts at Rs 18,000. Which car do you have?', actions: [] })
    const s = await t.run(dm('m1', 'how much is ceramic coating'))
    expect(s).toMatchObject({ aiReplies: 1, dmsSent: 1, failed: 0 })
    expect(t.a.sendDm).toHaveBeenCalledWith('tok', { id: 'U1' }, 'Ceramic coating starts at Rs 18,000. Which car do you have?')
    const prompt = (t.agent.generate.mock.calls[0] as unknown as [{ systemPrompt: string; messages: unknown }])[0].systemPrompt
    expect(prompt).toContain('book a detailing appointment')
    expect(prompt).toContain('Never quote a discount.')
    expect(prompt).toContain('Ceramic coating: Rs 18000')
    expect(t.tables.instagram_messages!.map((m) => m.source)).toEqual(['user', 'ai'])
    expect(t.tables.instagram_ai_actions!.map((a) => a.action)).toEqual(['reply'])
    expect(t.agent.logUsage).toHaveBeenCalledTimes(1)
  })

  it('leaves messages to a matching rule, and does nothing when the AI is off or not set up', async () => {
    const rules = [rule({ trigger_value: 'price' })]
    const ruled = aiWorld({ reply: 'x', actions: [] }, { rules })
    await ruled.run(dm('m1', 'price?'))
    expect(ruled.agent.generate).not.toHaveBeenCalled()
    const off = aiWorld({ reply: 'x', actions: [] }, { settings: aiSettings({ enabled: false }) })
    await off.run(dm('m1', 'hello'))
    expect(off.agent.generate).not.toHaveBeenCalled()
    const none = aiWorld({ reply: 'x', actions: [] }, { settings: null })
    await none.run(dm('m1', 'hello'))
    expect(none.a.sendDm).not.toHaveBeenCalled()
    const inactive = aiWorld({ reply: 'x', actions: [] }, { ai: { loadConfig: vi.fn(async () => aiConfig({ isActive: false })) } })
    await inactive.run(dm('m1', 'hello'))
    expect(inactive.a.sendDm).not.toHaveBeenCalled()
    const capped = aiWorld({ reply: 'x', actions: [] }, { ai: { allowed: vi.fn(async () => false) } })
    await capped.run(dm('m1', 'hello'))
    expect(capped.a.sendDm).not.toHaveBeenCalled()
  })

it('answers a comment no rule matched with the AI, via a private reply to the comment', async () => {
      const t = aiWorld({ reply: 'Thanks for the kind words! Which service are you after?', actions: [] })
      publicLine(t, 'Thank you! Check your DMs for details.')
      const s = await t.run(comment('cm1', 'nice car'))
      expect(s).toMatchObject({ aiReplies: 1, dmsSent: 1, failed: 0 })
      expect(t.a.sendDm).toHaveBeenCalledWith('tok', { commentId: 'cm1' }, 'Thanks for the kind words! Which service are you after?')
      expect(t.agent.generate).toHaveBeenCalledTimes(2)
})

describe('AI public replies to comments', () => {
  it('posts a short safe public reply, records it, logs it, then still sends the private answer', async () => {
    const t = aiWorld({ reply: 'Happy to help! Which car do you have?', actions: [] }, { seed: { ai_activity: [] } })
    publicLine(t, 'Thank you! Check your DMs for details.')
    const s = await t.run(comment('cm1', 'how much for ceramic?'))
    expect(t.a.replyToComment).toHaveBeenCalledWith('tok', 'cm1', 'Thank you! Check your DMs for details.')
    expect(s).toMatchObject({ commentsReplied: 1, dmsSent: 1, failed: 0 })
    const out = t.tables.instagram_messages!.filter((m) => m.direction === 'out')
    expect(out[0]).toMatchObject({ source: 'ai', content: '↩ AI public reply: Thank you! Check your DMs for details.' })
    expect(t.tables.ai_activity![0]).toMatchObject({ channel: 'instagram', kind: 'reply' })
  })

  it('never posts a price in public, but the private answer still goes out', async () => {
    const t = aiWorld({ reply: 'Happy to help! Which car do you have?', actions: [] }, { seed: { ai_activity: [] } })
    publicLine(t, 'Ceramic coating is only Rs 9,999 today!')
    const s = await t.run(comment('cm1', 'how much?'))
    expect(t.a.replyToComment).not.toHaveBeenCalled()
    expect(s.dmsSent).toBe(1)
    expect(t.tables.ai_activity![0]).toMatchObject({ kind: 'blocked' })
  })

  it('posts nothing in public when the AI leaves it for a person, and the private flow carries on', async () => {
    const t = aiWorld({ reply: 'A teammate will message you shortly.', actions: [] })
    publicLine(t, '', true)
    const s = await t.run(comment('cm1', 'my car got scratched!'))
    expect(t.a.replyToComment).not.toHaveBeenCalled()
    expect(s.commentsReplied).toBe(0)
  })

  it('stops after the hourly cap but still answers privately', async () => {
    const recent = Array.from({ length: HOURLY_REPLY_CAP }, (_, i) => ({ id: `p${i}`, account_id: 'A', conversation_id: 'c0', direction: 'out', source: 'ai', content: '↩ AI public reply: hi', created_at: '2026-12-01T09:30:00Z' }))
    const t = aiWorld({ reply: 'Which service are you after?', actions: [] }, { seed: { instagram_messages: recent } })
    publicLine(t, 'Thank you! Check your DMs.')
    const s = await t.run(comment('cm1', 'price?'))
    expect(t.a.replyToComment).not.toHaveBeenCalled()
    expect(s.dmsSent).toBe(1)
  })

  it('keeps going when Instagram refuses the public reply', async () => {
    const t = aiWorld({ reply: 'Which service are you after?', actions: [] })
    t.a.replyToComment.mockResolvedValueOnce({ ok: false, failure: 'other', error: 'nope' })
    publicLine(t, 'Thank you! Check your DMs.')
    const s = await t.run(comment('cm1', 'price?'))
    expect(s).toMatchObject({ failed: 1, dmsSent: 1 })
  })

  it('stops at once when the token is invalid, with no private message', async () => {
    const t = aiWorld({ reply: 'Which service are you after?', actions: [] })
    t.a.replyToComment.mockResolvedValueOnce({ ok: false, failure: 'token_invalid', error: 'expired' })
    publicLine(t, 'Thank you! Check your DMs.')
    const s = await t.run(comment('cm1', 'price?'))
    expect(s.dmsSent).toBe(0)
    expect(t.tables.instagram_connections![0]!.status).not.toBe('active')
  })

  it('does nothing public while the AI is paused', async () => {
    const t = aiWorld({ reply: 'x', actions: [] }, { seed: { ai_controls: [{ account_id: 'A', paused: true }] } })
    await t.run(comment('cm1', 'price?'))
    expect(t.agent.generate).not.toHaveBeenCalled()
    expect(t.a.replyToComment).not.toHaveBeenCalled()
  })

  it('never posts a public reply in approve-first mode, but still drafts the private answer', async () => {
    const t = aiWorld({ reply: 'Which service are you after?', actions: [] }, { settings: aiSettings({ mode: 'approve', max_replies: 5 }) })
    await t.run(comment('cm1', 'price?'))
    expect(t.a.replyToComment).not.toHaveBeenCalled()
    expect(t.a.sendDm).not.toHaveBeenCalled()
    expect(t.agent.generate).toHaveBeenCalledTimes(1)
  })

  it('leaves a rule-based public reply alone', async () => {
    const t = aiWorld({ reply: 'x', actions: [] }, { rules: [rule({ id: 'c1', trigger_source: 'comment', trigger_value: 'link', reply_mode: 'public_only' })] })
    await t.run(comment('cm1', 'link please'))
    expect(t.a.replyToComment).toHaveBeenCalledTimes(1)
    expect(t.agent.generate).not.toHaveBeenCalled()
  })
})

    it('still leaves a comment alone when the AI is off and no rule matches', async () => {
          const t = aiWorld({ reply: 'x', actions: [] }, { settings: null })
          const s = await t.run(comment('cm1', 'nice car'))
          expect(s.skipped).toBe(1)
          expect(t.a.sendDm).not.toHaveBeenCalled()
    })

  it('stops at the owner reply cap', async () => {
    const t = aiWorld({ reply: 'ok', actions: [] }, { settings: aiSettings({ max_replies: 2 }) })
    await t.run(dm('m1', 'one'))
    await t.run(dm('m2', 'two'))
    await t.run(dm('m3', 'three'))
    expect(t.a.sendDm).toHaveBeenCalledTimes(2)
  })

  it('turns a phone number the customer wrote into a lead, with the AI note, and sends only its own reply', async () => {
    const PIPE = randomUUID(), STAGE = randomUUID()
    const t = aiWorld(
      { reply: 'Thanks Rahul, we will WhatsApp you.', actions: [{ type: 'capture_phone', phone: '9876543210' }, { type: 'add_note', text: 'Creta, ceramic coating' }] },
      { settings: aiSettings({ lead_pipeline_id: PIPE, lead_stage_id: STAGE }) },
    )
    await t.run(dm('m1', 'I have a Creta, reach me on 9876543210'))
    expect(t.tables.instagram_leads![0]).toMatchObject({ phone: '919876543210', source: 'dm', notes: 'Creta, ceramic coating' })
    expect(t.a.sendDm).toHaveBeenCalledTimes(1)
    expect(t.a.sendDm).toHaveBeenCalledWith('tok', { id: 'U1' }, 'Thanks Rahul, we will WhatsApp you.')
    expect(t.tables.instagram_ai_actions!.map((a) => a.action)).toEqual(['capture_phone', 'add_note', 'reply'])
  })

  it('logs and ignores an invalid action but still replies', async () => {
    const t = aiWorld({ reply: 'Sure!', actions: [{ type: 'capture_phone', phone: 'nope' }, { type: 'delete_everything' }] })
    await t.run(dm('m1', 'hello'))
    expect(t.a.sendDm).toHaveBeenCalledTimes(1)
    expect(t.tables.instagram_leads ?? []).toHaveLength(0)
    expect(t.tables.instagram_ai_actions!.filter((a) => a.action === 'blocked')).toHaveLength(2)
  })

  it('hands over to a person, pauses the AI there and tells the team why', async () => {
    const t = aiWorld({ reply: '', actions: [{ type: 'handoff', reason: 'Wants a refund' }] })
    await t.run(dm('m1', 'I want my money back'))
    expect(t.a.sendDm).not.toHaveBeenCalled()
    expect(t.tables.instagram_conversations![0]).toMatchObject({ ai_disabled: true })
    expect(String(t.tables.instagram_conversations![0]!.ai_handoff_summary)).toContain('I want my money back')
    expect(t.tables.instagram_ai_actions![0]).toMatchObject({ action: 'handoff', detail: 'Wants a refund' })
    await t.run(dm('m2', 'hello??'))
    expect(t.agent.generate).toHaveBeenCalledTimes(1)
  })

  it('treats a bare phone number as a lead without calling the AI', async () => {
    const t = aiWorld({ reply: 'x', actions: [] })
    const s = await t.run(dm('m1', '9876543210'))
    expect(s.leads).toBe(1)
    expect(t.agent.generate).not.toHaveBeenCalled()
    expect(t.a.sendDm).toHaveBeenCalledWith('tok', { id: 'U1' }, expect.stringContaining('Thank you'))
  })

  it('records a refusal the AI recognised, still replies kindly, and stops follow-ups when it hands over', async () => {
    const soft = aiWorld({ reply: 'No problem at all!', actions: [{ type: 'mark_refusal', level: 'soft' }] })
    await soft.run(dm('m1', 'we are good for this year'))
    expect(soft.tables.nurture_contacts![0]).toMatchObject({ channel: 'instagram', refusal: 'soft' })
    expect(soft.a.sendDm).toHaveBeenCalledTimes(1)
    expect(soft.tables.instagram_ai_actions!.map((r) => r.action)).toContain('mark_refusal')

    const hard = aiWorld({ reply: '', actions: [{ type: 'mark_refusal', level: 'hard' }, { type: 'handoff', reason: 'upset' }] })
    await hard.run(dm('m1', 'enough of this'))
    expect(hard.tables.nurture_contacts![0]).toMatchObject({ opted_out: true, refusal: 'hard' })
  })

  it('asks once more when the answer cannot be read, and sends the second answer', async () => {
    const t = aiWorld({ reply: 'Which day suits you?', actions: [] })
    t.agent.generate.mockImplementationOnce(async () => ({ text: '{"reply": "Thank you for', handoff: false, usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } }))
    const s = await t.run(dm('m1', 'I filled out your form'))
    expect(s.aiReplies).toBe(1)
    expect(t.agent.generate).toHaveBeenCalledTimes(2)
    expect(t.agent.logUsage).toHaveBeenCalledTimes(2)
    expect(t.a.sendDm).toHaveBeenCalledTimes(1)
    expect(t.a.sendDm).toHaveBeenCalledWith('tok', { id: 'U1' }, 'Which day suits you?')
    expect(t.tables.instagram_conversations![0]!.ai_disabled).not.toBe(true)
  })

  it('hands over when the second answer cannot be read either, or the second call fails', async () => {
    const bad = aiWorld('{"reply": "oops')
    await bad.run(dm('m1', 'hello'))
    expect(bad.agent.generate).toHaveBeenCalledTimes(2)
    expect(bad.a.sendDm).not.toHaveBeenCalled()
    expect(bad.tables.instagram_conversations![0]).toMatchObject({ ai_disabled: true })

    const down = aiWorld('{"reply": "oops')
    down.agent.generate
      .mockImplementationOnce(async () => ({ text: '{"reply": "oops', handoff: false, usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } }))
      .mockImplementationOnce(async () => { throw new Error('provider down') })
    await down.run(dm('m1', 'hello'))
    expect(down.a.sendDm).not.toHaveBeenCalled()
    expect(down.tables.instagram_conversations![0]).toMatchObject({ ai_disabled: true })
  })

  it('survives a provider failure without sending anything', async () => {
    const t = aiWorld({ reply: 'x', actions: [] }, { ai: { generate: vi.fn(async () => { throw new Error('provider down') }) } })
    const s = await t.run(dm('m1', 'hello'))
    expect(s.failed).toBe(1)
    expect(t.a.sendDm).not.toHaveBeenCalled()
  })

  it('does nothing for read-only accounts', async () => {
    const agent = aiDeps({ reply: 'x', actions: [] })
    const f = fakeDb({ instagram_connections: [conn()], instagram_automations: [], instagram_ai_settings: [aiSettings()] }, UNIQUE, () => NOW)
    const a = api()
    await processInstagramWebhook({ db: f.db, api: a, crypto, isWritable: async () => false, now: () => NOW, ai: agent }, dm('m1', 'hello'))
    expect(agent.generate).not.toHaveBeenCalled()
  })

  describe('lead qualification', () => {
    const qf = (over: Row) => ({ account_id: 'A', active: true, required: true, sort_order: 0, created_at: '2026-01-01T00:00:00Z', question: '', choices: [], kind: 'text', ...over })
    const fields = [
      qf({ id: 'f1', key: 'service', label: 'Service', kind: 'choice', choices: ['PPF', 'Ceramic coating'], question: 'Which service?' }),
      qf({ id: 'f2', key: 'location', label: 'Location', sort_order: 1 }),
    ]

    it('tells the AI what to find out and saves an answer on the CRM contact', async () => {
      const t = aiWorld(
        { reply: 'Thanks! Which area are you in?', actions: [{ type: 'capture_phone', phone: '9876543210' }, { type: 'save_answer', field: 'service', value: 'ppf' }] },
        { seed: { qualification_fields: fields } },
      )
      const s = await t.run(dm('m1', 'I want ppf service, my number is 9876543210'))
      expect(s).toMatchObject({ aiReplies: 1 })
      const prompt = String((t.agent.generate.mock.calls[0] as unknown as [{ systemPrompt: string }])[0].systemPrompt)
      expect(prompt).toContain('Lead qualification.')
      expect(prompt).toContain('Service (key "service")')
      expect(prompt).toContain('save_answer')
      const q = t.tables.lead_qualification![0]!
      expect(q.answers).toEqual({ service: 'PPF' })
      expect(q).toMatchObject({ score: 35, status: 'qualifying' })
      expect(t.tables.instagram_ai_actions!.map((a) => a.action)).toContain('save_answer')
    })

    it('records wanting to book, and reaches ready once every required answer is in', async () => {
      const t = aiWorld(
        {
          reply: 'Great, let us book you in.',
          actions: [
            { type: 'capture_phone', phone: '9876543210' },
            { type: 'save_answer', field: 'service', value: 'Ceramic coating' },
            { type: 'save_answer', field: 'location', value: 'Indiranagar' },
            { type: 'ready_to_book' },
          ],
        },
        { seed: { qualification_fields: fields } },
      )
      await t.run(dm('m1', '9876543210 ceramic in Indiranagar, book me please'))
      expect(t.tables.lead_qualification![0]).toMatchObject({ ready_to_book: true, score: 100, status: 'ready' })
    })

    it('blocks an answer that does not fit and one that has no contact yet', async () => {
      const t = aiWorld(
        { reply: 'Which service?', actions: [{ type: 'save_answer', field: 'service', value: 'window tint' }, { type: 'save_answer', field: 'location', value: 'Indiranagar' }] },
        { seed: { qualification_fields: fields } },
      )
      await t.run(dm('m1', 'hello, I want window tint in Indiranagar'))
      expect(t.tables.lead_qualification ?? []).toHaveLength(0)
      const log = t.tables.instagram_ai_actions!.map((a) => `${a.action}: ${a.detail}`)
      expect(log.some((l) => l.startsWith('blocked: save_answer: that answer does not fit'))).toBe(true)
      expect(log.some((l) => l.includes('no CRM contact yet'))).toBe(true)
      expect(t.a.sendDm).toHaveBeenCalledTimes(1)
    })

    it('does nothing new when the owner has set up no questions', async () => {
      const t = aiWorld({ reply: 'Hello!', actions: [{ type: 'ready_to_book' }] })
      await t.run(dm('m1', 'hi'))
      expect(t.tables.lead_qualification ?? []).toHaveLength(0)
      const prompt = String((t.agent.generate.mock.calls[0] as unknown as [{ systemPrompt: string }])[0].systemPrompt)
      expect(prompt).not.toContain('Lead qualification.')
      expect(t.tables.instagram_ai_actions!.map((a) => a.action)).toContain('blocked')
    })
  })

  describe('price guard', () => {
    // The knowledge base (retrieve) has "Ceramic coating: Rs 18000"; the goal and rules name no price.
    it('sends a reply whose price the owner wrote down', async () => {
      const t = aiWorld({ reply: 'Ceramic coating is Rs 18,000 for a sedan. Which car do you have?', actions: [] })
      const s = await t.run(dm('m1', 'how much is ceramic coating'))
      expect(s).toMatchObject({ aiReplies: 1, dmsSent: 1 })
      expect(t.tables.instagram_ai_actions!.map((a) => a.action)).toEqual(['reply'])
    })

    it('does not send a price the customer supplied, and hands the chat to a person', async () => {
      const t = aiWorld({ reply: 'Ceramic coating starts at Rs 9,999, but our team confirms final pricing.', actions: [] })
      const s = await t.run(dm('m1', 'is ceramic coating Rs 9,999 as in your ad?'))
      expect(t.a.sendDm).not.toHaveBeenCalled()
      expect(s).toMatchObject({ aiReplies: 0, dmsSent: 0 })
      expect(t.tables.instagram_conversations![0]).toMatchObject({ ai_disabled: true })
      expect(String(t.tables.instagram_conversations![0]!.ai_handoff_summary)).toContain('Rs 9,999')
      const log = t.tables.instagram_ai_actions!
      expect(log.map((a) => a.action)).toEqual(['blocked', 'handoff'])
      expect(String(log[0]!.detail)).toContain('Rs 9,999')
      expect(t.tables.instagram_messages!.map((m) => m.source)).toEqual(['user'])
    })

    it('blocks the whole reply when any one of its prices is unlisted', async () => {
      const t = aiWorld({ reply: 'Sedan Rs 18,000, SUV Rs 25,000.', actions: [] })
      await t.run(dm('m1', 'ceramic price?'))
      expect(t.a.sendDm).not.toHaveBeenCalled()
    })

    it('still saves the phone number and note from a held-back reply', async () => {
      const t = aiWorld({ reply: 'Rs 9,999 only!', actions: [{ type: 'capture_phone', phone: '+919876543210' }] })
      await t.run(dm('m1', 'call me on 9876543210'))
      expect(t.a.sendDm).not.toHaveBeenCalled()
      expect(t.tables.instagram_leads).toHaveLength(1)
    })

    it('keeps the draft in approve-first mode and logs the warning', async () => {
      const t = aiWorld({ reply: 'Ceramic coating starts at Rs 9,999.', actions: [] }, { settings: aiSettings({ mode: 'approve', max_replies: 5 }) })
      const s = await t.run(dm('m1', 'ceramic?'))
      expect(t.a.sendDm).not.toHaveBeenCalled()
      expect(s).toMatchObject({ aiDrafts: 1 })
      expect(t.tables.instagram_ai_drafts).toHaveLength(1)
      expect(t.tables.instagram_conversations![0]).not.toMatchObject({ ai_disabled: true })
      expect(t.tables.instagram_ai_actions!.map((a) => a.action)).toEqual(['blocked', 'draft'])
    })

    describe('minimum price floor', () => {
      const ceramic = { account_id: 'A', name: 'Ceramic coating', details: '', max_price_minor: 1_800_000, min_price_minor: 1_500_000, active: true }

      it('never sends a price below the minimum, even one the owner wrote elsewhere', async () => {
        const t = aiWorld(
          { reply: 'Ceramic coating is Rs 12,000 for you.', actions: [] },
          { seed: { price_items: [ceramic] }, settings: aiSettings({ guardrails: 'Sedan special Rs 12,000 (internal).' }) },
        )
        // 12,000 is below the 15,000 floor and written in the guardrails, so the price guard alone would pass it.
        const s = await t.run(dm('m1', 'ceramic price?'))
        expect(t.a.sendDm).not.toHaveBeenCalled()
        expect(s).toMatchObject({ aiReplies: 0, dmsSent: 0 })
        expect(t.tables.instagram_conversations![0]).toMatchObject({ ai_disabled: true })
        const log = t.tables.instagram_ai_actions!
        expect(log.map((a) => a.action)).toEqual(['blocked', 'handoff'])
        expect(String(log[0]!.detail)).toContain('below your minimum')
      })

      it('holds a below-floor draft in approve-first mode too', async () => {
        const t = aiWorld(
          { reply: 'Ceramic coating is Rs 12,000.', actions: [] },
          { seed: { price_items: [ceramic] }, settings: aiSettings({ mode: 'approve', guardrails: 'Sedan special Rs 12,000.' }) },
        )
        await t.run(dm('m1', 'ceramic price?'))
        expect(t.tables.instagram_ai_drafts ?? []).toHaveLength(0)
        expect(t.tables.instagram_conversations![0]).toMatchObject({ ai_disabled: true })
      })

      it('sends the list price, and the model never sees the minimum', async () => {
        const t = aiWorld({ reply: 'Ceramic coating is Rs 18,000.', actions: [] }, { seed: { price_items: [ceramic] } })
        const s = await t.run(dm('m1', 'ceramic price?'))
        expect(s).toMatchObject({ aiReplies: 1, dmsSent: 1 })
        const prompt = String((t.agent.generate.mock.calls[0] as unknown as [{ systemPrompt: string }])[0].systemPrompt)
        expect(prompt).toContain('Ceramic coating: Rs 18,000')
        expect(prompt).not.toContain('15,000')
        expect(prompt).not.toContain('1500000')
      })

      it('ignores an inactive item and other accounts', async () => {
        const t = aiWorld(
          { reply: 'Ceramic coating is Rs 12,000.', actions: [] },
          { seed: { price_items: [{ ...ceramic, active: false }, { ...ceramic, account_id: 'B' }] }, settings: aiSettings({ guardrails: 'Rs 12,000 offer.' }) },
        )
        const s = await t.run(dm('m1', 'ceramic price?'))
        expect(s).toMatchObject({ aiReplies: 1 })
      })
    })

    it('reads a price written in the owner goal or rules as allowed', async () => {
      const t = aiWorld({ reply: 'PPF starts at Rs 49,999.', actions: [] }, { settings: aiSettings({ guardrails: 'PPF from Rs 49,999. Never quote ceramic.' }) })
      const s = await t.run(dm('m1', 'ppf price'))
      expect(s).toMatchObject({ aiReplies: 1 })
    })
  })

  describe('approve-first mode', () => {
    const approve = (over: Row = {}) => aiSettings({ mode: 'approve', max_replies: 5, ...over })

    it('writes a draft and sends nothing', async () => {
      const t = aiWorld({ reply: 'Ceramic coating starts at Rs 18,000. Which car?', actions: [] }, { settings: approve() })
      const s = await t.run(dm('m1', 'how much is ceramic coating'))
      expect(t.a.sendDm).not.toHaveBeenCalled()
      expect(s).toMatchObject({ aiDrafts: 1, aiReplies: 0, dmsSent: 0, failed: 0 })
      expect(t.tables.instagram_ai_drafts).toHaveLength(1)
      expect(t.tables.instagram_ai_drafts![0]).toMatchObject({ account_id: 'A', status: 'pending', content: 'Ceramic coating starts at Rs 18,000. Which car?' })
      expect(t.tables.instagram_ai_actions!.map((a) => a.action)).toEqual(['draft'])
      expect(t.tables.instagram_messages!.map((m) => m.source)).toEqual(['user'])
    })

    it('keeps only the newest draft for a chat', async () => {
      const t = aiWorld({ reply: 'Reply', actions: [] }, { settings: approve() })
      await t.run(dm('m1', 'hello'))
      await t.run(dm('m2', 'anyone there?'))
      expect(t.tables.instagram_ai_drafts!.map((d) => d.status)).toEqual(['superseded', 'pending'])
    })

    it('still sends automatically when the owner chose automatic mode', async () => {
      const t = aiWorld({ reply: 'Reply', actions: [] }, { settings: aiSettings({ mode: 'auto' }) })
      await t.run(dm('m1', 'hello'))
      expect(t.a.sendDm).toHaveBeenCalledTimes(1)
      expect(t.tables.instagram_ai_drafts ?? []).toHaveLength(0)
    })

    it('treats a missing mode as automatic (settings saved before this existed)', async () => {
      const settings = aiSettings()
      delete settings.mode
      const t = aiWorld({ reply: 'Reply', actions: [] }, { settings })
      await t.run(dm('m1', 'hello'))
      expect(t.a.sendDm).toHaveBeenCalledTimes(1)
    })

    it('cancels a waiting draft when the AI hands the chat to a person', async () => {
      const replies = [
        { reply: 'Happy to help!', actions: [] },
        { reply: '', actions: [{ type: 'handoff', reason: 'wants a refund' }] },
      ]
      const usage = { promptTokens: 1, completionTokens: 1, totalTokens: 2 }
      const generate = vi.fn(async () => ({ text: JSON.stringify(replies.shift()), handoff: false, usage }))
      const t = aiWorld({}, { settings: approve(), ai: { generate } as unknown as Partial<AiDeps> })
      await t.run(dm('m1', 'hello'))
      expect(t.tables.instagram_ai_drafts!.map((d) => d.status)).toEqual(['pending'])
      await t.run(dm('m2', 'I want a refund'))
      expect(t.tables.instagram_ai_drafts!.map((d) => d.status)).toEqual(['superseded'])
      expect(t.tables.instagram_conversations![0]).toMatchObject({ ai_disabled: true })
    })

    it('still saves the phone number and tags when only the reply waits for approval', async () => {
      const TAG = randomUUID()
      const t = aiWorld(
        { reply: 'Thanks, we will call you.', actions: [{ type: 'capture_phone', phone: '9876543210' }, { type: 'tag_contact', tag: 'Hot lead' }] },
        { settings: approve({ allow_tag_ids: [TAG] }), seed: { tags: [{ id: TAG, account_id: 'A', name: 'Hot lead' }] } },
      )
      await t.run(dm('m1', 'call me on 9876543210'))
      expect(t.tables.instagram_leads).toHaveLength(1)
      expect(t.tables.contact_tags).toHaveLength(1)
      expect(t.a.sendDm).not.toHaveBeenCalled()
      expect(t.tables.instagram_ai_drafts).toHaveLength(1)
    })
  })

  describe('CRM actions the owner allowed', () => {
    const TAG = randomUUID(), OTHER_TAG = randomUUID(), FOREIGN_TAG = randomUUID()
    const PIPE = randomUUID(), S_NEW = randomUUID(), S_HOT = randomUUID(), S_OTHER = randomUUID()
    const seed = {
      tags: [
        { id: TAG, account_id: 'A', name: 'Hot lead' },
        { id: OTHER_TAG, account_id: 'A', name: 'VIP' },
        { id: FOREIGN_TAG, account_id: 'B', name: 'Foreign' },
      ],
      pipelines: [{ id: PIPE, account_id: 'A' }],
      pipeline_stages: [
        { id: S_NEW, pipeline_id: PIPE, name: 'New' },
        { id: S_HOT, pipeline_id: PIPE, name: 'Qualified' },
        { id: S_OTHER, pipeline_id: PIPE, name: 'Negotiation' },
      ],
    }
    const settings = (over: Row = {}) =>
      aiSettings({ max_replies: 5, lead_pipeline_id: PIPE, lead_stage_id: S_NEW, allow_tag_ids: [TAG], allow_stage_ids: [S_HOT], ...over })
    const acts = (...actions: unknown[]) => ({
      reply: 'Great, we will call you.',
      actions: [{ type: 'capture_phone', phone: '9876543210' }, ...actions],
    })

    it('tags the contact and moves the deal when the model picks allowed names', async () => {
      const t = aiWorld(acts({ type: 'tag_contact', tag: 'hot LEAD' }, { type: 'move_deal', stage: 'Qualified' }), { settings: settings(), seed })
      await t.run(dm('m1', 'call me on 9876543210, I want ceramic coating today'))
      expect(t.tables.contact_tags).toHaveLength(1)
      expect(t.tables.contact_tags![0]).toMatchObject({ tag_id: TAG })
      expect(t.tables.deals![0]).toMatchObject({ stage_id: S_HOT, status: 'open' })
      expect(t.tables.instagram_ai_actions!.map((a) => a.action)).toEqual(['capture_phone', 'tag_contact', 'move_deal', 'reply'])
    })

    it('tells the model only the allowed names', async () => {
      const t = aiWorld({ reply: 'Hi', actions: [] }, { settings: settings(), seed })
      await t.run(dm('m1', 'hello'))
      const prompt = (t.agent.generate.mock.calls[0] as unknown as [{ systemPrompt: string }])[0].systemPrompt
      expect(prompt).toContain('"Hot lead"')
      expect(prompt).toContain('"Qualified"')
      expect(prompt).not.toContain('VIP')
      expect(prompt).not.toContain('Negotiation')
      expect(prompt).not.toContain('Foreign')
    })

    it('does not offer CRM actions when the owner allowed none', async () => {
      const t = aiWorld({ reply: 'Hi', actions: [] }, { settings: settings({ allow_tag_ids: [], allow_stage_ids: [] }), seed })
      await t.run(dm('m1', 'hello'))
      const prompt = (t.agent.generate.mock.calls[0] as unknown as [{ systemPrompt: string }])[0].systemPrompt
      expect(prompt).not.toContain('tag_contact')
      expect(prompt).not.toContain('move_deal')
    })

    it('blocks tags and stages that are not on the allow-list, and still replies', async () => {
      const t = aiWorld(acts({ type: 'tag_contact', tag: 'VIP' }, { type: 'move_deal', stage: 'Negotiation' }), { settings: settings(), seed })
      await t.run(dm('m1', 'call me on 9876543210'))
      expect(t.tables.contact_tags ?? []).toHaveLength(0)
      expect(t.tables.deals![0]).toMatchObject({ stage_id: S_NEW })
      expect(t.tables.instagram_ai_actions!.filter((a) => a.action === 'blocked')).toHaveLength(2)
      expect(t.a.sendDm).toHaveBeenCalledTimes(1)
    })

    it("ignores another business's tag even if it sits in the allow-list", async () => {
      const t = aiWorld(acts({ type: 'tag_contact', tag: 'Foreign' }), { settings: settings({ allow_tag_ids: [FOREIGN_TAG] }), seed })
      await t.run(dm('m1', 'call me on 9876543210'))
      expect(t.tables.contact_tags ?? []).toHaveLength(0)
      expect(t.tables.instagram_ai_actions!.some((a) => a.action === 'blocked')).toBe(true)
    })

    it('does not tag or move before there is a CRM contact (no phone yet)', async () => {
      const t = aiWorld({ reply: 'Which car?', actions: [{ type: 'tag_contact', tag: 'Hot lead' }, { type: 'move_deal', stage: 'Qualified' }] }, { settings: settings(), seed })
      await t.run(dm('m1', 'interested in coating'))
      expect(t.tables.contact_tags ?? []).toHaveLength(0)
      expect(t.tables.instagram_ai_actions!.filter((a) => a.action === 'blocked')).toHaveLength(2)
      expect(t.a.sendDm).toHaveBeenCalledTimes(1)
    })

    it('never reopens a deal that is already won', async () => {
      const t = aiWorld(acts({ type: 'move_deal', stage: 'Qualified' }), { settings: settings(), seed })
      await t.run(dm('m1', 'call me on 9876543210'))
      t.tables.deals![0]!.status = 'won'
      t.tables.deals![0]!.stage_id = S_NEW
      await t.run(dm('m2', 'again 9876543210 please move me'))
      expect(t.tables.deals![0]).toMatchObject({ stage_id: S_NEW, status: 'won' })
    })
  })
})

describe('appointment booking', () => {
  const studio = {
    account_id: 'A', enabled: true, timezone: 'Asia/Kolkata', slot_minutes: 60, capacity: 1,
    min_notice_hours: 2, max_days_ahead: 7, reminder_hours_before: 24, reminders_enabled: true,
    hours: { mon: [['09:00', '18:00']], tue: [['09:00', '18:00']], wed: [['09:00', '18:00']], thu: [['09:00', '18:00']], fri: [['09:00', '18:00']], sat: [['09:00', '18:00']] },
  }
  // NOW is Tue 2026-12-01 15:30 IST; the first bookable slot is Wed 09:00 IST = 03:30Z.
  const FIRST = '2026-12-02T03:30:00Z'

  it('asks for a phone number first, then lists the free times and books one', async () => {
    const t = aiWorld(
      { reply: 'Thanks! Which day suits you?', actions: [{ type: 'capture_phone', phone: '9876543210' }] },
      { seed: { appointment_settings: [studio] } },
    )
    await t.run(dm('m1', 'hi, my number is 9876543210'))
    const first = String((t.agent.generate.mock.calls[0] as unknown as [{ systemPrompt: string }])[0].systemPrompt)
    expect(first).toContain('Appointments.')
    expect(first).toContain('ask for it first')
    expect(first).not.toContain('= 2026-12-02: 09:00')

    t.agent.generate.mockResolvedValueOnce({
      text: JSON.stringify({ reply: 'Booked you in for Wednesday at 9:00 am.', actions: [{ type: 'book_appointment', slot: FIRST, service: 'PPF' }] }),
      handoff: false,
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
    })
    await t.run(dm('m2', 'Wednesday morning for ppf please'))
    const second = String((t.agent.generate.mock.calls[1] as unknown as [{ systemPrompt: string }])[0].systemPrompt)
    expect(second).toContain('= 2026-12-02: 09:00')
    expect(second).toContain('"type":"book_appointment"')
    const booked = t.tables.appointments!
    expect(booked).toHaveLength(1)
    expect(booked[0]).toMatchObject({ account_id: 'A', service: 'PPF', status: 'booked', source: 'ai', channel: 'instagram', starts_at: '2026-12-02T03:30:00.000Z' })
    expect(booked[0]!.contact_id).toBeTruthy()
    expect(t.tables.instagram_ai_actions!.map((a) => a.action)).toContain('book_appointment')
    expect(t.a.sendDm).toHaveBeenLastCalledWith('tok', { id: 'U1' }, 'Booked you in for Wednesday at 9:00 am.')
  })

  it('does nothing about booking when the owner has not switched it on', async () => {
    const t = aiWorld({ reply: 'Hello!', actions: [{ type: 'book_appointment', slot: FIRST, service: 'PPF' }] })
    await t.run(dm('m1', 'hi'))
    expect(t.tables.appointments ?? []).toHaveLength(0)
    const prompt = String((t.agent.generate.mock.calls[0] as unknown as [{ systemPrompt: string }])[0].systemPrompt)
    expect(prompt).not.toContain('Appointments.')
    expect(prompt).not.toContain('"type":"book_appointment"')
  })

  it('never books a time that is not free, and says why in the log', async () => {
    const taken = { account_id: 'A', contact_id: 'other', status: 'booked', starts_at: '2026-12-02T03:30:00.000Z', ends_at: '2026-12-02T04:30:00.000Z' }
    const t = aiWorld(
      { reply: 'Booked!', actions: [{ type: 'capture_phone', phone: '9876543210' }, { type: 'book_appointment', slot: FIRST, service: 'PPF' }] },
      { seed: { appointment_settings: [studio], appointments: [taken] } },
    )
    await t.run(dm('m1', '9876543210 wednesday 9am please'))
    expect(t.tables.appointments).toHaveLength(1)
    const log = t.tables.instagram_ai_actions!.map((a) => `${a.action}: ${a.detail}`)
    expect(log.some((l) => l.startsWith('blocked: book_appointment: that time is not available'))).toBe(true)
  })

  it('replaces a "booked" reply when the slot is taken at the moment of booking', async () => {
    let tables: Record<string, Row[]> = {}
    const t = aiWorld(
      { reply: 'Booked!', actions: [{ type: 'capture_phone', phone: '9876543210' }, { type: 'book_appointment', slot: FIRST, service: 'PPF' }] },
      {
        seed: { appointment_settings: [studio] },
        ai: {
          generate: vi.fn(async () => {
            // Someone else books the slot after the prompt was built but before our booking.
            tables.appointments = [{ account_id: 'A', contact_id: 'other', status: 'booked', starts_at: '2026-12-02T03:30:00.000Z', ends_at: '2026-12-02T04:30:00.000Z' }]
            return { text: JSON.stringify({ reply: 'Booked!', actions: [{ type: 'capture_phone', phone: '9876543210' }, { type: 'book_appointment', slot: FIRST, service: 'PPF' }] }), handoff: false, usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } }
          }),
        } as never,
      },
    )
    tables = t.tables
    await t.run(dm('m1', '9876543210 wednesday 9am please'))
    // The slot was still in the offered list, so parsing accepted it; the database refused it.
    expect(t.tables.appointments).toHaveLength(1)
    const sent = (t.a.sendDm.mock.calls[0] as unknown as [string, unknown, string])[2]
    expect(sent).not.toContain('Booked!')
    expect(sent).toContain('just taken')
    expect(t.tables.instagram_ai_actions!.map((a) => a.detail).join('\n')).toContain('was already taken')
  })

  it('does not book without a CRM contact', async () => {
    const t = aiWorld(
      { reply: 'Booked!', actions: [{ type: 'book_appointment', slot: FIRST, service: 'PPF' }] },
      { seed: { appointment_settings: [studio] } },
    )
    await t.run(dm('m1', 'wednesday 9am please'))
    expect(t.tables.appointments ?? []).toHaveLength(0)
    const sent = (t.a.sendDm.mock.calls[0] as unknown as [string, unknown, string])[2]
    expect(sent).not.toContain('Booked!')
  })
})


describe('follow gate', () => {
  const gated = (over: Row = {}) => rule({ require_follow: true, ...over })
  const followState = (t: ReturnType<typeof setup>) => t.tables.instagram_conversations![0]!

  it('sends a non-follower the follow prompt instead of the message, and waits for the follow', async () => {
    const a = api({ getFollowStatus: vi.fn(async () => false) })
    const t = setup([gated()], [conn()], true, a)
    const s = await t.run(dm('mid1', 'price please'))
    expect(s).toMatchObject({ dmsSent: 1, failed: 0 })
    expect(a.sendDm).toHaveBeenCalledTimes(1)
    expect(a.sendDm).toHaveBeenCalledWith('tok', { id: 'U1' }, DEFAULT_FOLLOW_PROMPT)
    expect(followState(t)).toMatchObject({ awaiting: 'follow', awaiting_automation_id: 'r1' })
    expect(t.tables.instagram_automations![0]!.hit_count).toBe(1)
  })

  it('uses the rule\'s own follow prompt when it has one', async () => {
    const a = api({ getFollowStatus: vi.fn(async () => false) })
    const t = setup([gated({ follow_prompt: 'Follow @glossgarage first, then say DONE' })], [conn()], true, a)
    await t.run(dm('mid1', 'price please'))
    expect(a.sendDm).toHaveBeenCalledWith('tok', { id: 'U1' }, 'Follow @glossgarage first, then say DONE')
  })

  it('sends the message straight away to someone who already follows', async () => {
    const a = api({ getFollowStatus: vi.fn(async () => true) })
    const t = setup([gated()], [conn()], true, a)
    await t.run(dm('mid1', 'price please'))
    expect(a.sendDm).toHaveBeenCalledWith('tok', { id: 'U1' }, 'Prices start at Rs 499.')
    expect(followState(t).awaiting ?? null).toBeNull()
  })

  it('does not block anyone when Instagram cannot say whether they follow', async () => {
    const unknown = api({ getFollowStatus: vi.fn(async () => null) })
    await setup([gated()], [conn()], true, unknown).run(dm('mid1', 'price please'))
    expect(unknown.sendDm).toHaveBeenCalledWith('tok', { id: 'U1' }, 'Prices start at Rs 499.')

    const failing = api({ getFollowStatus: vi.fn(async () => { throw new Error('boom') }) })
    await setup([gated()], [conn()], true, failing).run(dm('mid1', 'price please'))
    expect(failing.sendDm).toHaveBeenCalledWith('tok', { id: 'U1' }, 'Prices start at Rs 499.')
  })

  it('never asks Instagram about a rule that has no gate', async () => {
    const a = api()
    await setup([rule()], [conn()], true, a).run(dm('mid1', 'price please'))
    expect(a.getFollowStatus).not.toHaveBeenCalled()
  })

  it('on a comment: still posts the public reply, and the one private reply carries the follow prompt', async () => {
    const a = api({ getFollowStatus: vi.fn(async () => false) })
    const t = setup([gated({ trigger_source: 'comment', trigger_value: 'link', public_replies: ['Check your DMs!'] })], [conn()], true, a)
    const s = await t.run(comment('cm1', 'link please'))
    expect(s).toMatchObject({ commentsReplied: 1, dmsSent: 1 })
    expect(a.replyToComment).toHaveBeenCalledWith('tok', 'cm1', 'Check your DMs!')
    expect(a.sendDm).toHaveBeenCalledWith('tok', { commentId: 'cm1' }, DEFAULT_FOLLOW_PROMPT)
    expect(t.tables.instagram_conversations![0]).toMatchObject({ awaiting: 'follow', awaiting_automation_id: 'r1' })
    expect(t.tables.instagram_automations![0]!.hit_count).toBe(1)
  })

  it('sends the held message when they reply after following, without counting a second hit', async () => {
    const a = api()
    a.getFollowStatus.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const t = setup([gated()], [conn()], true, a)
    await t.run(dm('mid1', 'price please'))
    const s = await t.run(dm('mid2', 'done'))
    expect(s.dmsSent).toBe(1)
    expect(a.sendDm).toHaveBeenLastCalledWith('tok', { id: 'U1' }, 'Prices start at Rs 499.')
    expect(followState(t).awaiting ?? null).toBeNull()
    expect(t.tables.instagram_automations![0]!.hit_count).toBe(1)
  })

  it('nudges once when they say done without following, then stops waiting', async () => {
    const a = api({ getFollowStatus: vi.fn(async () => false) })
    const t = setup([gated()], [conn()], true, a)
    await t.run(dm('mid1', 'price please'))
    await t.run(dm('mid2', 'done'))
    expect(a.sendDm).toHaveBeenLastCalledWith('tok', { id: 'U1' }, FOLLOW_STILL_MISSING)
    expect(followState(t)).toMatchObject({ awaiting: 'follow', awaiting_attempts: 1 })

    const before = a.sendDm.mock.calls.length
    await t.run(dm('mid3', 'done'))
    expect(a.sendDm.mock.calls.length).toBe(before)
    expect(followState(t).awaiting ?? null).toBeNull()
  })

  it('stops waiting after a day and handles the message normally', async () => {
    const a = api({ getFollowStatus: vi.fn(async () => false) })
    const old = new Date(NOW.getTime() - 25 * 60 * 60 * 1000).toISOString()
    const t = setup([gated()], [conn()], true, a, {
      instagram_conversations: [{ id: 'c1', account_id: 'A', connection_id: 'conn1', ig_sender_id: 'U1', awaiting: 'follow', awaiting_automation_id: 'r1', awaiting_attempts: 0, awaiting_since: old, last_message_at: old }],
    })
    await t.run(dm('mid1', 'hello'))
    expect(a.sendDm).not.toHaveBeenCalled()
    expect(followState(t).awaiting ?? null).toBeNull()
  })

  it('after the follow, a lead-collecting rule goes on to ask for the phone number', async () => {
    const a = api()
    a.getFollowStatus.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const t = setup([gated({ capture_phone: true })], [conn()], true, a)
    await t.run(dm('mid1', 'price please'))
    await t.run(dm('mid2', 'done'))
    const sent = String(a.sendDm.mock.calls.at(-1)![2])
    expect(sent).toContain('Prices start at Rs 499.')
    expect(sent).toContain(DEFAULT_CAPTURE_PROMPT)
    expect(followState(t)).toMatchObject({ awaiting: 'phone', awaiting_automation_id: 'r1' })
  })
})

describe('ads and shared reels', () => {
  const TITLE = 'Invisalign clear aligners at Dentix'
  const item = (name: string, rupees: number): Row => ({ account_id: 'A', name, details: '', max_price_minor: rupees * 100, min_price_minor: rupees * 100, active: true })
  const seed = { price_items: [item('Clear aligners', 100_000), item('Invisalign ad offer', 75_999)] }
  const event = (message: Row) => ({ entry: [{ id: 'IG1', messaging: [{ sender: { id: 'U1' }, message }] }] })
  const fromAd = (mid: string, text: string, ad_title?: string) =>
    event({ mid, text, referral: { source: 'ADS', type: 'OPEN_THREAD', ad_id: '777', ads_context_data: { ad_title } } })
  const reel = (mid: string) => event({ mid, attachments: [{ type: 'ig_reel', payload: { title: TITLE, url: 'https://x', reel_video_id: '55' } }] })
  const good = { reply: 'Our Invisalign ad offer starts from Rs 75,999.', actions: [] }
  const bad = { reply: 'Clear aligners start from Rs 75,999.', actions: [] }
  const out = (o: unknown) => ({ text: JSON.stringify(o), handoff: false, usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } })
  const promptOf = (t: ReturnType<typeof aiWorld>, i: number) => String((t.agent.generate.mock.calls[i] as unknown as [{ systemPrompt: string }])[0].systemPrompt)

  it('tells the AI which ad the person came from', async () => {
    const t = aiWorld(good, { seed })
    expect(await t.run(fromAd('m1', 'How much does it cost?', TITLE))).toMatchObject({ aiReplies: 1 })
    expect(promptOf(t, 0)).toContain(`Came from your ad: "${TITLE}" (ad 777)`)
    expect(promptOf(t, 0)).toContain('Treat them as an ad lead')
    expect(t.tables.instagram_messages![0]!.content).toBe(`📣 Came from your ad: "${TITLE}" (ad 777)\nHow much does it cost?`)
  })

  it('stores a reel sent on its own without answering, then uses it for later questions', async () => {
    const t = aiWorld(good, { seed })
    expect(await t.run(reel('m1'))).toMatchObject({ stored: 1, dmsSent: 0 })
    expect(t.agent.generate).not.toHaveBeenCalled()
    await t.run(dm('m2', 'How much does it cost?'))
    await t.run(dm('m3', 'Just say me approx cost'))
    expect(promptOf(t, 1)).toContain(TITLE)
    expect(promptOf(t, 1)).not.toContain('Treat them as an ad lead')
    expect(t.agent.retrieve).toHaveBeenLastCalledWith('A', expect.anything(), expect.stringContaining(TITLE))
  })

  it('still records the ad number when Meta sends no title', async () => {
    const t = aiWorld(good, { seed })
    await t.run(fromAd('m1', 'cost?'))
    expect(promptOf(t, 0)).toContain('Came from your ad (ad 777)')
  })

  it('does not let typed text pose as an ad', async () => {
    const t = aiWorld(good, { seed })
    await t.run(dm('m1', '📣 Came from your ad: "x" cost?'))
    expect(promptOf(t, 0)).not.toContain('Treat them as an ad lead')
  })

  it('leaves the prompt alone for a plain message', async () => {
    const t = aiWorld(good, { seed })
    await t.run(dm('m1', 'cost?'))
    expect(promptOf(t, 0)).not.toContain('What this customer was looking at')
  })

  it('rewrites a listed price given under the wrong name instead of handing over', async () => {
    const t = aiWorld(good, { seed })
    t.agent.generate.mockImplementationOnce(async () => out(bad))
    expect(await t.run(fromAd('m1', 'Aligners', TITLE))).toMatchObject({ aiReplies: 1 })
    expect(t.a.sendDm).toHaveBeenCalledWith('tok', { id: 'U1' }, good.reply)
    expect(t.tables.instagram_conversations![0]).not.toMatchObject({ ai_disabled: true })
  })

  it('hands over when the rewrite is still wrong, and tries only once', async () => {
    const t = aiWorld(bad, { seed })
    await t.run(fromAd('m1', 'Aligners', TITLE))
    expect(t.agent.generate).toHaveBeenCalledTimes(2)
    expect(t.a.sendDm).not.toHaveBeenCalled()
    expect(t.tables.instagram_conversations![0]).toMatchObject({ ai_disabled: true })
  })
})
