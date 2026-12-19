import { describe, expect, it, vi } from 'vitest'
import { createInstagram, InstagramNotConfiguredError } from './index'
import { classifyFailure } from './instagram.client'
import { keywordMatches, pickAutomation, type AutomationRule } from './matching'
import { createOAuthState, verifyOAuthState } from './oauth-state'
import { verifyInstagramSignature, verifyTokenMatches } from './signature'
import crypto from 'node:crypto'

const rule = (over: Partial<AutomationRule>): AutomationRule => ({
  id: 'r', trigger_source: 'dm', trigger_type: 'keyword', trigger_value: 'hello', media_id: null,
  reply_mode: 'both', dm_message: 'Hi!', public_replies: [], is_active: true,
  capture_phone: false, capture_prompt: '', capture_thanks: '', lead_pipeline_id: null, lead_stage_id: null, lead_tag_id: null, require_follow: false, follow_prompt: '', ...over,
})

describe('keywordMatches', () => {
  it('matches whole words, case-insensitively, in any script', () => {
    expect(keywordMatches('hello, price', 'Hello there')).toBe(true)
    expect(keywordMatches('hi', 'this is it')).toBe(false)
    expect(keywordMatches('price', 'what is the PRICE?')).toBe(true)
    expect(keywordMatches('कीमत', 'इसकी कीमत क्या है')).toBe(true)
    expect(keywordMatches('c++', 'learn c++ today')).toBe(true)
    expect(keywordMatches('', 'anything')).toBe(false)
  })
})

describe('pickAutomation', () => {
  it('answers a DM with a keyword rule first, then a catch-all, and ignores inactive rules', () => {
    const rules = [rule({ id: 'any', trigger_type: 'any', trigger_value: '' }), rule({ id: 'kw', trigger_value: 'price' }), rule({ id: 'off', trigger_value: 'price', is_active: false })]
    expect(pickAutomation(rules, 'dm', 'what is the price')?.id).toBe('kw')
    expect(pickAutomation(rules, 'dm', 'random')?.id).toBe('any')
    expect(pickAutomation([rule({ trigger_value: 'x' })], 'dm', 'nothing')).toBeNull()
  })

  it('prefers a rule for the exact post over a global one, and never mixes DM and comment rules', () => {
    const rules = [
      rule({ id: 'global', trigger_source: 'comment', trigger_value: 'link' }),
      rule({ id: 'post-kw', trigger_source: 'comment', trigger_value: 'link', media_id: 'M1' }),
      rule({ id: 'post-any', trigger_source: 'comment', trigger_type: 'any', trigger_value: '', media_id: 'M1' }),
      rule({ id: 'dm', trigger_source: 'dm', trigger_value: 'link' }),
    ]
    expect(pickAutomation(rules, 'comment', 'send link', 'M1')?.id).toBe('post-any')
    expect(pickAutomation(rules.slice(0, 2), 'comment', 'send link', 'M1')?.id).toBe('post-kw')
    expect(pickAutomation(rules, 'comment', 'send link', 'M2')?.id).toBe('global')
    expect(pickAutomation(rules, 'comment', 'nothing', 'M2')).toBeNull()
  })
})

describe('OAuth state', () => {
  const secret = 'app-secret'
  it('round-trips and binds to the account and user', () => {
    const t = createOAuthState({ accountId: 'A', userId: 'U' }, secret)
    expect(verifyOAuthState(t, secret)).toEqual({ accountId: 'A', userId: 'U' })
  })
  it('rejects tampering, a wrong secret, expiry and junk', () => {
    const now = 1_000_000
    const t = createOAuthState({ accountId: 'A', userId: 'U' }, secret, now)
    const [payload, sig] = t.split('.')
    const forged = Buffer.from(JSON.stringify({ a: 'OTHER', u: 'U', e: now + 1000 })).toString('base64url')
    expect(verifyOAuthState(`${forged}.${sig}`, secret, now)).toBeNull()
    expect(verifyOAuthState(t, 'other-secret', now)).toBeNull()
    expect(verifyOAuthState(t, secret, now + 11 * 60 * 1000)).toBeNull()
    expect(verifyOAuthState(`${payload}.${sig}.x`, secret, now)).toBeNull()
    expect(verifyOAuthState(null, secret)).toBeNull()
    expect(verifyOAuthState('nonsense', secret)).toBeNull()
  })
})

