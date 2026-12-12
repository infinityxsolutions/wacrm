import { describe, expect, it } from 'vitest'
import { fakeDb } from '@/lib/instagram/fake-db.test-util'
import { loadAiFeed, FEED_LIMIT } from './feed'

const A = 'acc-1'
const at = (m: number) => new Date(Date.UTC(2026, 0, 1, 10, m)).toISOString()

describe('loadAiFeed', () => {
  it('merges every source, newest first, with contact names', async () => {
    const d = fakeDb({
      contacts: [
        { id: 'c1', account_id: A, name: 'Ravi', phone: '9198' },
        { id: 'c2', account_id: A, name: null, phone: '9199' },
      ],
      ai_activity: [{ id: 'x1', account_id: A, channel: 'whatsapp', kind: 'reply', detail: 'Hello', contact_id: 'c1', created_at: at(5) }],
      instagram_ai_actions: [{ id: 'x2', account_id: A, action: 'handoff', detail: 'asked for a refund', created_at: at(9) }],
      first_touch_log: [{ id: 'x3', account_id: A, contact_id: 'c2', source: 'website', status: 'sent', detail: '', created_at: at(1) }],
      callback_attempts: [{ id: 'x4', account_id: A, contact_id: 'c1', source: 'website', status: 'completed', detail: '', summary: 'Quoted 18000', quote_service: 'ceramic', handed_over: true, created_at: at(7) }],
    })
    const feed = await loadAiFeed(d.db, A)
    expect(feed.map((f) => f.id)).toEqual(['i:x2', 'c:x4', 'a:x1', 'f:x3'])
    expect(feed[0]).toMatchObject({ channel: 'instagram', kind: 'handoff', contact: null })
    expect(feed[1]).toMatchObject({ channel: 'call', kind: 'call_back', contact: 'Ravi' })
    expect(feed[1]!.detail).toContain('handed to a person')
    expect(feed[1]!.detail).toContain('quoted ceramic')
    expect(feed[3]).toMatchObject({ channel: 'whatsapp', kind: 'first_message', contact: '9199', detail: 'website · sent' })
  })

  it("never shows another account's activity", async () => {
    const d = fakeDb({
      ai_activity: [
        { id: 'mine', account_id: A, channel: 'system', kind: 'paused', detail: '', contact_id: null, created_at: at(1) },
        { id: 'theirs', account_id: 'acc-2', channel: 'system', kind: 'paused', detail: '', contact_id: null, created_at: at(2) },
      ],
    })
    expect((await loadAiFeed(d.db, A)).map((f) => f.id)).toEqual(['a:mine'])
  })

  it('is empty when nothing has happened, and caps a busy account', async () => {
    expect(await loadAiFeed(fakeDb().db, A)).toEqual([])
    const many = Array.from({ length: 120 }, (_, i) => ({ id: `r${i}`, account_id: A, channel: 'whatsapp', kind: 'reply', detail: '', contact_id: null, created_at: at(i % 59) }))
    const d = fakeDb({ ai_activity: many })
    expect((await loadAiFeed(d.db, A)).length).toBeLessThanOrEqual(FEED_LIMIT)
  })
})
