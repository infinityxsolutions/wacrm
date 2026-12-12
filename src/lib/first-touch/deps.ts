import type { SupabaseClient } from '@supabase/supabase-js'
import { resolveConversationByPhone } from '@/lib/whatsapp/resolve-conversation'
import { sendMessageToConversation } from '@/lib/whatsapp/send-message'
import type { FirstTouchDeps } from './first-touch'

/**
 * The real conversation lookup and template sender that `sendFirstTouch` needs, shared by every
 * place a new lead can arrive (Facebook lead ads, the website form, Google lead forms).
 */
export function buildFirstTouchDeps(db: SupabaseClient): FirstTouchDeps {
  return {
    db,
    resolve: async (accountId, phone, contactName) => {
      const r = await resolveConversationByPhone(db, accountId, phone, contactName)
      return { conversationId: r.conversationId, contactId: r.contactId }
    },
    send: async (m) => {
      await sendMessageToConversation(db, m.accountId, {
        conversationId: m.conversationId,
        messageType: 'template',
        templateName: m.templateName,
        templateLanguage: m.language,
        templateParams: m.params,
      })
    },
  }
}
