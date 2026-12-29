import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { AiConfig } from './types'

// Shared, hoisted mock state so the module mocks can close over it.
const h = vi.hoisted(() => ({
  loadAiConfig: vi.fn(),
  isAiPaused: vi.fn(),
  logAiActivity: vi.fn(),
  buildConversationContext: vi.fn(),
  retrieveKnowledge: vi.fn(),
  generateReply: vi.fn(),
  engineSendText: vi.fn(),
  loadAccountMetaCredentials: vi.fn(),
  sendTypingIndicator: vi.fn(),
  getEntitlements: vi.fn(),
  loadQualificationFields: vi.fn(),
  loadLeadQualification: vi.fn(),
  saveAnswer: vi.fn(),
  markReadyToBook: vi.fn(),
  bookSlot: vi.fn(),
  loadBookingContext: vi.fn(),
  loadPrices: vi.fn(),
  state: {
    conv: null as Record<string, unknown> | null,
    claim: true as boolean,
    updatePayload: null as Record<string, unknown> | null,
    updates: [] as { payload: Record<string, unknown>; isNull: string[] }[],
    rpcCalls: [] as { name: string; args: unknown }[],
    latestInbound: [] as { message_id: string }[],
  },
}))

vi.mock('./config', () => ({ loadAiConfig: h.loadAiConfig }))
vi.mock('@/lib/ai-controls/controls', () => ({ isAiPaused: h.isAiPaused, logAiActivity: h.logAiActivity }))
// SaaS plan checks: the real `remaining` helper, a controllable loader.
vi.mock('@/lib/billing/entitlements', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/billing/entitlements')>()),
  getEntitlements: h.getEntitlements,
}))
vi.mock('@/lib/agent/qualification-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/agent/qualification-store')>()),
  loadQualificationFields: h.loadQualificationFields,
  loadLeadQualification: h.loadLeadQualification,
}))
vi.mock('@/lib/agent/crm-actions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/agent/crm-actions')>()),
  saveAnswer: h.saveAnswer,
  markReadyToBook: h.markReadyToBook,
  bookSlot: h.bookSlot,
}))
vi.mock('@/lib/appointments/context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/appointments/context')>()),
  loadBookingContext: h.loadBookingContext,
}))
vi.mock('@/lib/pricing/store', () => ({ loadPrices: h.loadPrices }))
vi.mock('./context', () => ({ buildConversationContext: h.buildConversationContext }))
vi.mock('./knowledge', () => ({ retrieveKnowledge: h.retrieveKnowledge }))
vi.mock('./generate', () => ({ generateReply: h.generateReply }))
vi.mock('@/lib/flows/meta-send', () => ({
  engineSendText: h.engineSendText,
  loadAccountMetaCredentials: h.loadAccountMetaCredentials,
}))
vi.mock('@/lib/whatsapp/meta-api', () => ({
  sendTypingIndicator: h.sendTypingIndicator,
}))
vi.mock('./admin-client', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      if (table === 'messages') {
        const chain = {
          select: () => chain,
          eq: () => chain,
          order: () => chain,
          limit: () =>
            Promise.resolve({ data: h.state.latestInbound, error: null }),
        }
        return chain
      }
      // conversations
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: () =>
              Promise.resolve({ data: h.state.conv, error: null }),
          }),
        }),
        update: (payload: Record<string, unknown>) => {
          h.state.updatePayload = { ...h.state.updatePayload, ...payload }
          const record = { payload, isNull: [] as string[] }
          h.state.updates.push(record)
          const result = Promise.resolve({ error: null })
          const filter = Object.assign(result, {
            is: (column: string) => {
              record.isNull.push(column)
              return result
            },
          })
          return { eq: () => filter }
        },
      }
    },
    rpc: (name: string, args: unknown) => {
      h.state.rpcCalls.push({ name, args })
      return Promise.resolve({ data: h.state.claim, error: null })
    },
  }),
}))

import { dispatchInboundToAiReply } from './auto-reply'

const ARGS = {
  accountId: 'acct-1',
  conversationId: 'conv-1',
  contactId: 'contact-1',
  configOwnerUserId: 'user-1',
  inboundMessageId: 'wamid.inbound-1',
}

