import { describe, expect, it } from 'vitest'
import { fakeDb } from '@/lib/instagram/fake-db.test-util'
import { loadAgentMenu, matchByName } from './menu'
import { moveDeal, tagContact } from './crm-actions'
import { parseAiSettings } from '@/lib/instagram/ai-settings-input'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

describe('matchByName', () => {
  const items = [{ name: 'Hot lead' }, { name: 'VIP' }]
  it('ignores case and spacing, and returns null for anything else', () => {
    expect(matchByName(items, ' hot   LEAD ')).toBe(items[0])
    expect(matchByName(items, 'vip')).toBe(items[1])
    expect(matchByName(items, 'cold')).toBeNull()
    expect(matchByName(items, '')).toBeNull()
    expect(matchByName(items, 42)).toBeNull()
  })
})

describe('loadAgentMenu', () => {
  it("only returns this business's tags and stages", async () => {
    const f = fakeDb({
      tags: [{ id: id(1), account_id: 'A', name: 'Mine' }, { id: id(2), account_id: 'B', name: 'Theirs' }],
      pipelines: [{ id: id(10), account_id: 'A' }, { id: id(11), account_id: 'B' }],
      pipeline_stages: [
        { id: id(20), pipeline_id: id(10), name: 'Mine stage' },
        { id: id(21), pipeline_id: id(11), name: 'Theirs stage' },
      ],
    })
    const menu = await loadAgentMenu(f.db, 'A', [id(1), id(2)], [id(20), id(21)])
    expect(menu.tags.map((t) => t.name)).toEqual(['Mine'])
    expect(menu.stages.map((s) => s.name)).toEqual(['Mine stage'])
  })
  it('is empty when nothing is allowed', async () => {
    const f = fakeDb({})
    expect(await loadAgentMenu(f.db, 'A', [], [])).toEqual({ tags: [], stages: [] })
  })
})

describe('crm actions', () => {
  it('moves only within the deal pipeline and never reopens a finished deal', async () => {
    const f = fakeDb({
      deals: [
        { id: id(1), account_id: 'A', pipeline_id: id(10), stage_id: id(20), status: 'open' },
        { id: id(2), account_id: 'A', pipeline_id: id(10), stage_id: id(20), status: 'lost' },
      ],
    })
    const stage = { id: id(21), name: 'Hot', pipelineId: id(10) }
    expect((await moveDeal(f.db, { accountId: 'A', dealId: id(1), stage })).ok).toBe(true)
    expect(f.tables.deals![0]!.stage_id).toBe(id(21))
    expect((await moveDeal(f.db, { accountId: 'A', dealId: id(2), stage })).ok).toBe(false)
    expect((await moveDeal(f.db, { accountId: 'A', dealId: id(1), stage: { ...stage, pipelineId: id(99) } })).ok).toBe(false)
    expect((await moveDeal(f.db, { accountId: 'B', dealId: id(1), stage })).ok).toBe(false)
    expect((await moveDeal(f.db, { accountId: 'A', dealId: null, stage })).ok).toBe(false)
  })
  it('refuses to tag without a contact', async () => {
    const f = fakeDb({})
    expect((await tagContact(f.db, { accountId: 'A', contactId: null, tag: { id: id(1), name: 'x' } })).ok).toBe(false)
  })
})

describe('parseAiSettings allow-lists', () => {
  const base = { max_replies: 3 }
  it('accepts up to ten unique ids and drops duplicates', () => {
    const r = parseAiSettings({ ...base, allow_tag_ids: [id(1), id(1), id(2)], allow_stage_ids: [id(3)] })
    expect(r).toMatchObject({ ok: true, value: { allow_tag_ids: [id(1), id(2)], allow_stage_ids: [id(3)] } })
  })
  it('defaults to empty and rejects non-ids and lists over ten', () => {
    expect(parseAiSettings(base)).toMatchObject({ ok: true, value: { allow_tag_ids: [], allow_stage_ids: [] } })
    expect(parseAiSettings({ ...base, allow_tag_ids: ['nope'] })).toEqual({ ok: false, error: 'allow_tag_ids' })
    expect(parseAiSettings({ ...base, allow_stage_ids: Array.from({ length: 11 }, (_, i) => id(i + 1)) })).toEqual({ ok: false, error: 'allow_stage_ids' })
  })
})
