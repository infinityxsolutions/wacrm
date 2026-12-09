import { describe, expect, it } from 'vitest'
import { anthropicContent, mergeConsecutive, openAiContent } from './shared'

const img = { mediaType: 'image/jpeg' as const, base64: 'QUJD' }

describe('photo content for the providers', () => {
  it('leaves text-only turns as plain strings', () => {
    expect(openAiContent({ role: 'user', content: 'hi' })).toBe('hi')
    expect(anthropicContent({ role: 'user', content: 'hi' })).toBe('hi')
  })

  it('builds OpenAI image_url parts before the text', () => {
    expect(openAiContent({ role: 'user', content: 'look', images: [img] })).toEqual([
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUJD' } },
      { type: 'text', text: 'look' },
    ])
  })

  it('builds Anthropic image blocks before the text', () => {
    expect(anthropicContent({ role: 'user', content: 'look', images: [img, img] })).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'QUJD' } },
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'QUJD' } },
      { type: 'text', text: 'look' },
    ])
  })

  it('keeps photos when consecutive turns are merged, without mutating the input', () => {
    const a = { role: 'user' as const, content: 'one', images: [img] }
    const b = { role: 'user' as const, content: 'two', images: [img] }
    const merged = mergeConsecutive([a, b])
    expect(merged).toHaveLength(1)
    expect(merged[0]!.content).toBe('one\n\ntwo')
    expect(merged[0]!.images).toHaveLength(2)
    expect(a.images).toHaveLength(1)
  })
})