function aiConfig(overrides: Partial<AiConfig> = {}): AiConfig {
  return {
    provider: 'openai',
    model: 'gpt-test',
    baseUrl: null,
    apiKey: 'sk-test',
    systemPrompt: null,
    isActive: true,
    autoReplyEnabled: true,
    autoReplyMaxPerConversation: 3,
    handoffAgentId: null,
    embeddingsApiKey: null,
    ...overrides,
  }
}

beforeEach(() => {
  h.isAiPaused.mockReset()
  h.isAiPaused.mockResolvedValue(false)
  h.logAiActivity.mockReset()
  h.loadBookingContext.mockResolvedValue(null)
  h.loadPrices.mockResolvedValue({ bands: [], listing: [] })
  h.state.conv = {
    assigned_agent_id: null,
    ai_autoreply_disabled: false,
    ai_reply_count: 0,
  }
  h.state.claim = true
  h.state.updatePayload = null
  h.state.updates = []
  h.state.rpcCalls = []
  h.state.latestInbound = [{ message_id: 'wamid.inbound-1' }]
  h.loadAiConfig.mockResolvedValue(aiConfig())
  // null = entitlements unavailable → fail open (the pre-SaaS behaviour).
  h.getEntitlements.mockResolvedValue(null)
  h.buildConversationContext.mockResolvedValue([{ role: 'user', content: 'hi' }])
  h.retrieveKnowledge.mockResolvedValue([])
  h.generateReply.mockResolvedValue({ text: 'Hello!', handoff: false })
  h.engineSendText.mockResolvedValue({ whatsapp_message_id: 'm1' })
  h.loadAccountMetaCredentials.mockResolvedValue({
    phoneNumberId: 'pn-1',
    accessToken: 'tok',
  })
  h.sendTypingIndicator.mockResolvedValue(undefined)
  // No qualification questions by default: the plain-text path.
  h.loadQualificationFields.mockResolvedValue([])
  h.loadLeadQualification.mockResolvedValue({ answers: {}, ready: false, score: 0, status: 'new' })
  h.saveAnswer.mockResolvedValue({ ok: true, detail: 'saved' })
  h.markReadyToBook.mockResolvedValue({ ok: true, detail: 'ready' })
})

