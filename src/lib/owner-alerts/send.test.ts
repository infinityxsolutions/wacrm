import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { sendOwnerAlert } from './send'

type Row = Record<string, unknown>

/**
 * A tiny in-memory stand-in for the Supabase query builder: enough of
 * select / eq / in / contains / order / limit / maybeSingle / single /
 * insert / update for the sender, with a unique (recipient_id, dedupe_key)
 * rule on owner_alert_log like the real index.
 */
function fakeDb(tables: Record<string, Row[]>) {
  let nextId = 1
  const from = (table: string) => {
    const filters: ((r: Row) => boolean)[] = []
    let mode: 'select' | 'insert' | 'update' = 'select'
    let payload: Row | null = null
    let limitN: number | null = null
    const rows = () => (tables[table] ??= [])
    const run = () => {
      if (mode === 'insert') {
        const row = { id: `id-${nextId++}`, ...payload } as Row
        if (table === 'owner_alert_log' && rows().some((r) => r.recipient_id === row.recipient_id && r.dedupe_key === row.dedupe_key)) {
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
    const builder: Record<string, unknown> = {
      select: () => builder,
      insert: (p: Row) => ((mode = 'insert'), (payload = p), builder),
      update: (p: Row) => ((mode = 'update'), (payload = p), builder),
      eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), builder),
      in: (k: string, v: unknown[]) => (filters.push((r) => v.includes(r[k])), builder),
      contains: (k: string, v: unknown[]) => (filters.push((r) => v.every((x) => (r[k] as unknown[]).includes(x))), builder),
      order: () => builder,
      limit: (n: number) => ((limitN = n), builder),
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
    return builder
  }
  return { from } as unknown as SupabaseClient
}

const approved = (name: string) => ({
  id: `t-${name}`,
  user_id: 'u1',
  account_id: 'acc-1',
  name,
  language: 'en',
  status: 'APPROVED',
  category: 'Utility',
  body_text: 'x {{1}} y',
  buttons: [{ type: 'URL', text: 'Open in GrowthXAi', url: 'https://g.example/inbox?c={{1}}' }],
})

function setup(overrides: Partial<Record<string, Row[]>> = {}) {
  const tables: Record<string, Row[]> = {
    owner_alert_recipients: [
      { id: 'r1', account_id: 'acc-1', name: 'Owner', phone: '919876543210', events: ['new_lead', 'booking'], enabled: true },
      { id: 'r2', account_id: 'acc-1', name: 'Manager', phone: '919876543211', events: ['booking'], enabled: true },
      { id: 'r3', account_id: 'acc-1', name: 'Off', phone: '919876543212', events: ['new_lead'], enabled: false },
      { id: 'r4', account_id: 'acc-2', name: 'Other business', phone: '919876543213', events: ['new_lead'], enabled: true },
    ],
    whatsapp_config: [{ account_id: 'acc-1', phone_number_id: 'pn-1', access_token: 'enc' }],
    message_templates: [approved('owner_new_lead'), approved('owner_new_booking')],
    accounts: [{ id: 'acc-1', name: 'Dentix' }],
    contacts: [{ id: 'c1', name: 'Fatima', phone: '919999999999' }],
    conversations: [{ id: 'conv-1', account_id: 'acc-1', contact_id: 'c1' }],
    owner_alert_log: [],
    ...overrides,
  }
  const send = vi.fn(async () => ({ messageId: 'wamid.1' }))
  const deps = { db: fakeDb(tables), send, decryptToken: () => 'token' } as unknown as Parameters<typeof sendOwnerAlert>[0]
  return { tables, send, deps }
}

const newLead = { event: 'new_lead' as const, contactId: 'c1', source: 'whatsapp_ad', askedAbout: 'Invisalign' }

describe('sendOwnerAlert', () => {
  it('sends to every enabled number of this business that wants the alert, and logs it', async () => {
    const { tables, send, deps } = setup()
    const r = await sendOwnerAlert(deps, 'acc-1', newLead)
    expect(r).toMatchObject({ sent: 1, failed: 0 })
    expect(send).toHaveBeenCalledTimes(1)
    const args = (send.mock.calls[0] as unknown[])[0] as Record<string, unknown>
    expect(args).toMatchObject({ phoneNumberId: 'pn-1', accessToken: 'token', to: '919876543210', templateName: 'owner_new_lead', language: 'en' })
    expect(args.messageParams).toEqual({
      body: ['Dentix', 'Fatima', '+919999999999', 'Invisalign', 'WhatsApp ad'],
      buttonParams: { 0: 'conv-1' },
    })
    expect(tables.owner_alert_log).toEqual([
      expect.objectContaining({ recipient_id: 'r1', event: 'new_lead', dedupe_key: 'new_lead:c1', status: 'sent', wa_message_id: 'wamid.1' }),
    ])
  })

  it('never sends the same alert twice to a number', async () => {
    const { send, deps } = setup()
    await sendOwnerAlert(deps, 'acc-1', newLead)
    const again = await sendOwnerAlert(deps, 'acc-1', newLead)
    expect(again).toMatchObject({ sent: 0, skipped: 1 })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('reaches several numbers for a booking', async () => {
    const { send, deps } = setup()
    const r = await sendOwnerAlert(deps, 'acc-1', {
      event: 'booking',
      contactId: 'c1',
      appointmentId: 'a1',
      service: 'Invisalign assessment',
      startsAt: new Date('2026-12-26T05:30:00Z'),
      timezone: 'Asia/Kolkata',
    })
    expect(r.sent).toBe(2)
    expect(send.mock.calls.map((c) => ((c as unknown[])[0] as { to: string }).to).sort()).toEqual(['919876543210', '919876543211'])
  })

  it('logs a skip and sends nothing while the template is not approved', async () => {
    const { tables, send, deps } = setup({ message_templates: [{ ...approved('owner_new_lead'), status: 'PENDING' }] })
    const r = await sendOwnerAlert(deps, 'acc-1', newLead)
    expect(r).toMatchObject({ sent: 0, skipped: 1, reason: 'template_not_approved' })
    expect(send).not.toHaveBeenCalled()
    expect(tables.owner_alert_log[0]).toMatchObject({ status: 'skipped' })
  })

  it('does nothing when the business has no WhatsApp connected', async () => {
    const { send, deps } = setup({ whatsapp_config: [] })
    expect(await sendOwnerAlert(deps, 'acc-1', newLead)).toMatchObject({ reason: 'whatsapp_not_configured' })
    expect(send).not.toHaveBeenCalled()
  })

  it('does nothing when nobody wants this alert', async () => {
    const { deps } = setup()
    expect(
      await sendOwnerAlert(deps, 'acc-1', { event: 'needs_reply', contactId: 'c1', reason: 'handoff', occurrence: '2026-12-25' }),
    ).toMatchObject({ reason: 'no_recipients' })
  })

  it('records a failed send with the reason and keeps going', async () => {
    const { tables, send, deps } = setup()
    send.mockRejectedValueOnce(new Error('Meta API error: 131026 message undeliverable'))
    const r = await sendOwnerAlert(deps, 'acc-1', newLead)
    expect(r).toMatchObject({ sent: 0, failed: 1 })
    expect(tables.owner_alert_log[0]).toMatchObject({ status: 'failed', detail: 'Meta API error: 131026 message undeliverable' })
  })

  it('never throws, even when the database is unreachable', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const r = await sendOwnerAlert({ db: {} as SupabaseClient }, 'acc-1', newLead)
    expect(r.failed).toBe(1)
    spy.mockRestore()
  })

  it('alerts about an Instagram or Messenger chat that has no contact yet', async () => {
    const { tables, send, deps } = setup()
    const r = await sendOwnerAlert(deps, 'acc-1', {
      event: 'new_lead',
      contactId: '',
      source: 'instagram',
      askedAbout: 'Price for aligners?',
      leadName: '@fatima.k',
      refKey: 'instagram:ig-1',
    })
    expect(r.sent).toBe(1)
    const args = (send.mock.calls[0] as unknown[])[0] as { messageParams: { body: string[] } }
    expect(args.messageParams.body).toEqual(['Dentix', '@fatima.k', 'not shared yet', 'Price for aligners?', 'Instagram'])
    expect(tables.owner_alert_log[0]).toMatchObject({ contact_id: null, dedupe_key: 'new_lead:instagram:ig-1' })
  })

  it('sends a test to one number with sample details and no contact', async () => {
    const { tables, send, deps } = setup()
    const r = await sendOwnerAlert(
      deps,
      'acc-1',
      { event: 'new_lead', contactId: '', source: 'whatsapp', askedAbout: 'a test' },
      { onlyRecipientId: 'r2', logEvent: 'test', dedupeKeyOverride: 'test:1', contextOverride: { contactName: 'Test lead', contactPhone: '910000000000' } },
    )
    expect(r.sent).toBe(1)
    expect(((send.mock.calls[0] as unknown[])[0] as { to: string }).to).toBe('919876543211')
    expect(tables.owner_alert_log[0]).toMatchObject({ event: 'test', contact_id: null, dedupe_key: 'test:1' })
  })
})
