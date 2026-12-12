import { describe, expect, it } from 'vitest'
import { parseDecision } from './decision'
import { outputFormat } from './prompt'
import { findField, normalizeAnswer, renderQualificationPrompt, scoreLead, type QualField } from './qualification'

const f = (over: Partial<QualField> & { key: string }): QualField => ({
  id: over.key, label: over.key, question: '', kind: 'text', choices: [], required: true, ...over,
})
const treatment = f({ key: 'treatment', label: 'Treatment', kind: 'choice', choices: ['Laser hair removal', 'Acne', 'Pigmentation'], question: 'Which treatment are you looking for?' })
const location = f({ key: 'location', label: 'Location' })
const slot = f({ key: 'slot', label: 'Preferred time', required: false })
const fields = [treatment, location, slot]

describe('normalizeAnswer', () => {
  it('matches a choice case-insensitively and returns the owner spelling', () => {
    expect(normalizeAnswer(treatment, ' laser hair removal ')).toBe('Laser hair removal')
    expect(normalizeAnswer(treatment, 'botox')).toBeNull()
  })
  it('reads yes and no, including common words', () => {
    const yn = f({ key: 'x', kind: 'yesno' })
    expect(normalizeAnswer(yn, 'Yes')).toBe('yes')
    expect(normalizeAnswer(yn, 'haan')).toBe('yes')
    expect(normalizeAnswer(yn, 'Nahi')).toBe('no')
    expect(normalizeAnswer(yn, 'maybe')).toBeNull()
  })
  it('trims and caps free text, and rejects empty or non-text', () => {
    expect(normalizeAnswer(location, '  Indiranagar  ')).toBe('Indiranagar')
    expect(normalizeAnswer(location, 'x'.repeat(500))).toHaveLength(200)
    for (const bad of ['', '   ', 5, null, undefined, {}]) expect(normalizeAnswer(location, bad)).toBeNull()
  })
})

describe('findField', () => {
  it('finds by key, then by label, case-insensitively', () => {
    expect(findField(fields, 'treatment')).toBe(treatment)
    expect(findField(fields, ' PREFERRED TIME ')).toBe(slot)
    expect(findField(fields, 'nope')).toBeNull()
    expect(findField(fields, 7)).toBeNull()
  })
})

describe('scoreLead', () => {
  it('is new with no answers and no fields', () => {
    expect(scoreLead(fields, {}, false)).toEqual({ score: 0, status: 'new' })
    expect(scoreLead([], {}, true)).toEqual({ score: 30, status: 'qualifying' })
  })
  it('qualifying while required answers are missing; optional ones do not count', () => {
    expect(scoreLead(fields, { treatment: 'Acne' }, false)).toEqual({ score: 35, status: 'qualifying' })
    expect(scoreLead(fields, { slot: 'evening' }, false)).toEqual({ score: 0, status: 'qualifying' })
  })
  it('qualified once every required answer is in, ready when they want to book', () => {
    const answers = { treatment: 'Acne', location: 'Indiranagar' }
    expect(scoreLead(fields, answers, false)).toEqual({ score: 70, status: 'qualified' })
    expect(scoreLead(fields, answers, true)).toEqual({ score: 100, status: 'ready' })
  })
  it('wanting to book early raises the score but not the status past qualifying', () => {
    expect(scoreLead(fields, { treatment: 'Acne' }, true)).toEqual({ score: 65, status: 'qualifying' })
  })
  it('treats blank saved answers as missing and, with no required fields, scores all fields', () => {
    expect(scoreLead(fields, { treatment: '  ', location: 'x' }, false).status).toBe('qualifying')
    const opt = [f({ key: 'a', required: false }), f({ key: 'b', required: false })]
    expect(scoreLead(opt, { a: '1' }, false)).toEqual({ score: 35, status: 'qualifying' })
    expect(scoreLead(opt, { a: '1', b: '2' }, false)).toEqual({ score: 70, status: 'qualified' })
  })
})

describe('renderQualificationPrompt', () => {
  it('lists what is known, what is missing in order, and the owner phrasing and options', () => {
    const text = renderQualificationPrompt(fields, { treatment: 'Acne' }, false)
    expect(text).toContain('Already known: Treatment: Acne.')
    expect(text).toContain('1. Location (key "location")')
    expect(text).toContain('2. Preferred time (key "slot") [optional]')
    expect(text).toMatch(/ready_to_book/)
    expect(renderQualificationPrompt([treatment], {}, false)).toContain('Options: Laser hair removal, Acne, Pigmentation.')
    expect(renderQualificationPrompt([treatment], {}, false)).toContain('Which treatment are you looking for?')
  })
  it('says everything is known when it is, and notes a booking wish', () => {
    const text = renderQualificationPrompt([location], { location: 'x' }, true)
    expect(text).toContain('Everything is known')
    expect(text).toContain('said they want to book')
  })
  it('is empty with no fields', () => {
    expect(renderQualificationPrompt([], {}, false)).toBe('')
  })
})

describe('outputFormat with qualification', () => {
  it('adds save_answer and ready_to_book with the allowed keys only when fields exist', () => {
    expect(outputFormat()).not.toContain('save_answer')
    const text = outputFormat(undefined, { fields, knownPhone: true })
    expect(text).toContain('save_answer')
    expect(text).toContain('"treatment", "location", "slot"')
    expect(text).toContain('ready_to_book')
    expect(text).not.toContain('capture_phone')
    expect(text).not.toContain('add_note')
    expect(text).toContain('"type":"handoff"')
  })
})

describe('parseDecision with qualification', () => {
  const raw = (actions: unknown[]) => JSON.stringify({ reply: 'Which area?', actions })
  it('accepts an answer that fits and resolves the field', () => {
    const d = parseDecision(raw([{ type: 'save_answer', field: 'treatment', value: 'acne' }, { type: 'ready_to_book' }]), undefined, fields)
    expect(d.actions).toEqual([{ type: 'save_answer', field: treatment, value: 'Acne' }, { type: 'ready_to_book' }])
    expect(d.rejected).toEqual([])
  })
  it('rejects an unknown field, an answer that does not fit, and actions when not set up', () => {
    const d = parseDecision(raw([
      { type: 'save_answer', field: 'budget', value: '5000' },
      { type: 'save_answer', field: 'treatment', value: 'botox' },
      { type: 'save_answer', field: 'location' },
    ]), undefined, fields)
    expect(d.actions).toEqual([])
    expect(d.rejected).toHaveLength(3)
    const off = parseDecision(raw([{ type: 'ready_to_book' }, { type: 'save_answer', field: 'x', value: 'y' }]))
    expect(off.actions).toEqual([])
    expect(off.rejected).toHaveLength(2)
  })
  it('a handoff still wins and clears the reply', () => {
    const d = parseDecision(raw([{ type: 'save_answer', field: 'location', value: 'Indiranagar' }, { type: 'handoff', reason: 'asks about side effects' }]), undefined, fields)
    expect(d.handoff).toBe(true)
    expect(d.reply).toBe('')
  })
})