describe('dispatchInboundToAiReply — eligibility gates', () => {
  it('claims a slot and sends on the happy path', async () => {
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.rpcCalls).toEqual([
      {
        name: 'claim_ai_reply_slot',
        args: { conversation_id: 'conv-1', max_replies: 3 },
      },
    ])
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-1', text: 'Hello!' }),
    )
  })

  it('sends nothing and generates nothing while the AI is paused for the account', async () => {
    h.isAiPaused.mockResolvedValue(true)
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.state.rpcCalls).toEqual([])
  })

  it('records what the AI sent in the activity log', async () => {
    await dispatchInboundToAiReply(ARGS)
    expect(h.logAiActivity).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ channel: 'whatsapp', kind: 'reply', detail: 'Hello!' }),
    )
  })

  it('grounds the reply in retrieved knowledge', async () => {
    h.retrieveKnowledge.mockResolvedValue(['Returns accepted within 30 days.'])
    await dispatchInboundToAiReply(ARGS)
    expect(h.retrieveKnowledge).toHaveBeenCalled()
    const systemPrompt = h.generateReply.mock.calls[0][0].systemPrompt as string
    expect(systemPrompt).toContain('Returns accepted within 30 days.')
  })

  it('does not send when the atomic slot claim loses the race', async () => {
    h.state.claim = false
    await dispatchInboundToAiReply(ARGS)
    // It still attempts the claim, but the send is skipped.
    expect(h.state.rpcCalls).toHaveLength(1)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('skips when the slot claim is refused after a human takeover', async () => {
    h.state.claim = false
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).toHaveBeenCalledTimes(1)
    expect(h.state.rpcCalls).toHaveLength(1)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('leaves the reply to the newer run when another inbound arrived', async () => {
    h.state.latestInbound = [{ message_id: 'wamid.inbound-2' }]
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.rpcCalls).toHaveLength(0)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('replies when the triggering inbound is still the latest', async () => {
    h.state.latestInbound = [{ message_id: 'wamid.inbound-1' }]
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
  })

  it('skips when AI is off / not configured', async () => {
    h.loadAiConfig.mockResolvedValue(null)
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('skips when auto-reply is disabled for the account', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ autoReplyEnabled: false }))
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('skips when a human agent is assigned', async () => {
    h.state.conv = {
      assigned_agent_id: 'agent-9',
      ai_autoreply_disabled: false,
      ai_reply_count: 0,
    }
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.sendTypingIndicator).not.toHaveBeenCalled()
  })

  it('skips when auto-reply was disabled on this conversation', async () => {
    h.state.conv = {
      assigned_agent_id: null,
      ai_autoreply_disabled: true,
      ai_reply_count: 0,
    }
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('skips when the per-conversation cap is reached', async () => {
    h.state.conv = {
      assigned_agent_id: null,
      ai_autoreply_disabled: false,
      ai_reply_count: 3,
    }
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('skips when there is nothing to reply to', async () => {
    h.buildConversationContext.mockResolvedValue([])
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.sendTypingIndicator).not.toHaveBeenCalled()
  })
})

function entitlements(overrides: { writable?: boolean; used?: number; limit?: number } = {}) {
  return {
    account_id: 'acct-1',
    plan: { id: 'starter', name: 'Starter', price_inr_monthly: 999 },
    status: 'trialing',
    is_comped: false,
    trial_ends_at: null,
    current_period_end: null,
    grace_days: 3,
    writable: overrides.writable ?? true,
    limits: {
      members: 2,
      contacts: 1000,
      broadcast_messages_monthly: 1000,
      ai_replies_monthly: overrides.limit ?? 300,
      voice_minutes_monthly: 0,
    },
    usage: {
      members: 1,
      pending_invitations: 0,
      contacts: 0,
      broadcast_messages_monthly: 0,
      ai_replies_monthly: overrides.used ?? 0,
      voice_minutes_monthly: 0,
    },
  }
}

describe('dispatchInboundToAiReply — SaaS plan gates', () => {
  it('does not reply for a read-only (lapsed) account, whatever the key', async () => {
    h.getEntitlements.mockResolvedValue(entitlements({ writable: false }))
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it("stops platform-AI replies once the month's allowance is used", async () => {
    h.loadAiConfig.mockResolvedValue({ ...aiConfig(), keySource: 'platform' })
    h.getEntitlements.mockResolvedValue(entitlements({ used: 300, limit: 300 }))
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('replies on platform AI while allowance remains', async () => {
    h.loadAiConfig.mockResolvedValue({ ...aiConfig(), keySource: 'platform' })
    h.getEntitlements.mockResolvedValue(entitlements({ used: 299, limit: 300 }))
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).toHaveBeenCalled()
  })

  it("does not cap the business's own key by the plan's AI allowance", async () => {
    h.loadAiConfig.mockResolvedValue({ ...aiConfig(), keySource: 'own' })
    h.getEntitlements.mockResolvedValue(entitlements({ used: 999, limit: 300 }))
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).toHaveBeenCalled()
  })
})

describe('dispatchInboundToAiReply — typing indicator (#527)', () => {
  it('shows "typing…" on the inbound wamid before calling the LLM', async () => {
    await dispatchInboundToAiReply(ARGS)
    expect(h.loadAccountMetaCredentials).toHaveBeenCalledWith(
      expect.anything(),
      'acct-1',
    )
    expect(h.sendTypingIndicator).toHaveBeenCalledTimes(1)
    expect(h.sendTypingIndicator).toHaveBeenCalledWith({
      phoneNumberId: 'pn-1',
      accessToken: 'tok',
      messageId: 'wamid.inbound-1',
    })
    // Ordering: the indicator goes out while the customer waits on the
    // model, not after the reply is already generated.
    const typingOrder = h.sendTypingIndicator.mock.invocationCallOrder[0]
    const llmOrder = h.generateReply.mock.invocationCallOrder[0]
    expect(typingOrder).toBeLessThan(llmOrder)
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
  })

  it('still sends the reply when the indicator request fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    h.sendTypingIndicator.mockRejectedValue(new Error('Meta API error: 400'))
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).toHaveBeenCalledTimes(1)
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-1', text: 'Hello!' }),
    )
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('typing indicator failed'),
      expect.any(Error),
    )
    warn.mockRestore()
  })

  it('still sends the reply when the WhatsApp credentials cannot be loaded', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    h.loadAccountMetaCredentials.mockRejectedValue(
      new Error('WhatsApp not configured for this account'),
    )
    await dispatchInboundToAiReply(ARGS)
    expect(h.sendTypingIndicator).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })

  it('skips the indicator when no inbound wamid is supplied', async () => {
    const { inboundMessageId: _omit, ...legacyArgs } = ARGS
    void _omit
    await dispatchInboundToAiReply(legacyArgs)
    expect(h.sendTypingIndicator).not.toHaveBeenCalled()
    expect(h.loadAccountMetaCredentials).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
  })

  it('does not fire when a gate short-circuits before the LLM', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ autoReplyEnabled: false }))
    await dispatchInboundToAiReply(ARGS)
    expect(h.sendTypingIndicator).not.toHaveBeenCalled()
    expect(h.loadAccountMetaCredentials).not.toHaveBeenCalled()
  })
})

