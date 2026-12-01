import { describe, expect, it } from 'vitest'
import { parseAutomationInput } from './automation-input'

const base = { name: ' Price ', trigger_source: 'dm', trigger_type: 'keyword', trigger_value: 'Price, COST,price\nrate', dm_message: ' Rs 499 ' }

describe('parseAutomationInput', () => {
  it('normalises keywords (lower-case, unique, split on commas and lines) and trims text', () => {
    const r = parseAutomationInput(base)
    expect(r).toEqual({
      ok: true,
      value: { name: 'Price', trigger_source: 'dm', trigger_type: 'keyword', trigger_value: 'price,cost,rate', media_id: null, reply_mode: 'both', dm_message: 'Rs 499', public_replies: [] },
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
