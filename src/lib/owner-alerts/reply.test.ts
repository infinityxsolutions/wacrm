import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { handleOwnerReply, type OwnerReplyMessage } from './reply'
import { parseOwnerOutcome, ownerNoteText } from './alerts'

type Row = Record<string, unknown>

function fakeDb(tables: Record<string, Row[]>) {
  let nextId = 1
  const from = (table: string) => {
    const filters: ((r: Row) => boolean)[] = []
    let mode: 'select' | 'insert' | 'update' = 'select'
    let payload: Row | null = null
    let limitN: number | null = null
    const rows = () => (tables[table] ??= [])
    const time = (v: unknown) => Date.parse(String(v))
    const run = () => {
      if (mode === 'insert') {
        const row = { id: `id-${nextId++}`, ...payload } as Row
        if (table === 'owner_alert_replies' && rows().some((r) => r.account_id === row.account_id && r.wa_message_id === row.wa_message_id)) {
          return { data: null, error: { code: '23505', message: 'duplicate' } }
        }
        rows().push(row)
        return { data: [row], error: null }
      }
      const matched = rows().filter((r) => filters.every((f) => f(r)))
      if (mode === 'update') {
        for (const r of matched) Object.assign(r, payload)
        return { data: matched, error: null }
      }
      return { data: limitN == null ? matched : matched.slice(0, limitN), error: null }
    }
    const b: Record<string, unknown> = {
      select: () => b,
      insert: (p: Row) => ((mode = 'insert'), (payload = p), b),
      update: (p: Row) => ((mode = 'update'), (payload = p), b),
      eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), b),
      neq: (k: string, v: unknown) => (filters.push((r) => r[k] !== v), b),
      in: (k: string, v: unknown[]) => (filters.push((r) => v.includes(r[k])), b),
      gte: (k: string, v: unknown) => (filters.push((r) => time(r[k]) >= time(v)), b),
      like: (k: string, v: string) => (filters.push((r) => String(r[k]).startsWith(v.replace('%', ''))), b),
      order: () => b,
      limit: (n: number) => ((limitN = n), b),
      maybeSingle: async () => {
        const r = run()
        return { data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data, error: r.error }
      },
      single: async () => {
        const r = run()
        return { data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data, error: r.error }
      },
      then: (resolve: (v: unknown) => unknown) => Promise.resolve(run()).then(resolve),
    }
    return b
  }
  return { from } as unknown as SupabaseClient
}

const NOW = new Date('2026-12-25T11:00:00Z')

function setup() {
  const tables: Record<string, Row[]> = {
    owner_alert_recipients: [
      { id: 'r1', account_id: 'acc-1', name: 'Dr. Shirisha', phone: '917797976565', enabled: true },
      { id: 'r9', account_id: 'acc-2', name: 'Other business', phone: '919999999999', enabled: true },
    ],
    owner_alert_log: [
      { id: 'log-1', account_id: 'acc-1', recipient_id: 'r1', contact_id: 'c1', event: 'new_lead', status: 'sent', wa_message_id: 'wamid.alert1', created_at: '2026-12-25T10:50:00Z' },
      { id: 'log-2', account_id: 'acc-1', recipient_id: 'r1', contact_id: null, event: 'daily_summary', status: 'sent', wa_message_id: 'wamid.summary', created_at: '2026-12-24T15:30:00Z' },
    ],
    owner_alert_replies: [],
    contacts: [{ id: 'c1', account_id: 'acc-1', name: 'Fatima' }],
    accounts: [{ id: 'acc-1', owner_user_id: 'u-owner' }],
    contact_notes: [],
    nurture_contacts: [{ account_id: 'acc-1', contact_id: 'c1', opted_out: false }],
    callback_attempts: [{ account_id: 'acc-1', contact_id: 'c1', status: 'queued' }],
    tasks: [],
    conversations: [{ id: 'conv-1', account_id: 'acc-1', contact_id: 'c1' }],
  }
  const sendText = vi.fn(async () => ({ messageId: 'wamid.ack' }))
  const transcribe = vi.fn(async () => 'She will come on Saturday morning')
  const deps = { db: fakeDb(tables), sendText, transcribe, now: () => NOW } as unknown as Parameters<typeof handleOwnerReply>[0]
  const call = (message: Partial<OwnerReplyMessage>, accountId = 'acc-1') =>
    handleOwnerReply(deps, {
      accountId,
      phoneNumberId: 'pn-1',
      accessToken: 'token',
      message: { id: 'wamid.in1', from: '917797976565', type: 'text', ...message } as OwnerReplyMessage,
    })
  return { tables, sendText, transcribe, call }
}

