import { describe, expect, it } from 'vitest'
import { fakeDb } from '@/lib/instagram/fake-db.test-util'
import { loadAllowedStages, readAgenticReply, runQualificationActions, withQualification } from './agentic-reply'
import { EMPTY_QUALIFICATION } from '@/lib/agent/qualification-store'

const A = 'acct-a'

function seed(allowed: string[]) {
  return {
    ai_configs: [{ account_id: A, allow_stage_ids: allowed }],
    pipelines: [{ id: 'pipe-a', account_id: A }, { id: 'pipe-b', account_id: 'acct-b' }],
    pipeline_stages: [
      { id: 'st-new', name: 'New enquiry', pipeline_id: 'pipe-a' },
      { id: 'st-booked', name: 'Consultation booked', pipeline_id: 'pipe-a' },
      { id: 'st-foreign', name: 'Foreign', pipeline_id: 'pipe-b' },
    ],
    deals: [{ id: 'deal-1', account_id: A, contact_id: 'c1', pipeline_id: 'pipe-a', stage_id: 'st-new', status: 'open' }],
  }
}

describe('WhatsApp AI deal moves', () => {
  it('loads only allowed stages that belong to this business', async () => {
    const f = fakeDb(seed(['st-booked', 'st-foreign']))
    const menu = await loadAllowedStages(f.db, A)
    expect(menu.stages.map((s) => s.name)).toEqual(['Consultation booked'])
  })

  it('is empty when nothing is allowed', async () => {
    const f = fakeDb(seed([]))
    expect((await loadAllowedStages(f.db, A)).stages).toEqual([])
  })

  it('offers move_deal in the prompt only with a menu', async () => {
    const f = fakeDb(seed(['st-booked']))
    const menu = await loadAllowedStages(f.db, A)
    expect(withQualification('base', [], EMPTY_QUALIFICATION, null, menu)).toContain('"move_deal"')
    expect(withQualification('base', [], EMPTY_QUALIFICATION, null)).not.toContain('"move_deal"')
  })

  it('moves the contact’s open deal to an allowed stage', async () => {
    const f = fakeDb(seed(['st-booked']))
    const menu = await loadAllowedStages(f.db, A)
    const out = readAgenticReply('{"reply":"Booked!","actions":[{"type":"move_deal","stage":"consultation booked"}]}', false, [], null, menu)
    await runQualificationActions(f.db, { accountId: A, contactId: 'c1', fields: [], decision: out.decision })
    expect(f.tables.deals[0].stage_id).toBe('st-booked')
    expect(out.text).toBe('Booked!')
  })

  it('ignores a stage that is not allowed', async () => {
    const f = fakeDb(seed(['st-booked']))
    const menu = await loadAllowedStages(f.db, A)
    const out = readAgenticReply('{"reply":"ok","actions":[{"type":"move_deal","stage":"New enquiry"}]}', false, [], null, menu)
    await runQualificationActions(f.db, { accountId: A, contactId: 'c1', fields: [], decision: out.decision })
    expect(f.tables.deals[0].stage_id).toBe('st-new')
  })
})

it('records a refusal the AI recognised in a WhatsApp chat', async () => {
  const f = fakeDb({ nurture_contacts: [{ id: 'n1', account_id: A, channel: 'whatsapp', conversation_id: 'cv1', contact_id: 'c1', opted_out: false }] })
  const out = readAgenticReply('{"reply":"No problem!","actions":[{"type":"mark_refusal","level":"soft"}]}', false, [])
  await runQualificationActions(f.db, { accountId: A, contactId: 'c1', fields: [], decision: out.decision, conversationId: 'cv1' })
  expect(f.tables.nurture_contacts![0]).toMatchObject({ refusal: 'soft', opted_out: false })
  expect(out.text).toBe('No problem!')
})
