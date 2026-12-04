import { describe, expect, it } from 'vitest'
import { AI_SETTINGS_DEFAULTS, parseAiSettings } from './ai-settings-input'

const P = '11111111-1111-1111-1111-111111111111', S = '22222222-2222-2222-2222-222222222222'

describe('parseAiSettings', () => {
  it('keeps valid settings and trims the owner text', () => {
    expect(parseAiSettings({ enabled: true, max_replies: 8, ask_phone: false, goal: '  book a slot ', guardrails: ' no discounts ', lead_pipeline_id: P, lead_stage_id: S, lead_tag_id: P })).toEqual({
      ok: true,
      value: { enabled: true, max_replies: 8, ask_phone: false, goal: 'book a slot', guardrails: 'no discounts', lead_pipeline_id: P, lead_stage_id: S, lead_tag_id: P, allow_tag_ids: [], allow_stage_ids: [], mode: 'auto', nurture_enabled: true },
    })
  })
  it('defaults safely: off unless explicitly enabled, asking for the phone number on', () => {
    expect(parseAiSettings({ max_replies: 6 })).toEqual({ ok: true, value: { ...AI_SETTINGS_DEFAULTS } })
  })
  it('validates the reply cap and requires a pipeline and stage together', () => {
    for (const bad of [0, 21, 2.5, 'x', undefined]) expect(parseAiSettings({ max_replies: bad })).toEqual({ ok: false, error: 'max_replies' })
    expect(parseAiSettings({ max_replies: 3, lead_pipeline_id: P })).toEqual({ ok: false, error: 'pipeline_stage' })
    expect(parseAiSettings({ max_replies: 3, lead_tag_id: 'junk' })).toMatchObject({ ok: true, value: { lead_tag_id: null } })
  })
  it('caps the goal and rules length', () => {
    const r = parseAiSettings({ max_replies: 3, goal: 'g'.repeat(900), guardrails: 'r'.repeat(900) })
    expect(r.ok && r.value.goal).toHaveLength(500)
    expect(r.ok && r.value.guardrails).toHaveLength(800)
  })
  it('reads the reply mode: approve-first only when asked, automatic otherwise', () => {
    expect(parseAiSettings({ max_replies: 3, mode: 'approve' })).toMatchObject({ ok: true, value: { mode: 'approve' } })
    for (const m of ['auto', 'nonsense', undefined, 5]) expect(parseAiSettings({ max_replies: 3, mode: m })).toMatchObject({ ok: true, value: { mode: 'auto' } })
  })
})