describe('handleOwnerReply', () => {
  it('marks the lead booked from the button, stops follow-ups and confirms', async () => {
    const { tables, sendText, call } = setup()
    const handled = await call({ type: 'button', button: { text: 'Booked', payload: 'Booked' }, context: { id: 'wamid.alert1' } })
    expect(handled).toBe(true)
    expect(tables.contacts[0]).toMatchObject({ owner_outcome: 'booked' })
    expect(tables.nurture_contacts[0]).toMatchObject({ opted_out: true })
    expect(tables.callback_attempts[0]).toMatchObject({ status: 'skipped' })
    expect(tables.contact_notes[0]).toMatchObject({ contact_id: 'c1', user_id: 'u-owner', account_id: 'acc-1' })
    expect(String(tables.contact_notes[0].note_text)).toContain('booked')
    expect(((sendText.mock.calls[0] as unknown[])[0] as { text: string; to: string }).to).toBe('917797976565')
    expect(((sendText.mock.calls[0] as unknown[])[0] as { text: string }).text).toContain('Fatima is marked as booked')
  })

  it('adds one call-back task, not one per tap', async () => {
    const { tables, call } = setup()
    await call({ id: 'w1', type: 'button', button: { text: 'Call back' }, context: { id: 'wamid.alert1' } })
    await call({ id: 'w2', type: 'button', button: { text: 'Call back' }, context: { id: 'wamid.alert1' } })
    expect(tables.tasks).toHaveLength(1)
    expect(tables.tasks[0]).toMatchObject({ title: 'Call back Fatima', contact_id: 'c1', conversation_id: 'conv-1', status: 'open' })
    expect(tables.nurture_contacts[0]).toMatchObject({ opted_out: false })
  })

  it('saves a typed reply as a note', async () => {
    const { tables, call } = setup()
    expect(await call({ text: { body: 'Spoke to her, she wants Sunday' }, context: { id: 'wamid.alert1' } })).toBe(true)
    expect(tables.contact_notes[0].note_text).toBe('Owner note from Dr. Shirisha on WhatsApp: Spoke to her, she wants Sunday')
    expect(tables.contacts[0].owner_outcome).toBeUndefined()
  })

  it('transcribes a voice note and saves it as text', async () => {
    const { tables, transcribe, call } = setup()
    await call({ type: 'audio', audio: { id: 'media-1' }, context: { id: 'wamid.alert1' } })
    expect(transcribe).toHaveBeenCalledWith({ mediaId: 'media-1', accessToken: 'token' })
    expect(String(tables.contact_notes[0].note_text)).toContain('She will come on Saturday morning')
    expect(tables.owner_alert_replies[0]).toMatchObject({ kind: 'voice', body: 'She will come on Saturday morning' })
  })

  it('counts an unquoted note sent soon after an alert', async () => {
    const { tables, call } = setup()
    expect(await call({ text: { body: 'Not picking up' } })).toBe(true)
    expect(tables.owner_alert_replies[0]).toMatchObject({ contact_id: 'c1', alert_log_id: 'log-1' })
  })

  it('saves a retried webhook once', async () => {
    const { tables, call } = setup()
    await call({ text: { body: 'note' }, context: { id: 'wamid.alert1' } })
    expect(await call({ text: { body: 'note' }, context: { id: 'wamid.alert1' } })).toBe(true)
    expect(tables.contact_notes).toHaveLength(1)
  })

  it('answers a reply on the summary without touching any lead', async () => {
    const { tables, sendText, call } = setup()
    expect(await call({ text: { body: 'ok' }, context: { id: 'wamid.summary' } })).toBe(true)
    expect(tables.contact_notes).toHaveLength(0)
    expect(sendText).toHaveBeenCalledTimes(1)
  })

  it('explains when the alert was about a chat with no lead record yet', async () => {
    const { tables, sendText, call } = setup()
    tables.owner_alert_log.push({ id: 'log-3', account_id: 'acc-1', recipient_id: 'r1', contact_id: null, event: 'new_lead', status: 'sent', wa_message_id: 'wamid.ig', created_at: '2026-12-25T10:55:00Z' })
    expect(await call({ type: 'button', button: { text: 'Booked' }, context: { id: 'wamid.ig' } })).toBe(true)
    expect(tables.contact_notes).toHaveLength(0)
    expect(((sendText.mock.calls[0] as unknown[])[0] as { text: string }).text).toContain("hasn't shared a phone number")
  })

  it('leaves anyone else, and other businesses, to the normal inbox', async () => {
    const { call } = setup()
    expect(await call({ from: '918888888888', text: { body: 'hi' }, context: { id: 'wamid.alert1' } })).toBe(false)
    expect(await call({ from: '919999999999', text: { body: 'hi' }, context: { id: 'wamid.alert1' } })).toBe(false)
  })

  it('leaves an owner chatting with no alert to the normal inbox', async () => {
    const { tables, call } = setup()
    tables.owner_alert_log[0].created_at = '2026-12-25T09:00:00Z' // older than 30 minutes
    expect(await call({ text: { body: 'hello' } })).toBe(false)
    expect(await call({ text: { body: 'hello' }, context: { id: 'wamid.some-other-message' } })).toBe(false)
  })
})

describe('reply helpers', () => {
  it('reads the button labels and typed words', () => {
    expect(parseOwnerOutcome('Booked')).toBe('booked')
    expect(parseOwnerOutcome(' call back ')).toBe('call_back')
    expect(parseOwnerOutcome('Not interested')).toBe('not_interested')
    expect(parseOwnerOutcome('maybe later')).toBeNull()
  })
  it('notes a voice note that could not be transcribed', () => {
    expect(ownerNoteText({ ownerName: '', kind: 'voice', body: '' })).toContain('could not be transcribed')
  })
})
