import { describe, expect, it, vi } from 'vitest'
import { fakeDb, type Row } from '@/lib/instagram/fake-db.test-util'
import { HOURLY_REPLY_CAP, processFeedComment, type CommentDeps } from './process'

const A = 'acc-1'
const PAGE = '1834543266795457'
const NOW = new Date('2026-12-17T06:00:00Z')
const value = (over: Record<string, unknown> = {}) => ({ item: 'comment', verb: 'add', comment_id: 'c1', post_id: 'p1', parent_id: 'p1', message: 'Price for ceramic?', from: { id: 'u1', name: 'Ravi' }, ...over })

function setup(seed: Record<string, Row[]> = {}, gen: CommentDeps['generate'] = async () => ({ text: 'Thanks for asking! Please message us for details.', handoff: false })) {
  const d = fakeDb({ facebook_comments: [], ai_activity: [], ai_controls: [], notifications: [], accounts: [{ id: A, owner_user_id: 'owner-1' }], ...seed }, { facebook_comments: ['comment_id'] })
  const post = vi.fn(async () => {})
  const deps: CommentDeps = { db: d.db, accountId: A, pageId: PAGE, now: () => NOW, generate: gen, post }
  return { d, post, deps }
}
const rows = (d: ReturnType<typeof fakeDb>, t: string) => d.tables[t] as Row[]

