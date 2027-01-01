import { describe, expect, it } from 'vitest'
import { countChats, filterChats, isOnlyReaction, parseChatFilter, sortChats, toChatItem, type ChatFacts } from './unified'

const NOW = Date.parse('2027-01-01T09:00:00Z')
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString()
const item = (patch: Partial<ChatFacts> = {}) =>
  toChatItem(
    { channel: 'instagram', id: 'a', name: '@a', preview: 'hi', lastActivityAt: ago(30), waitingSince: ago(30), handledAt: null, aiOff: false, ...patch },
    NOW,
  )

describe('toChatItem', () => {
  it('needs a person when the AI handed the chat over, and keeps its note', () => {
    expect(item({ waitingSince: ago(1), aiOff: true, handoffNote: 'Wants a refund' })).toMatchObject({
      state: 'needs_person', reason: 'handed_off', note: 'Wants a refund', href: '/instagram?c=a',
    })
  })
  it('needs a person when the AI is off for the chat', () => {
    expect(item({ waitingSince: ago(1), aiOff: true })).toMatchObject({ state: 'needs_person', reason: 'ai_off' })
  })
  it('gives the AI a few minutes, then asks for a person (reply limit reached, a photo, AI paused)', () => {
    expect(item({ waitingSince: ago(2) })).toMatchObject({ state: 'waiting', reason: null })
    expect(item({ waitingSince: ago(30) })).toMatchObject({ state: 'needs_person', reason: 'no_reply' })
  })
  it('is answered once anyone replied, even if the AI had handed it over', () => {
    expect(item({ waitingSince: null, aiOff: true, handoffNote: 'x' })).toMatchObject({ state: 'answered', reason: null, note: null })
  })
  it('stays done until the customer writes again', () => {
    expect(item({ waitingSince: ago(30), handledAt: ago(5) }).state).toBe('answered')
    expect(item({ waitingSince: ago(30), handledAt: ago(60) }).state).toBe('needs_person')
  })
  it('ignores a comment that is only emoji, but not a question mark', () => {
    expect(item({ isComment: true, preview: '💬 Comment: 😍' }).state).toBe('answered')
    expect(item({ isComment: true, preview: '💬 Comment: invisible' }).state).toBe('needs_person')
    expect(isOnlyReaction('??')).toBe(false)
    expect(isOnlyReaction('ధర ఎంత')).toBe(false)
  })
  it('knows when a free reply is no longer allowed', () => {
    expect(item({ waitingSince: ago(23 * 60) }).canReply).toBe(true)
    expect(item({ waitingSince: ago(25 * 60) }).canReply).toBe(false)
    expect(item({ waitingSince: ago(25 * 60), isComment: true }).canReply).toBe(true)
  })
})

describe('lists', () => {
  const list = [
    item({ id: 'old', waitingSince: ago(3000) }),
    item({ id: 'answered', waitingSince: null }),
    item({ id: 'recent', waitingSince: ago(20) }),
    item({ id: 'longer', waitingSince: ago(200), channel: 'whatsapp' }),
    item({ id: 'comment', waitingSince: ago(15), isComment: true, preview: 'aligner' }),
  ]
  it('puts chats that can still be answered first, longest wait on top', () => {
    expect(sortChats(list).map((c) => c.id)).toEqual(['longer', 'recent', 'comment', 'old', 'answered'])
  })
  it('counts and filters per channel', () => {
    expect(countChats(list)).toEqual({ needsPerson: 4, waiting: 0, byChannel: { instagram: 3, whatsapp: 1, comments: 1 } })
    expect(filterChats(list, 'needs_person', 'comments').map((c) => c.id)).toEqual(['comment'])
    expect(filterChats(list, 'all', 'every')).toHaveLength(5)
  })
  it('opens on the chats that need a person', () => {
    expect(parseChatFilter(null)).toBe('needs_person')
    expect(parseChatFilter('all')).toBe('all')
  })
})
