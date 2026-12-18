import { describe, expect, it } from 'vitest'
import { parseAutomationInput } from './automation-input'

const base = { name: ' Price ', trigger_source: 'dm', trigger_type: 'keyword', trigger_value: 'Price, COST,price\nrate', dm_message: ' Rs 499 ' }

describe('parseAutomationInput', () => {
  it('normalises keywords (lower-case, unique, split on commas and lines) and trims text', () => {
    const r = parseAutomationInput(base)
    expect(r).toEqual({
      ok: true,
      value: { name: 'Price', trigger_source: 'dm', trigger_type: 'keyword', trigger_value: 'price,cost,rate', media_id: null, reply_mode: 'both', dm_message: 'Rs 499', public_replies: [],
        capture_phone: false, capture_prompt: '', capture_thanks: '', lead_pipeline_id: null, lead_stage_id: null, lead_tag_id: null, require_follow: false, follow_prompt: '' },
    })
  })

  it('requires a name, a valid source, keywords for keyword rules and a message', () => {
    expect(parseAutomationInput({ ...base, name: '' })).toEqual({ ok: false, error: 'name' })
    expect(parseAutomationInput({ ...base, trigger_source: 'story' })).toEqual({ ok: false, error: 'trigger_source' })
    expect(parseAutomationInput({ ...base, trigger_value: ' , ' })).toEqual({ ok: false, error: 'keywords' })
    expect(parseAutomationInput({ ...base, dm_message: '  ' })).toEqual({ ok: false, error: 'dm_message' })
    expect(parseAutomationInput(null)).toEqual({ ok: false, error: 'name' })
  })

  it('lets a DM rule answer everything but never a comment rule without a post', () => {
    expect(parseAutomationInput({ ...base, trigger_type: 'any', trigger_value: '' }).ok).toBe(true)
    expect(parseAutomationInput({ ...base, trigger_source: 'comment', trigger_type: 'any', trigger_value: '' })).toEqual({ ok: false, error: 'any_needs_post' })
    expect(parseAutomationInput({ ...base, trigger_source: 'comment', trigger_type: 'any', trigger_value: '', media_id: '17900000000000001' }).ok).toBe(true)
  })

  it('validates the post id and applies reply modes only to comments', () => {
    expect(parseAutomationInput({ ...base, trigger_source: 'comment', media_id: 'abc' })).toEqual({ ok: false, error: 'media_id' })
    const pub = parseAutomationInput({ ...base, trigger_source: 'comment', reply_mode: 'public_only', dm_message: '', public_replies: 'Sent!\n\nCheck DMs' })
    expect(pub).toMatchObject({ ok: true, value: { reply_mode: 'public_only', dm_message: '', public_replies: ['Sent!', 'Check DMs'] } })
    const dm = parseAutomationInput({ ...base, reply_mode: 'public_only', public_replies: ['x'] })
    expect(dm).toMatchObject({ ok: true, value: { reply_mode: 'both', public_replies: [] } })
    const dmOnly = parseAutomationInput({ ...base, trigger_source: 'comment', reply_mode: 'dm_only', public_replies: ['x'] })
    expect(dmOnly).toMatchObject({ ok: true, value: { public_replies: [] } })
  })

  it('caps keyword count and reply count', () => {
    const many = Array.from({ length: 40 }, (_, i) => `k${i}`).join(',')
    const r = parseAutomationInput({ ...base, trigger_value: many })
    expect(r.ok && r.value.trigger_value.split(',')).toHaveLength(20)
    const replies = Array.from({ length: 15 }, (_, i) => `r${i}`)
    const c = parseAutomationInput({ ...base, trigger_source: 'comment', public_replies: replies })
    expect(c.ok && c.value.public_replies).toHaveLength(10)
  })
})

const P = '11111111-1111-1111-1111-111111111111', S = '22222222-2222-2222-2222-222222222222', T = '33333333-3333-3333-3333-333333333333'