describe('processFeedComment', () => {
  it('posts a safe reply once, and records it', async () => {
    const { d, post, deps } = setup()
    expect(await processFeedComment(deps, value())).toBe('replied')
    expect(post).toHaveBeenCalledWith('c1', 'Thanks for asking! Please message us for details.')
    expect(rows(d, 'facebook_comments')[0]).toMatchObject({ status: 'replied', reply_text: 'Thanks for asking! Please message us for details.' })
    expect(rows(d, 'ai_activity')[0]).toMatchObject({ channel: 'facebook', kind: 'reply' })
  })

  it('never replies twice to a redelivered webhook', async () => {
    const { post, deps } = setup()
    expect(await processFeedComment(deps, value())).toBe('replied')
    expect(await processFeedComment(deps, value())).toBe('duplicate')
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('ignores the Page itself, thread replies and non-comments without recording them', async () => {
    const { d, post, deps } = setup()
    expect(await processFeedComment(deps, value({ from: { id: PAGE } }))).toBe('ignored')
    expect(await processFeedComment(deps, value({ comment_id: 'c2', parent_id: 'c0' }))).toBe('ignored')
    expect(await processFeedComment(deps, value({ item: 'reaction' }))).toBe('ignored')
    expect(post).not.toHaveBeenCalled()
    expect(rows(d, 'facebook_comments')).toHaveLength(0)
  })

  it('does not post while the AI is paused', async () => {
    const { d, post, deps } = setup({ ai_controls: [{ account_id: A, paused: true }] })
    expect(await processFeedComment(deps, value())).toBe('skipped')
    expect(post).not.toHaveBeenCalled()
    expect(rows(d, 'ai_activity')[0]).toMatchObject({ kind: 'blocked' })
  })

  it('holds a reply that contains a price instead of posting it', async () => {
    const { d, post, deps } = setup({}, async () => ({ text: 'Ceramic coating is Rs 9,999 only!', handoff: false }))
    expect(await processFeedComment(deps, value())).toBe('held')
    expect(post).not.toHaveBeenCalled()
    expect(rows(d, 'facebook_comments')[0]).toMatchObject({ status: 'held' })
    expect(String(rows(d, 'facebook_comments')[0]!.detail)).toContain('price')
  })

  it('hands a complaint to a person without posting', async () => {
    const { d, post, deps } = setup({}, async () => ({ text: '', handoff: true }))
    expect(await processFeedComment(deps, value({ message: 'My car got scratched, refund!' }))).toBe('held')
    expect(post).not.toHaveBeenCalled()
    expect(rows(d, 'ai_activity')[0]).toMatchObject({ kind: 'handoff' })
    expect(rows(d, 'notifications')[0]).toMatchObject({ account_id: A, user_id: 'owner-1', type: 'comment_handoff' })
    expect(String(rows(d, 'notifications')[0]!.body)).toContain('Ravi')
  })

  it('also alerts the owner when a reply is held back and nothing is posted', async () => {
    const { d, deps } = setup({}, async () => ({ text: 'Ceramic coating is Rs 9,999 only!', handoff: false }))
    await processFeedComment(deps, value())
    expect(rows(d, 'notifications')).toHaveLength(1)
  })

  it('does not alert anyone when a reply is posted normally', async () => {
    const { d, deps } = setup()
    await processFeedComment(deps, value())
    expect(rows(d, 'notifications')).toHaveLength(0)
  })

  it('still holds the comment if the alert cannot be written', async () => {
    const { deps } = setup({ accounts: [] }, async () => ({ text: '', handoff: true }))
    expect(await processFeedComment(deps, value())).toBe('held')
  })

  it('skips quietly when no AI agent is set up', async () => {
    const { post, deps } = setup({}, async () => null)
    expect(await processFeedComment(deps, value())).toBe('skipped')
    expect(post).not.toHaveBeenCalled()
  })

  it('stops after the hourly cap', async () => {
    const recent = Array.from({ length: HOURLY_REPLY_CAP }, (_, i) => ({ id: `r${i}`, account_id: A, comment_id: `old${i}`, status: 'replied', created_at: '2026-12-17T05:30:00Z' }))
    const { post, deps } = setup({ facebook_comments: recent })
    expect(await processFeedComment(deps, value())).toBe('held')
    expect(post).not.toHaveBeenCalled()
  })

  it('counts only replies from the last hour toward the cap', async () => {
    const old = Array.from({ length: HOURLY_REPLY_CAP }, (_, i) => ({ id: `r${i}`, account_id: A, comment_id: `old${i}`, status: 'replied', created_at: '2026-12-17T03:00:00Z' }))
    const { post, deps } = setup({ facebook_comments: old })
    expect(await processFeedComment(deps, value())).toBe('replied')
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('records a Facebook refusal as failed, never as replied', async () => {
    const { d, deps } = setup()
    deps.post = vi.fn(async () => {
      throw new Error('(#200) Requires pages_manage_engagement permission')
    })
    expect(await processFeedComment(deps, value())).toBe('failed')
    expect(rows(d, 'facebook_comments')[0]).toMatchObject({ status: 'failed' })
    expect(String(rows(d, 'facebook_comments')[0]!.detail)).toContain('pages_manage_engagement')
  })

  it('never throws, even if the AI call blows up', async () => {
    const { d, deps } = setup({}, async () => {
      throw new Error('provider down')
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await processFeedComment(deps, value())).toBe('failed')
    expect(rows(d, 'facebook_comments')[0]).toMatchObject({ status: 'failed' })
  })

  describe('the plan', () => {
    const plan = (over: Record<string, unknown> = {}) => ({
      is_comped: false,
      writable: true,
      limits: { ai_replies_monthly: 40 },
      usage: {},
      ...over,
    })
    const withPlan = (e: unknown, seed: Record<string, Row[]> = {}) => {
      const s = setup(seed)
      ;(s.d.db as unknown as { rpc: unknown }).rpc = vi.fn(async () => ({ data: e, error: null }))
      return s
    }
    const replied = (n: number): Row[] =>
      Array.from({ length: n }, (_, i) => ({ id: `r${i}`, account_id: A, comment_id: `old${i}`, status: 'replied', created_at: '2026-12-02T06:00:00Z' }))

    it('holds a comment once the month\'s comment replies are used up (a quarter of the plan)', async () => {
      const { d, post, deps } = withPlan(plan(), { facebook_comments: replied(10) })
      expect(await processFeedComment(deps, value())).toBe('held')
      expect(post).not.toHaveBeenCalled()
      expect(rows(d, 'facebook_comments').find((r) => r.comment_id === 'c1')).toMatchObject({ status: 'held' })
    })
    it('still replies one under the cap', async () => {
      const { post, deps } = withPlan(plan(), { facebook_comments: replied(9) })
      expect(await processFeedComment(deps, value())).toBe('replied')
      expect(post).toHaveBeenCalledTimes(1)
    })
    it('does not count last month\'s replies', async () => {
      const old = replied(10).map((r) => ({ ...r, created_at: '2026-11-20T06:00:00Z' }))
      const { deps } = withPlan(plan(), { facebook_comments: old })
      expect(await processFeedComment(deps, value())).toBe('replied')
    })
    it('answers nothing on a read-only account', async () => {
      const { post, deps } = withPlan(plan({ writable: false }))
      expect(await processFeedComment(deps, value())).toBe('skipped')
      expect(post).not.toHaveBeenCalled()
    })
    it('a comped account is never capped', async () => {
      const { deps } = withPlan(plan({ is_comped: true }), { facebook_comments: replied(500) })
      expect(await processFeedComment(deps, value())).toBe('replied')
    })
  })
})
