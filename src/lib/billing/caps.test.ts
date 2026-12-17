import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { callTooLong, commentReplyCap, MAX_AI_CALL_SECONDS, voiceAllowed } from './caps'
import type { Entitlements } from './entitlements'

const ent = (over: Partial<Entitlements> = {}, usage = 0): Entitlements =>
  ({
    is_comped: false,
    writable: true,
    limits: { ai_replies_monthly: 2000, voice_minutes_monthly: 60 },
    usage: { voice_minutes_monthly: usage },
    ...over,
  }) as unknown as Entitlements

const dbWith = (data: unknown, error: unknown = null) => ({ rpc: vi.fn(async () => ({ data, error })) }) as unknown as SupabaseClient

describe('commentReplyCap', () => {
  it('is a quarter of the plan AI replies', () => expect(commentReplyCap(ent())).toBe(500))
  it('is unlimited for comped accounts and when the plan cannot be read', () => {
    expect(commentReplyCap(ent({ is_comped: true }))).toBe(Infinity)
    expect(commentReplyCap(null)).toBe(Infinity)
  })
})

describe('voiceAllowed', () => {
  it('allows while minutes remain', async () => expect(await voiceAllowed(dbWith(ent({}, 10)), 'a')).toBe(true))
  it('refuses once the minutes are used up', async () => expect(await voiceAllowed(dbWith(ent({}, 60)), 'a')).toBe(false))
  it('refuses a read-only account', async () => expect(await voiceAllowed(dbWith(ent({ writable: false })), 'a')).toBe(false))
  it('allows a comped account', async () => expect(await voiceAllowed(dbWith(ent({ is_comped: true }, 999)), 'a')).toBe(true))
  it('carries on when the plan cannot be read', async () => expect(await voiceAllowed(dbWith(null, { message: 'x' }), 'a')).toBe(true))
})

describe('callTooLong', () => {
  const now = new Date('2026-12-12T10:00:00Z')
  const ago = (s: number) => new Date(now.getTime() - s * 1000).toISOString()
  it('is false inside the limit and true past it', () => {
    expect(callTooLong(ago(MAX_AI_CALL_SECONDS - 5), now)).toBe(false)
    expect(callTooLong(ago(MAX_AI_CALL_SECONDS + 5), now)).toBe(true)
  })
  it('is false when the start is unknown or invalid', () => {
    expect(callTooLong(null, now)).toBe(false)
    expect(callTooLong('not a date', now)).toBe(false)
  })
})
