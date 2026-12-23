import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ loadAiConfig: vi.fn(), retrieveKnowledge: vi.fn(), generateReply: vi.fn() }))
vi.mock('@/lib/ai/config', () => ({ loadAiConfig: h.loadAiConfig }))
vi.mock('@/lib/ai/knowledge', () => ({ retrieveKnowledge: h.retrieveKnowledge }))
vi.mock('@/lib/ai/generate', () => ({ generateReply: h.generateReply }))

import { generateNudgeMessage } from './generate'

type Turn = { role: 'user' | 'assistant'; content: string }
const run = (history: Turn[]) =>
  generateNudgeMessage(
    {
      db: {} as never,
      loadRecentMessages: async () => history,
      loadGoalAndGuardrails: async () => ({ goal: '', guardrails: '', userPrompt: null }),
    },
    { accountId: 'a', conversationId: 'c', channel: 'whatsapp', kind: 'soft_check_in' },
  )
const sent = () => h.generateReply.mock.calls[0][0] as { messages: Turn[]; systemPrompt: string }

beforeEach(() => {
  vi.clearAllMocks()
  h.loadAiConfig.mockResolvedValue({})
  h.retrieveKnowledge.mockResolvedValue([])
  h.generateReply.mockResolvedValue({ text: 'Still keen?', handoff: false })
})

describe('generateNudgeMessage', () => {
  it('ends on a user turn when our message was the last one', async () => {
    const history: Turn[] = [
      { role: 'user', content: 'Price for aligners?' },
      { role: 'assistant', content: 'From 1 lakh.' },
    ]
    expect(await run(history)).toBe('Still keen?')
    expect(sent().messages.slice(0, 2)).toEqual(history)
    expect(sent().messages).toHaveLength(3)
    expect(sent().messages[2].role).toBe('user')
    expect(sent().systemPrompt).toContain('[CRM note:')
    // The note is not the customer's question.
    expect(h.retrieveKnowledge).toHaveBeenCalledWith(expect.anything(), 'a', expect.anything(), 'Price for aligners?')
  })

  it('leaves the history alone when the customer spoke last', async () => {
    const history: Turn[] = [{ role: 'user', content: 'Hello?' }]
    await run(history)
    expect(sent().messages).toEqual(history)
  })

  it('never sends an empty conversation', async () => {
    await run([])
    expect(sent().messages).toHaveLength(1)
  })
})
