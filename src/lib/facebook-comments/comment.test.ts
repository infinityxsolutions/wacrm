import { describe, expect, it } from 'vitest'
import { checkPublicReply, parseFeedComment, PUBLIC_REPLY_MAX } from './comment'

const PAGE = '1834543266795457'
const ok = { item: 'comment', verb: 'add', comment_id: 'c1', post_id: 'p1', parent_id: 'p1', message: 'How much for ceramic coating?', from: { id: 'u1', name: 'Ravi' } }

describe('parseFeedComment', () => {
  it('reads a new top-level comment', () => {
    const r = parseFeedComment(PAGE, ok)
    expect(r.ok && r.comment).toMatchObject({ commentId: 'c1', postId: 'p1', commenterId: 'u1', commenterName: 'Ravi' })
  })
  it('treats a missing parent as top level', () => {
    expect(parseFeedComment(PAGE, { ...ok, parent_id: undefined }).ok).toBe(true)
  })
  it.each([
    ['a like', { ...ok, item: 'like' }],
    ['an edit', { ...ok, verb: 'edited' }],
    ['a delete', { ...ok, verb: 'remove' }],
    ['no comment id', { ...ok, comment_id: undefined }],
    ['no post id', { ...ok, post_id: undefined }],
    ['no commenter', { ...ok, from: {} }],
    ['the Page itself', { ...ok, from: { id: PAGE } }],
    ['a reply inside a thread', { ...ok, parent_id: 'c0' }],
    ['a photo with no text', { ...ok, message: '   ' }],
    ['nothing', null],
  ])('skips %s', (_name, value) => {
    expect(parseFeedComment(PAGE, value as never).ok).toBe(false)
  })
  it('caps a very long comment', () => {
    const r = parseFeedComment(PAGE, { ...ok, message: 'x'.repeat(5000) })
    expect(r.ok && r.comment.message.length).toBe(1000)
  })
})

describe('checkPublicReply', () => {
  it('allows a short friendly reply and tidies spacing', () => {
    expect(checkPublicReply('  Thanks   for asking!\nPlease message us for details.  ')).toEqual({ ok: true, text: 'Thanks for asking! Please message us for details.' })
  })
  it.each([
    ['a rupee price', 'Our ceramic coating is Rs 9,999 only'],
    ['a rupee sign', 'It starts at ₹18000'],
    ['an amount written after', 'Only 9999 rupees!'],
    ['a slash-dash price', 'Just 9,999/- this week'],
    ['a dollar price', 'It is $120'],
    ['a link', 'See https://example.com/offer'],
    ['a www link', 'Visit www.glossgarage.in'],
    ['an email', 'Write to hello@glossgarage.in'],
    ['a phone number', 'Call 98765 43210 now'],
    ['an empty reply', '   '],
  ])('holds %s', (_name, text) => {
    expect(checkPublicReply(text).ok).toBe(false)
  })
  it('holds a reply that is too long', () => {
    expect(checkPublicReply('a'.repeat(PUBLIC_REPLY_MAX + 1)).ok).toBe(false)
    expect(checkPublicReply('a'.repeat(PUBLIC_REPLY_MAX)).ok).toBe(true)
  })
  it('does not mistake a year or a small number for a price', () => {
    expect(checkPublicReply('Open since 2019, with 3 branches in the city.').ok).toBe(true)
  })
})