describe('signatures', () => {
  const body = '{"object":"instagram"}'
  const sign = (s: string) => 'sha256=' + crypto.createHmac('sha256', s).update(body).digest('hex')
  it('accepts the Instagram or Meta app secret and rejects everything else', () => {
    expect(verifyInstagramSignature(body, sign('ig'), { INSTAGRAM_APP_SECRET: 'ig' })).toBe(true)
    expect(verifyInstagramSignature(body, sign('meta'), { INSTAGRAM_APP_SECRET: 'ig', META_APP_SECRET: 'meta' })).toBe(true)
    expect(verifyInstagramSignature(body, sign('x'), { INSTAGRAM_APP_SECRET: 'ig' })).toBe(false)
    expect(verifyInstagramSignature(body + ' ', sign('ig'), { INSTAGRAM_APP_SECRET: 'ig' })).toBe(false)
    expect(verifyInstagramSignature(body, null, { INSTAGRAM_APP_SECRET: 'ig' })).toBe(false)
    expect(verifyInstagramSignature(body, sign('ig'), {})).toBe(false)
  })
  it('checks the verify token in constant time', () => {
    expect(verifyTokenMatches('tok', 'tok')).toBe(true)
    expect(verifyTokenMatches('tok', 'bad')).toBe(false)
    expect(verifyTokenMatches(undefined, 'tok')).toBe(false)
    expect(verifyTokenMatches('tok', null)).toBe(false)
  })
})

describe('Instagram client', () => {
  const env = { INSTAGRAM_APP_ID: 'id', INSTAGRAM_APP_SECRET: 'sec' }
  it('is a no-op without credentials', () => {
    const api = createInstagram({})
    expect(api.enabled).toBe(false)
    expect(() => api.authorizeUrl('s', 'https://x/cb')).toThrow(InstagramNotConfiguredError)
  })

  it('builds the Business Login URL with all three scopes and the state', () => {
    const url = new URL(createInstagram(env).authorizeUrl('STATE', 'https://app.example/api/instagram/callback'))
    expect(url.origin + url.pathname).toBe('https://www.instagram.com/oauth/authorize')
    expect(url.searchParams.get('state')).toBe('STATE')
    expect(url.searchParams.get('client_id')).toBe('id')
    expect(url.searchParams.get('scope')).toBe('instagram_business_basic,instagram_business_manage_messages,instagram_business_manage_comments')
  })

  it('exchanges a code for a long-lived token, falling back to the short one', async () => {
    const ok = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'short', user_id: 1 }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'long', expires_in: 5000000 }), { status: 200 }))
    expect(await createInstagram(env, { fetch: ok as never }).exchangeCode('c', 'https://x/cb')).toEqual({ accessToken: 'long', expiresIn: 5000000 })

    const fallback = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'short' }), { status: 200 }))
      .mockResolvedValueOnce(new Response('{}', { status: 400 }))
    expect((await createInstagram(env, { fetch: fallback as never }).exchangeCode('c', 'https://x/cb')).accessToken).toBe('short')

    const bad = vi.fn(async () => new Response(JSON.stringify({ error_message: 'Invalid code' }), { status: 400 }))
    await expect(createInstagram(env, { fetch: bad as never }).exchangeCode('c', 'https://x/cb')).rejects.toThrow('Invalid code')
  })

  it('sends a DM or a private reply and a public comment reply, classifying failures', async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ message_id: 'm1' }), { status: 200 }))
    const api = createInstagram(env, { fetch: f as never })
    expect(await api.sendDm('tok', { id: 'U1' }, 'hello')).toEqual({ ok: true, id: 'm1' })
    await api.sendDm('tok', { commentId: 'C1' }, 'hello')
    const bodies = f.mock.calls.map((c) => JSON.parse((c as unknown as [string, RequestInit])[1].body as string))
    expect(bodies[0].recipient).toEqual({ id: 'U1' })
    expect(bodies[1].recipient).toEqual({ comment_id: 'C1' })
    await api.replyToComment('tok', 'C1', 'thanks')
    expect((f.mock.calls[2] as unknown as [string])[0]).toContain('/C1/replies')

    const expired = vi.fn(async () => new Response(JSON.stringify({ error: { code: 190, message: 'expired' } }), { status: 400 }))
    expect((await createInstagram(env, { fetch: expired as never }).sendDm('t', { id: 'U' }, 'x')).failure).toBe('token_invalid')
    expect(classifyFailure({ code: 10, error_subcode: 2534022 })).toBe('window_closed')
    expect(classifyFailure({ code: 1 })).toBe('other')
    const down = vi.fn(async () => { throw new Error('offline') })
    expect(await createInstagram(env, { fetch: down as never }).sendDm('t', { id: 'U' }, 'x')).toMatchObject({ ok: false, error: 'offline' })
  })
})

describe('Instagram sign-in scopes', () => {
  const scopeOf = (url: string) => new URL(url).searchParams.get('scope')

  it('does not ask for the publish permission unless it is switched on', async () => {
    const off = createInstagram({ INSTAGRAM_APP_ID: 'a', INSTAGRAM_APP_SECRET: 's' })
    expect(scopeOf(off.authorizeUrl('st', 'https://x/cb'))).toBe('instagram_business_basic,instagram_business_manage_messages,instagram_business_manage_comments')
  })

  it('adds the publish permission when INSTAGRAM_ENABLE_PUBLISH=true', async () => {
    const on = createInstagram({ INSTAGRAM_APP_ID: 'a', INSTAGRAM_APP_SECRET: 's', INSTAGRAM_ENABLE_PUBLISH: 'true' })
    expect(scopeOf(on.authorizeUrl('st', 'https://x/cb'))).toContain('instagram_business_content_publish')
  })
})
