import { describe, expect, it, vi } from 'vitest'
import { fakeDb } from '@/lib/instagram/fake-db.test-util'
import { isAiPaused, loadAiControls, logAiActivity, parsePauseInput, setAiPaused } from './controls'
import type { SupabaseClient } from '@supabase/supabase-js'

const A = 'acc-1'

describe('isAiPaused', () => {
  it('is not paused when there is no row', async () => {
    expect(await isAiPaused(fakeDb().db, A)).toBe(false)
  })

  it('is paused only for the account that paused', async () => {
    const d = fakeDb({ ai_controls: [{ account_id: A, paused: true }] })
    expect(await isAiPaused(d.db, A)).toBe(true)
    expect(await isAiPaused(d.db, 'acc-2')).toBe(false)
  })

  it('treats a paused:false row as running', async () => {
    expect(await isAiPaused(fakeDb({ ai_controls: [{ account_id: A, paused: false }] }).db, A)).toBe(false)
  })

  const failing = (code: string) =>
    ({
      from: () => ({
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { code, message: 'boom' } }) }) }),
      }),
    }) as unknown as SupabaseClient

  it('fails CLOSED on an unknown read error', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await isAiPaused(failing('XX000'), A)).toBe(true)
    spy.mockRestore()
  })

  it('does not pause everything when the table has not been created yet', async () => {
    expect(await isAiPaused(failing('42P01'), A)).toBe(false)
    expect(await isAiPaused(failing('PGRST205'), A)).toBe(false)
  })
})

describe('parsePauseInput', () => {
  it('needs a boolean', () => {
    expect(parsePauseInput(null)).toBeNull()
    expect(parsePauseInput({ paused: 'yes' })).toBeNull()
    expect(parsePauseInput({})).toBeNull()
  })
  it('trims and caps the reason, and drops it on resume', () => {
    expect(parsePauseInput({ paused: true, reason: '  wrong prices  ' })).toEqual({ paused: true, reason: 'wrong prices' })
    expect(parsePauseInput({ paused: true, reason: 'x'.repeat(500) })?.reason).toHaveLength(300)
    expect(parsePauseInput({ paused: false, reason: 'ignored' })).toEqual({ paused: false, reason: '' })
    expect(parsePauseInput({ paused: true })).toEqual({ paused: true, reason: '' })
  })
})

describe('setAiPaused', () => {
  it('pauses, records who and when, and logs it', async () => {
    const d = fakeDb()
    const ok = await setAiPaused(d.db, { accountId: A, userId: 'u1', input: { paused: true, reason: 'check prices' }, now: new Date('2026-01-01T10:00:00Z') })
    expect(ok).toBe(true)
    expect(d.tables.ai_controls).toHaveLength(1)
    expect(d.tables.ai_controls![0]).toMatchObject({ account_id: A, paused: true, paused_by: 'u1', reason: 'check prices', paused_at: '2026-01-01T10:00:00.000Z' })
    expect(d.tables.ai_activity![0]).toMatchObject({ account_id: A, channel: 'system', kind: 'paused', detail: 'check prices' })
    expect(await isAiPaused(d.db, A)).toBe(true)
  })

  it('resumes on the same row and clears who and when', async () => {
    const d = fakeDb()
    await setAiPaused(d.db, { accountId: A, userId: 'u1', input: { paused: true, reason: 'x' } })
    await setAiPaused(d.db, { accountId: A, userId: 'u2', input: { paused: false, reason: '' } })
    expect(d.tables.ai_controls).toHaveLength(1)
    expect(d.tables.ai_controls![0]).toMatchObject({ paused: false, paused_at: null, paused_by: null, reason: '' })
    expect(d.tables.ai_activity!.map((r) => r.kind)).toEqual(['paused', 'resumed'])
    expect(await loadAiControls(d.db, A)).toEqual({ paused: false, pausedAt: null, reason: '' })
  })

  it('reports a failed write instead of pretending it worked', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const db = { from: () => ({ upsert: async () => ({ error: { message: 'denied' } }) }) } as unknown as SupabaseClient
    expect(await setAiPaused(db, { accountId: A, userId: 'u1', input: { paused: true, reason: '' } })).toBe(false)
    spy.mockRestore()
  })
})

describe('logAiActivity', () => {
  it('stores the entry with a capped detail', async () => {
    const d = fakeDb()
    await logAiActivity(d.db, { accountId: A, channel: 'whatsapp', kind: 'reply', detail: 'y'.repeat(400), contactId: 'c1' })
    expect(d.tables.ai_activity![0]).toMatchObject({ channel: 'whatsapp', kind: 'reply', contact_id: 'c1' })
    expect((d.tables.ai_activity![0]!.detail as string).length).toBe(300)
  })

  it('never throws when the write fails', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const db = { from: () => ({ insert: async () => { throw new Error('down') } }) } as unknown as SupabaseClient
    await expect(logAiActivity(db, { accountId: A, channel: 'call', kind: 'blocked' })).resolves.toBeUndefined()
    spy.mockRestore()
  })
})
