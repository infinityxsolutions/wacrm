import { describe, expect, it } from 'vitest'
import { buildKnowledgeEditPrompt, parseKnowledgeEdit } from './knowledge-edit'

const docs = [
  { id: 'a', title: 'Timings', content: 'Mon to Sat: 10 am to 9 pm.\nSunday: 10 am to 2 pm.' },
  { id: 'b', title: 'Parking', content: 'Free parking. Free wifi.' },
]
const parse = (o: unknown) => parseKnowledgeEdit(JSON.stringify(o), docs)

describe('parseKnowledgeEdit', () => {
  it('corrects existing text in place and leaves the rest alone', () => {
    const p = parse({ document: 1, edits: [{ find: 'Sunday: 10 am to 2 pm', replace: 'Sunday: closed' }], add: '' })
    expect(p).toEqual({
      id: 'a',
      title: 'Timings',
      content: 'Mon to Sat: 10 am to 9 pm.\nSunday: closed.',
      changes: [{ from: 'Sunday: 10 am to 2 pm', to: 'Sunday: closed' }],
    })
  })
  it('adds to a document, or starts a new one', () => {
    expect(parse({ document: 2, edits: [], add: 'Valet on weekends.' })?.content).toBe('Free parking. Free wifi.\n\nValet on weekends.')
    expect(parse({ document: null, title: 'EMI', add: 'EMI is available.' })).toMatchObject({ id: null, title: 'EMI', content: 'EMI is available.' })
  })
  it('refuses the whole change when any edit is missing or ambiguous', () => {
    expect(parse({ document: 1, edits: [{ find: 'Sunday', replace: 'Sun' }, { find: 'Holiday', replace: 'x' }] })).toBeNull()
    expect(parse({ document: 2, edits: [{ find: 'Free', replace: 'Paid' }] })).toBeNull()
  })
  it('refuses unknown documents, empty changes and unreadable replies', () => {
    expect(parse({ document: 9, add: 'x' })).toBeNull()
    expect(parse({ document: null, title: '', add: '' })).toBeNull()
    expect(parse({ document: 1, edits: [], add: ' ' })).toBeNull()
    expect(parseKnowledgeEdit('Sure, I will do that', docs)).toBeNull()
    expect(parseKnowledgeEdit('{"document": 1, "edits": [', docs)).toBeNull()
  })
  it('reads JSON in a code fence, and text with real line breaks in it', () => {
    expect(parseKnowledgeEdit('{"document":2,"add":"One\nTwo"}', docs)?.content).toContain('One\nTwo')
    expect(parseKnowledgeEdit('```json\n{"document":2,"add":"Hi"}\n```', docs)?.id).toBe('b')
  })
})

describe('buildKnowledgeEditPrompt', () => {
  it('numbers the documents and withholds text past the limit', () => {
    const text = buildKnowledgeEditPrompt([...docs, { id: 'c', title: 'Huge', content: 'z'.repeat(70_000) }])
    expect(text).toContain('### Document 1: Timings')
    expect(text).toContain('### Document 3: Huge\n(text not shown')
    expect(text).not.toContain('zzz')
  })
})
