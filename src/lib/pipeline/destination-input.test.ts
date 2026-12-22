import { describe, expect, it } from 'vitest'
import { MAX_AI_STAGES, parseLeadPipelineSettings } from './destination-input'

const P = '11111111-1111-4111-8111-111111111111'
const S = '22222222-2222-4222-8222-222222222222'
const S2 = '33333333-3333-4333-8333-333333333333'

describe('parseLeadPipelineSettings', () => {
  it('accepts a pipeline, stage and AI stages', () => {
    expect(parseLeadPipelineSettings({ leadPipelineId: P, leadStageId: S, aiStageIds: [S2, S2] })).toEqual({
      ok: true,
      value: { leadPipelineId: P, leadStageId: S, aiStageIds: [S2] },
    })
  })

  it('accepts clearing everything', () => {
    expect(parseLeadPipelineSettings({ leadPipelineId: null, leadStageId: '' })).toEqual({
      ok: true,
      value: { leadPipelineId: null, leadStageId: null, aiStageIds: [] },
    })
  })

  it('needs both pipeline and stage, or neither', () => {
    expect(parseLeadPipelineSettings({ leadPipelineId: P, leadStageId: null }).ok).toBe(false)
    expect(parseLeadPipelineSettings({ leadPipelineId: null, leadStageId: S }).ok).toBe(false)
  })

  it('rejects ids that are not UUIDs', () => {
    expect(parseLeadPipelineSettings({ leadPipelineId: 'x', leadStageId: S }).ok).toBe(false)
    expect(parseLeadPipelineSettings({ aiStageIds: ['nope'] }).ok).toBe(false)
    expect(parseLeadPipelineSettings({ aiStageIds: 'nope' }).ok).toBe(false)
  })

  it('caps the AI stage list', () => {
    const many = Array.from({ length: MAX_AI_STAGES + 1 }, (_, i) => `${String(i).padStart(8, '0')}-2222-4222-8222-222222222222`)
    expect(parseLeadPipelineSettings({ aiStageIds: many }).ok).toBe(false)
  })

  it('rejects a missing body', () => {
    expect(parseLeadPipelineSettings(null).ok).toBe(false)
  })
})
