import { describe, expect, it } from 'vitest'
import { parseFieldInput, slugKey } from './qualification-input'
import { isPresetName, QUALIFICATION_PRESETS } from './qualification-presets'

describe('slugKey', () => {
  it('makes a valid key from a label', () => {
    expect(slugKey('Preferred time')).toBe('preferred_time')
    expect(slugKey('  Which  car?? ')).toBe('which_car')
    expect(slugKey('5 year plan')).toBe('q_5_year_plan')
    expect(slugKey('!!!')).toBe('question')
    expect(slugKey('x'.repeat(80))).toHaveLength(40)
  })
})

describe('parseFieldInput', () => {
  it('reads a text question with sensible defaults', () => {
    expect(parseFieldInput({ label: ' Location ', question: ' Where? ' })).toEqual({
      ok: true,
      value: { key: 'location', label: 'Location', question: 'Where?', kind: 'text', choices: [], required: true, active: true },
    })
  })
  it('reads a choice question from lines or an array, de-duplicating and trimming', () => {
    const a = parseFieldInput({ label: 'Service', kind: 'choice', choices: 'PPF\n ceramic ,PPF\n\n' })
    expect(a.ok && a.value.choices).toEqual(['PPF', 'ceramic'])
    const b = parseFieldInput({ label: 'Service', kind: 'choice', choices: ['A', 'B'] })
    expect(b.ok && b.value.choices).toEqual(['A', 'B'])
  })
  it('rejects a choice question with fewer than two or more than ten options, or a long one', () => {
    expect(parseFieldInput({ label: 'T', kind: 'choice', choices: ['only'] }).ok).toBe(false)
    expect(parseFieldInput({ label: 'T', kind: 'choice', choices: Array.from({ length: 11 }, (_, i) => `o${i}`) }).ok).toBe(false)
    expect(parseFieldInput({ label: 'T', kind: 'choice', choices: ['a', 'b'.repeat(41)] }).ok).toBe(false)
    expect(parseFieldInput({ label: 'T', kind: 'choice', choices: ['a', 5] }).ok).toBe(false)
  })
  it('drops options for text and yes/no questions', () => {
    const r = parseFieldInput({ label: 'T', kind: 'yesno', choices: ['a', 'b'] })
    expect(r.ok && r.value.choices).toEqual([])
  })
  it('rejects bad labels, kinds, flags, keys and shapes', () => {
    for (const bad of [null, 'x', { label: '  ' }, { label: 'x'.repeat(61) }, { label: 'x', question: 'q'.repeat(201) }, { label: 'x', kind: 'number' },
      { label: 'x', required: 'yes' }, { label: 'x', active: 1 }, { label: 'x', key: 'Bad Key' }]) {
      expect(parseFieldInput(bad).ok).toBe(false)
    }
  })
  it('keeps a valid explicit key', () => {
    const r = parseFieldInput({ label: 'x', key: 'custom_key' })
    expect(r.ok && r.value.key).toBe('custom_key')
  })
})

describe('presets', () => {
  it('only contain valid, unique keys within a preset, and only supported kinds', () => {
    for (const [name, list] of Object.entries(QUALIFICATION_PRESETS)) {
      const keys = list.map((f) => f.key)
      expect(new Set(keys).size, name).toBe(keys.length)
      for (const f of list) {
        expect(f.key).toMatch(/^[a-z][a-z0-9_]{0,39}$/)
        expect(['text', 'yesno']).toContain(f.kind)
        expect(f.question.length).toBeLessThanOrEqual(200)
        expect(f.label.length).toBeLessThanOrEqual(60)
      }
    }
    expect(isPresetName('detailing')).toBe(true)
    expect(isPresetName('clinic')).toBe(false)
    expect(isPresetName('nope')).toBe(false)
    expect(isPresetName(null)).toBe(false)
  })
})