describe('dispatchInboundToAiReply — handoff', () => {
  it('disables auto-reply, writes a summary, and does not send on handoff', async () => {
    h.generateReply.mockResolvedValue({ text: '', handoff: true })
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.state.rpcCalls).toHaveLength(0)
    expect(h.state.updatePayload).toMatchObject({ ai_autoreply_disabled: true })
    expect(h.state.updatePayload?.ai_handoff_summary).toContain(
      'AI agent handed off',
    )
    // No handoff target configured → conversation left unassigned.
    expect(h.state.updatePayload).not.toHaveProperty('assigned_agent_id')
  })

  it('routes to the configured handoff agent on handoff', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ handoffAgentId: 'agent-7' }))
    h.generateReply.mockResolvedValue({ text: '', handoff: true })
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.updatePayload).toMatchObject({
      ai_autoreply_disabled: true,
      assigned_agent_id: 'agent-7',
    })
  })

  it('assigns the handoff agent only while the thread is still unassigned', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ handoffAgentId: 'agent-7' }))
    h.generateReply.mockResolvedValue({ text: '', handoff: true })
    await dispatchInboundToAiReply(ARGS)
    const pause = h.state.updates.find((u) => 'ai_autoreply_disabled' in u.payload)
    const assign = h.state.updates.find((u) => 'assigned_agent_id' in u.payload)
    expect(pause?.payload).not.toHaveProperty('assigned_agent_id')
    expect(pause?.isNull).toEqual([])
    expect(assign?.payload).toEqual({ assigned_agent_id: 'agent-7' })
    expect(assign?.isNull).toEqual(['assigned_agent_id'])
  })
})


