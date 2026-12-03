import { describe, expect, it } from 'vitest'
import { createDraft, parseDraftDecision, supersedePendingDraft } from './drafts'
import { fakeDb } from './fake-db.test-util'

describe('createDraft', () => {
  it('saves one pending draft and retires the older one for the same chat', async () => {
    const f = fakeDb({})
    expect(await createDraft(f.db, { accountId: 'A', conversationId: 'c1', content: 'First reply' })).toBe(true)
    expect(await createDraft(f.db, { accountId: 'A', conversationId: 'c1', content: 'Second reply' })).toBe(true)
    const rows = f.tables.instagram_ai_drafts!
    expect(rows.map((r) => [r.content, r.status])).toEqual([['First reply', 'superseded'], ['Second reply', 'pending']])
  })

  it('keeps chats and businesses apart', async () => {
    const f = fakeDb({})
    await createDraft(f.db, { accountId: 'A', conversationId: 'c1', content: 'A reply' })
    await createDraft(f.db, { accountId: 'A', conversationId: 'c2', content: 'Other chat' })
    await createDraft(f.db, { accountId: 'B', conversationId: 'c1', content: 'Other business' })
    expect(f.tables.instagram_ai_drafts!.filter((r) => r.status === 'pending')).toHaveLength(3)
  })

  it('refuses an empty reply and trims long ones', async () => {
    const f = fakeDb({})
    expect(await createDraft(f.db, { accountId: 'A', conversationId: 'c1', content: '   ' })).toBe(false)
    await createDraft(f.db, { accountId: 'A', conversationId: 'c1', content: 'x'.repeat(1500) })
    expect(String(f.tables.instagram_ai_drafts![0]!.content)).toHaveLength(1000)
  })
})

describe('supersedePendingDraft', () => {
  it('only touches pending drafts of that chat', async () => {
    const f = fakeDb({
      instagram_ai_drafts: [
        { id: '1', account_id: 'A', conversation_id: 'c1', status: 'pending' },
        { id: '2', account_id: 'A', conversation_id: 'c1', status: 'sent' },
        { id: '3', account_id: 'A', conversation_id: 'c2', status: 'pending' },
      ],
    })
    await supersedePendingDraft(f.db, 'A', 'c1')
    expect(f.tables.instagram_ai_drafts!.map((r) => r.status)).toEqual(['superseded', 'sent', 'pending'])
  })
})

describe('parseDraftDecision', () => {
  it('reads send (with or without edited text) and dismiss', () => {
    expect(parseDraftDecision({ action: 'send' })).toEqual({ action: 'send', text: null })
    expect(parseDraftDecision({ action: 'send', text: '  Edited  ' })).toEqual({ action: 'send', text: 'Edited' })
    expect(parseDraftDecision({ action: 'dismiss' })).toEqual({ action: 'dismiss' })
  })
  it('rejects anything else', () => {
    for (const bad of [null, {}, { action: 'approve' }, { action: 'send', text: '   ' }, { action: 'send', text: 5 }]) {
      expect(parseDraftDecision(bad)).toBeNull()
    }
  })
})
