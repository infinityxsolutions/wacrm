import { describe, it, expect } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { buildConversationContext } from './context'

/** Minimal fake matching the query chain in buildConversationContext:
 *  from().select().eq().eq().order().limit() → { data, error }. */
function fakeDb(rows: unknown[]): SupabaseClient {
  const chain = {
    from: () => chain,
    select: () => chain,
    eq: () => chain,
    order: () => chain,
    limit: () => Promise.resolve({ data: rows, error: null }),
  }
  return chain as unknown as SupabaseClient
}

describe('buildConversationContext', () => {
  it('maps sender_type to role and returns chronological order', async () => {
    // DB returns newest-first (created_at DESC); the fn reverses it.
    const rows = [
      { sender_type: 'customer', content_text: 'third' },
      { sender_type: 'agent', content_text: 'second' },
      { sender_type: 'customer', content_text: 'first' },
    ]
    const out = await buildConversationContext(fakeDb(rows), 'conv-1')
    expect(out).toEqual([
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'second' },
      { role: 'user', content: 'third' },
    ])
  })

  it('treats bot messages as assistant', async () => {
    const out = await buildConversationContext(
      fakeDb([{ sender_type: 'bot', content_text: 'auto reply' }]),
      'conv-1',
    )
    expect(out).toEqual([{ role: 'assistant', content: 'auto reply' }])
  })

  it('drops empty / whitespace-only messages', async () => {
    const out = await buildConversationContext(
      fakeDb([
        { sender_type: 'customer', content_text: '   ' },
        { sender_type: 'customer', content_text: null },
        { sender_type: 'customer', content_text: 'real' },
      ]),
      'conv-1',
    )
    expect(out).toEqual([{ role: 'user', content: 'real' }])
  })

  describe('handledUntil', () => {
    const at = (t: string) => `2026-12-23T${t}:00Z`
    const rows = [
      { sender_type: 'customer', content_text: 'What is the price of aligners?', created_at: at('12:15') },
      { sender_type: 'customer', content_text: 'Book me tomorrow at 5 pm', created_at: at('11:22') },
      { sender_type: 'customer', content_text: 'Cancel it', created_at: at('11:19') },
      { sender_type: 'bot', content_text: 'Booked for 9:30', created_at: at('11:02') },
      { sender_type: 'customer', content_text: '9:30 is fine', created_at: at('11:01') },
    ]
    const texts = async (until: string | null, r = rows) =>
      (await buildConversationContext(fakeDb(r), 'c', 20, until ? new Date(until) : null)).map((m) => m.content)

    it('leaves out an unanswered request the team has already acted on', async () => {
      expect(await texts(at('11:21'))).toEqual(['9:30 is fine', 'Booked for 9:30', 'Book me tomorrow at 5 pm', 'What is the price of aligners?'])
    })
    it('still leaves it out once we have replied to something newer', async () => {
      const later = [
        { sender_type: 'customer', content_text: 'Tomorrow at 5 pm please', created_at: at('12:33') },
        { sender_type: 'bot', content_text: 'Booked for 5 pm. From 1 lakh.', created_at: at('12:32') },
        ...rows,
      ]
      const out = await texts(at('11:21'), later)
      expect(out).not.toContain('Cancel it')
      expect(out).toEqual(expect.arrayContaining(['9:30 is fine', 'Book me tomorrow at 5 pm', 'Tomorrow at 5 pm please']))
    })
    it('keeps everything when nothing was handled', async () => {
      expect(await texts(null)).toHaveLength(5)
    })
    it('always keeps the newest message', async () => {
      expect(await texts(at('13:00'), rows.slice(0, 1))).toEqual(['What is the price of aligners?'])
    })
  })
})