describe('dispatchInboundToAiReply — lead qualification (agentic)', () => {
  const service = { id: 'f1', key: 'service', label: 'Service', question: '', kind: 'choice' as const, choices: ['PPF', 'Ceramic coating'], required: true }
  const area = { id: 'f2', key: 'area', label: 'Area', question: '', kind: 'text' as const, choices: [], required: true }

  beforeEach(() => h.loadQualificationFields.mockResolvedValue([service, area]))

  it('asks the model for a JSON decision and what to find out', async () => {
    h.generateReply.mockResolvedValue({ text: JSON.stringify({ reply: 'Which service?', actions: [] }), handoff: false })
    await dispatchInboundToAiReply(ARGS)
    const prompt = h.generateReply.mock.calls[0][0].systemPrompt as string
    expect(prompt).toContain('Lead qualification.')
    expect(prompt).toContain('save_answer')
    expect(prompt).not.toContain('capture_phone')
    expect(h.engineSendText).toHaveBeenCalledWith(expect.objectContaining({ text: 'Which service?' }))
  })

  it('saves a valid answer on the contact and sends only the reply text, not the JSON', async () => {
    h.generateReply.mockResolvedValue({
      text: JSON.stringify({ reply: 'Got it. Which area are you in?', actions: [{ type: 'save_answer', field: 'service', value: 'ppf' }, { type: 'ready_to_book' }] }),
      handoff: false,
    })
    await dispatchInboundToAiReply(ARGS)
    expect(h.saveAnswer).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ accountId: 'acct-1', contactId: 'contact-1', field: service, value: 'PPF' }))
    expect(h.markReadyToBook).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ contactId: 'contact-1' }))
    expect(h.engineSendText).toHaveBeenCalledWith(expect.objectContaining({ text: 'Got it. Which area are you in?' }))
  })

  it('ignores an answer that does not fit and still replies', async () => {
    h.generateReply.mockResolvedValue({ text: JSON.stringify({ reply: 'Which one?', actions: [{ type: 'save_answer', field: 'service', value: 'window tint' }] }), handoff: false })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await dispatchInboundToAiReply(ARGS)
    expect(h.saveAnswer).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledWith(expect.objectContaining({ text: 'Which one?' }))
    warn.mockRestore()
  })

  it('saves what the customer said and still hands over when the model asks for a person', async () => {
    h.generateReply.mockResolvedValue({
      text: JSON.stringify({ reply: '', actions: [{ type: 'save_answer', field: 'area', value: 'Indiranagar' }, { type: 'handoff', reason: 'asks about side effects' }] }),
      handoff: false,
    })
    await dispatchInboundToAiReply(ARGS)
    expect(h.saveAnswer).toHaveBeenCalledTimes(1)
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.state.updatePayload).toMatchObject({ ai_autoreply_disabled: true })
  })

  // Own account id: the per-account rate limit is real and shared across this file.
  const RETRY_ARGS = { ...ARGS, accountId: 'acct-retry' }

  it('records why the AI handed over', async () => {
    h.generateReply.mockResolvedValue({ text: JSON.stringify({ reply: '', actions: [{ type: 'handoff', reason: 'asks about side effects' }] }), handoff: false })
    await dispatchInboundToAiReply(RETRY_ARGS)
    expect(h.generateReply).toHaveBeenCalledTimes(1)
    expect(h.logAiActivity).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ kind: 'handoff', detail: expect.stringContaining('Reason: asks about side effects') }),
    )
  })

  describe('when the model saves an answer but writes no reply', () => {
    const silent = { text: JSON.stringify({ reply: '', actions: [{ type: 'save_answer', field: 'area', value: 'Kompally' }] }), handoff: false }

    it('asks once more, sends that reply and keeps the saved answer', async () => {
      h.generateReply
        .mockResolvedValueOnce(silent)
        .mockResolvedValueOnce({ text: JSON.stringify({ reply: 'Thanks! Which day suits you?', actions: [] }), handoff: false })
      await dispatchInboundToAiReply(RETRY_ARGS)
      expect(h.generateReply).toHaveBeenCalledTimes(2)
      expect(h.saveAnswer).toHaveBeenCalledTimes(1)
      expect(h.engineSendText).toHaveBeenCalledWith(expect.objectContaining({ text: 'Thanks! Which day suits you?' }))
      expect(h.state.updatePayload).toBeNull()
    })

    it('does not save the same answer twice when the retry repeats it', async () => {
      h.generateReply.mockResolvedValueOnce(silent).mockResolvedValueOnce({
        text: JSON.stringify({ reply: 'Which day?', actions: [{ type: 'save_answer', field: 'area', value: 'Kompally' }] }),
        handoff: false,
      })
      await dispatchInboundToAiReply(RETRY_ARGS)
      expect(h.saveAnswer).toHaveBeenCalledTimes(1)
    })

    it('hands over, with the reason, when the retry is empty too', async () => {
      h.generateReply.mockResolvedValueOnce(silent).mockResolvedValueOnce(silent)
      await dispatchInboundToAiReply(RETRY_ARGS)
      expect(h.generateReply).toHaveBeenCalledTimes(2)
      expect(h.engineSendText).not.toHaveBeenCalled()
      expect(h.state.updatePayload).toMatchObject({ ai_autoreply_disabled: true })
      expect(h.logAiActivity).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ kind: 'handoff', detail: expect.stringContaining('The AI produced no reply.') }),
      )
    })

    it('keeps the answer and hands over when the retry call fails', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      h.generateReply.mockResolvedValueOnce(silent).mockRejectedValueOnce(new Error('timeout'))
      await dispatchInboundToAiReply(RETRY_ARGS)
      expect(h.saveAnswer).toHaveBeenCalledTimes(1)
      expect(h.engineSendText).not.toHaveBeenCalled()
      expect(h.state.updatePayload).toMatchObject({ ai_autoreply_disabled: true })
      warn.mockRestore()
    })
  })

  it('asks once more when the answer cannot be read', async () => {
    h.generateReply
      .mockResolvedValueOnce({ text: '{"reply": "Thank you for', handoff: false })
      .mockResolvedValueOnce({ text: JSON.stringify({ reply: 'Which day suits you?', actions: [] }), handoff: false })
    await dispatchInboundToAiReply({ ...ARGS, accountId: 'acct-unreadable' })
    expect(h.generateReply).toHaveBeenCalledTimes(2)
    expect(h.engineSendText).toHaveBeenCalledWith(expect.objectContaining({ text: 'Which day suits you?' }))
    expect(h.state.updatePayload).toBeNull()
  })

  it('honours the hand-over marker without sending anything', async () => {
    h.generateReply.mockResolvedValue({ text: '', handoff: true })
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.state.updatePayload).toMatchObject({ ai_autoreply_disabled: true })
  })

  it('sends a plain-text answer from the model as the reply', async () => {
    h.generateReply.mockResolvedValue({ text: 'Happy to help!', handoff: false })
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).toHaveBeenCalledWith(expect.objectContaining({ text: 'Happy to help!' }))
    expect(h.saveAnswer).not.toHaveBeenCalled()
  })

  it('with no questions set up, the plain path is unchanged', async () => {
    h.loadQualificationFields.mockResolvedValue([])
    h.generateReply.mockResolvedValue({ text: '{"reply":"raw json stays raw","actions":[]}', handoff: false })
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply.mock.calls[0][0].systemPrompt as string).not.toContain('Lead qualification.')
    expect(h.engineSendText).toHaveBeenCalledWith(expect.objectContaining({ text: '{"reply":"raw json stays raw","actions":[]}' }))
  })
})

