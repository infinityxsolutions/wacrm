import { beforeEach, describe, expect, it, vi } from 'vitest'

// Regression test for a bug where sendNotice (and placeCall's own conversation
// lookup) stripped the leading `+` from the contact's phone before calling
// resolveConversationByPhone, which requires one — every call-back notice
// failed with "must be an international phone number with a leading +", and
// by the "no message, no call" rule in queue.ts, the call was never placed
// either. queue.test.ts only ever exercises these through injected fakes, so
// the real implementation in this file had no coverage at all.

const mocks = vi.hoisted(() => ({
  resolveConversationByPhone: vi.fn(async () => ({ conversationId: 'conv-1', contactId: 'contact-1', contactCreated: false, conversationCreated: false })),
  sendMessageToConversation: vi.fn(async () => ({ id: 'msg-1' })),
  loadDecryptedPlivoConfig: vi.fn(async () => ({ authId: 'auth', authToken: 'token', plivoPhoneNumber: '+10000000000' })),
  placeCall: vi.fn(async () => ({ requestUuid: 'req-1' })),
}))

vi.mock('@/lib/whatsapp/resolve-conversation', () => ({
  resolveConversationByPhone: mocks.resolveConversationByPhone,
}))
vi.mock('@/lib/whatsapp/send-message', () => ({
  sendMessageToConversation: mocks.sendMessageToConversation,
}))
vi.mock('@/lib/plivo/config', () => ({
  loadDecryptedPlivoConfig: mocks.loadDecryptedPlivoConfig,
}))
vi.mock('@/lib/plivo/client', () => ({
  placeCall: mocks.placeCall,
}))

import { buildRunDeps } from './deps'

function fakeDb() {
  const insert = vi.fn(() => ({
    select: () => ({ single: async () => ({ data: { id: 'call-1' }, error: null }) }),
  }))
  const update = vi.fn(() => ({ eq: async () => ({ data: null, error: null }) }))
  return {
    from: vi.fn(() => ({
      select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }),
      insert,
      update,
    })),
    // for the nurture_contacts lookup chained with .eq().eq().maybeSingle()
  } as unknown as import('@supabase/supabase-js').SupabaseClient
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.resolveConversationByPhone.mockResolvedValue({ conversationId: 'conv-1', contactId: 'contact-1', contactCreated: false, conversationCreated: false })
  process.env.NEXT_PUBLIC_SITE_URL = 'https://example.test'
})

describe('buildRunDeps', () => {
  it('sendNotice resolves the conversation with a leading + even though the contact phone has none', async () => {
    const deps = buildRunDeps(fakeDb())
    await deps.sendNotice({
      accountId: 'acct-1',
      contactId: 'contact-1',
      phone: '919800000001',
      name: 'Ravi',
      template: 'callback_notice',
      language: 'en',
      params: ['Ravi', 'Gloss Garage'],
    })
    expect(mocks.resolveConversationByPhone).toHaveBeenCalledWith(expect.anything(), 'acct-1', '+919800000001', 'Ravi')
  })

  it('placeCall resolves the conversation with the same leading-+ phone it dials', async () => {
    const deps = buildRunDeps(fakeDb())
    await deps.placeCall({ accountId: 'acct-1', contactId: 'contact-1', phone: '+919800000001', attemptId: 'att-1' })
    expect(mocks.resolveConversationByPhone).toHaveBeenCalledWith(expect.anything(), 'acct-1', '+919800000001', null)
    expect(mocks.placeCall).toHaveBeenCalledWith(expect.objectContaining({ to: '+919800000001' }))
  })
})