describe('story sources', () => {
  it('forces a story mention to answer everything and never needs keywords', () => {
    const r = parseAutomationInput({ ...base, trigger_source: 'story_mention', trigger_type: 'keyword', trigger_value: '' })
    expect(r).toMatchObject({ ok: true, value: { trigger_type: 'any', trigger_value: '', media_id: null } })
  })
  it('lets a story reply target one story by id, with keywords or catch-all', () => {
    expect(parseAutomationInput({ ...base, trigger_source: 'story_reply', media_id: '17900000000000001' })).toMatchObject({ ok: true, value: { media_id: '17900000000000001' } })
    expect(parseAutomationInput({ ...base, trigger_source: 'story_reply', trigger_type: 'any', trigger_value: '' }).ok).toBe(true)
    expect(parseAutomationInput({ ...base, trigger_source: 'story_reply', media_id: 'nope' })).toEqual({ ok: false, error: 'media_id' })
  })
  it('keeps comment-only options off story rules', () => {
    const r = parseAutomationInput({ ...base, trigger_source: 'story_reply', reply_mode: 'public_only', public_replies: ['x'] })
    expect(r).toMatchObject({ ok: true, value: { reply_mode: 'both', public_replies: [] } })
  })
})

describe('lead capture settings', () => {
  const cap = { ...base, capture_phone: true, capture_prompt: ' Your number? ', capture_thanks: 'Thanks!', lead_pipeline_id: P, lead_stage_id: S, lead_tag_id: T }
  it('keeps the question, thanks and CRM destination', () => {
    expect(parseAutomationInput(cap)).toMatchObject({
      ok: true,
      value: { capture_phone: true, capture_prompt: 'Your number?', capture_thanks: 'Thanks!', lead_pipeline_id: P, lead_stage_id: S, lead_tag_id: T },
    })
  })
  it('drops CRM settings when capture is off, and ignores malformed ids', () => {
    expect(parseAutomationInput({ ...cap, capture_phone: false })).toMatchObject({ ok: true, value: { capture_phone: false, lead_pipeline_id: null, lead_tag_id: null, capture_prompt: '' } })
    expect(parseAutomationInput({ ...cap, lead_tag_id: 'junk' })).toMatchObject({ ok: true, value: { lead_tag_id: null } })
  })
  it('needs a pipeline and stage together, a DM to attach to, and room in the message', () => {
    expect(parseAutomationInput({ ...cap, lead_stage_id: null })).toEqual({ ok: false, error: 'pipeline_stage' })
    expect(parseAutomationInput({ ...cap, trigger_source: 'comment', reply_mode: 'public_only', dm_message: '' })).toEqual({ ok: false, error: 'capture_needs_dm' })
    expect(parseAutomationInput({ ...cap, dm_message: 'x'.repeat(990) })).toEqual({ ok: false, error: 'too_long' })
  })
  describe('follow gate', () => {
    const base = { name: 'Link', trigger_source: 'comment', trigger_type: 'keyword', trigger_value: 'link', reply_mode: 'both', dm_message: 'Here it is' }

    it('keeps the gate and a trimmed prompt when it is on', () => {
      expect(parseAutomationInput({ ...base, require_follow: true, follow_prompt: '  Follow us first!  ' })).toMatchObject({
        ok: true,
        value: { require_follow: true, follow_prompt: 'Follow us first!' },
      })
    })

    it('drops the prompt when the gate is off', () => {
      expect(parseAutomationInput({ ...base, require_follow: false, follow_prompt: 'ignored' })).toMatchObject({
        ok: true,
        value: { require_follow: false, follow_prompt: '' },
      })
    })

    it('only accepts a real true for the gate, and caps the prompt length', () => {
      expect(parseAutomationInput({ ...base, require_follow: 'yes' })).toMatchObject({ ok: true, value: { require_follow: false } })
      const r = parseAutomationInput({ ...base, require_follow: true, follow_prompt: 'x'.repeat(900) })
      expect(r.ok && r.value.follow_prompt.length).toBe(500)
    })

    it('refuses a gate on a public-only rule, because the gate sends a DM', () => {
      expect(parseAutomationInput({ ...base, reply_mode: 'public_only', require_follow: true })).toEqual({ ok: false, error: 'follow_needs_dm' })
    })
  })
})