describe('dispatchInboundToAiReply — appointment booking', () => {
  const slot = { startsAt: new Date('2026-12-12T05:30:00Z'), endsAt: new Date('2026-12-12T06:30:00Z') }
  const second = { startsAt: new Date('2026-12-12T06:30:00Z'), endsAt: new Date('2026-12-12T07:30:00Z') }
  const ctx = () => ({
    settings: { enabled: true, timezone: 'Asia/Kolkata', hours: {}, slotMinutes: 60, capacity: 1, minNoticeHours: 2, maxDaysAhead: 7, reminderHoursBefore: 24, remindersEnabled: true },
    slots: [slot, second],
    now: new Date('2026-12-11T05:30:00Z'),
    upcoming: null,
  })
  const decision = (reply: string, actions: unknown[]) => JSON.stringify({ reply, actions })

  beforeEach(() => {
    h.loadQualificationFields.mockResolvedValue([])
    h.loadBookingContext.mockResolvedValue(ctx())
    h.bookSlot.mockResolvedValue({ ok: true, detail: 'booked' })
  })

  it('switches to the JSON contract even with no qualification questions, and lists the free times', async () => {
    h.generateReply.mockResolvedValue({ text: decision('Which one suits you?', []), handoff: false })
    await dispatchInboundToAiReply(ARGS)
    const prompt = h.generateReply.mock.calls[0][0].systemPrompt as string
    expect(prompt).toContain('Appointments.')
    expect(prompt).toContain('Sat, 12 Dec = 2026-12-12: 11:00, 12:00')
    expect(prompt).toContain('book_appointment')
    expect(h.engineSendText).toHaveBeenCalledWith(expect.objectContaining({ text: 'Which one suits you?' }))
  })

  it('books the chosen free time and sends only the reply text', async () => {
    h.generateReply.mockResolvedValue({
      text: decision('Done, Saturday at 11:00 am.', [{ type: 'book_appointment', slot: '2026-12-12T05:30:00Z', service: 'Ceramic coating' }]),
      handoff: false,
    })
    await dispatchInboundToAiReply(ARGS)
    expect(h.bookSlot).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ accountId: 'acct-1', contactId: 'contact-1', slot, service: 'Ceramic coating', capacity: 1, channel: 'whatsapp', timezone: 'Asia/Kolkata' }),
    )
    expect(h.engineSendText).toHaveBeenCalledWith(expect.objectContaining({ text: 'Done, Saturday at 11:00 am.' }))
  })

  it('rereads the chat without requests the team already handled when a booking was cancelled', async () => {
    const cancelledAt = new Date('2026-12-11T05:00:00Z')
    h.loadBookingContext.mockResolvedValue({ ...ctx(), cancelled: { service: 'PPF', startsAt: slot.startsAt, cancelledAt } })
    h.buildConversationContext
      .mockResolvedValueOnce([{ role: 'user', content: 'Cancel it\n\nPrice?' }])
      .mockResolvedValueOnce([{ role: 'user', content: 'Price?' }])
    h.generateReply.mockResolvedValue({ text: decision('From Rs 500.', []), handoff: false })
    await dispatchInboundToAiReply({ ...ARGS, accountId: 'acct-cancelled' })
    expect(h.buildConversationContext).toHaveBeenLastCalledWith(expect.anything(), 'conv-1', undefined, cancelledAt)
    expect(h.generateReply.mock.calls[0][0].messages).toEqual([{ role: 'user', content: 'Price?' }])
  })

  it('never books a time that is not on the free list', async () => {
    h.generateReply.mockResolvedValue({
      text: decision('Booked!', [{ type: 'book_appointment', slot: '2026-12-12T05:45:00Z', service: 'PPF' }]),
      handoff: false,
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await dispatchInboundToAiReply(ARGS)
    expect(h.bookSlot).not.toHaveBeenCalled()
    // ...and never tells the customer it did.
    expect(h.engineSendText.mock.calls[0]![0].text).not.toContain('Booked!')
    warn.mockRestore()
  })

  it('does not tell the customer it is booked when the slot was just taken', async () => {
    h.bookSlot.mockResolvedValue({ ok: false, taken: true, detail: 'taken' })
    h.generateReply.mockResolvedValue({
      text: decision('Booked!', [{ type: 'book_appointment', slot: '2026-12-12T05:30:00Z', service: 'PPF' }]),
      handoff: false,
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await dispatchInboundToAiReply(ARGS)
    const sent = h.engineSendText.mock.calls[0]![0].text as string
    expect(sent).not.toContain('Booked!')
    expect(sent).toContain('just taken')
    warn.mockRestore()
  })

  it('leaves the plain-text path alone when booking is off and there are no questions', async () => {
    h.loadBookingContext.mockResolvedValue(null)
    h.generateReply.mockResolvedValue({ text: 'We open at 9.', handoff: false })
    await dispatchInboundToAiReply(ARGS)
    const prompt = h.generateReply.mock.calls[0][0].systemPrompt as string
    expect(prompt).not.toContain('Appointments.')
    expect(h.engineSendText).toHaveBeenCalledWith(expect.objectContaining({ text: 'We open at 9.' }))
  })
})

describe('dispatchInboundToAiReply — price list and minimum price', () => {
  const PRICES = {
    bands: [{ name: 'Ceramic coating', maxMinor: 18_000_00, minMinor: 15_000_00 }],
    listing: [{ name: 'Ceramic coating', details: '', maxMinor: 18_000_00 }],
  }
  const args = () => ({
    accountId: 'acc-1',
    conversationId: 'conv-1',
    contactId: 'contact-1',
    configOwnerUserId: 'owner-1',
    inboundMessageId: 'wamid.inbound-1',
  })

  it('gives the model the list prices and never the minimum', async () => {
    h.loadPrices.mockResolvedValue(PRICES)
    h.generateReply.mockResolvedValue({ text: 'Ceramic coating is Rs 18,000.', handoff: false })
    await dispatchInboundToAiReply(args() as never)
    const prompt = h.generateReply.mock.calls[0]![0].systemPrompt as string
    expect(prompt).toContain('18,000')
    expect(prompt).not.toContain('15,000')
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
  })

  it('never sends a reply below the private minimum, and hands the chat to a person', async () => {
    h.loadPrices.mockResolvedValue(PRICES)
    h.generateReply.mockResolvedValue({ text: 'Sure, ceramic coating for Rs 12,000 today only!', handoff: false })
    await dispatchInboundToAiReply(args() as never)
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.logAiActivity).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ channel: 'whatsapp', kind: 'blocked' }))
    expect(h.state.updates.some((u) => u.payload.ai_autoreply_disabled === true)).toBe(true)
  })

  it('holds a price the owner never wrote down', async () => {
    h.loadPrices.mockResolvedValue(PRICES)
    h.generateReply.mockResolvedValue({ text: 'Ceramic coating is Rs 17,500 this week.', handoff: false })
    await dispatchInboundToAiReply(args() as never)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('does nothing different for an account with no price list', async () => {
    h.generateReply.mockResolvedValue({ text: 'It is Rs 12,000.', handoff: false })
    await dispatchInboundToAiReply(args() as never)
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
    expect(h.generateReply.mock.calls[0]![0].systemPrompt).not.toContain('price list')
  })
})
