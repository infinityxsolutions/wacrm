import { createClient as createAdminClient } from '@supabase/supabase-js'
import { decrypt } from '@/lib/whatsapp/encryption'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _adminClient: any = null
export function supabaseAdmin() {
  if (!_adminClient) {
    _adminClient = createAdminClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
    )
  }
  return _adminClient
}

export interface DecryptedPlivoConfig {
  authId: string
  authToken: string
  plivoPhoneNumber: string | null
  plivoWhatsappNumber: string | null
  aiVoiceEnabled: boolean
}

/** Loads and decrypts an account's active Plivo config. Service-role only (webhook/call routes, not browser-facing). */
export async function loadDecryptedPlivoConfig(
  accountId: string,
): Promise<DecryptedPlivoConfig | null> {
  const db = supabaseAdmin()
  const { data, error } = await db
    .from('plivo_config')
    .select('auth_id, auth_token_encrypted, plivo_phone_number, plivo_whatsapp_number, ai_voice_enabled, is_active')
    .eq('account_id', accountId)
    .eq('is_active', true)
    .maybeSingle()
  if (error) throw error
  if (!data) return null
  return {
    authId: data.auth_id as string,
    authToken: decrypt(data.auth_token_encrypted as string),
    plivoPhoneNumber: data.plivo_phone_number as string | null,
    plivoWhatsappNumber: data.plivo_whatsapp_number as string | null,
    aiVoiceEnabled: data.ai_voice_enabled as boolean,
  }
}

/** Reverse lookup for the WhatsApp-calling inbound webhook (its own Answer URL, set on the WhatsApp number in Plivo, separate from the PSTN webhook). */
export async function findAccountByPlivoWhatsappNumber(
  whatsappNumber: string,
): Promise<{ accountId: string; config: DecryptedPlivoConfig } | null> {
  const db = supabaseAdmin()
  const withPlus = whatsappNumber.startsWith('+') ? whatsappNumber : `+${whatsappNumber}`
  const withoutPlus = whatsappNumber.startsWith('+') ? whatsappNumber.slice(1) : whatsappNumber
  const { data, error } = await db
    .from('plivo_config')
    .select(
      'account_id, auth_id, auth_token_encrypted, plivo_phone_number, plivo_whatsapp_number, ai_voice_enabled, is_active',
    )
    .in('plivo_whatsapp_number', [withPlus, withoutPlus])
    .eq('is_active', true)
    .maybeSingle()
  if (error) throw error
  if (!data) return null
  return {
    accountId: data.account_id as string,
    config: {
      authId: data.auth_id as string,
      authToken: decrypt(data.auth_token_encrypted as string),
      plivoPhoneNumber: data.plivo_phone_number as string | null,
      plivoWhatsappNumber: data.plivo_whatsapp_number as string | null,
      aiVoiceEnabled: data.ai_voice_enabled as boolean,
    },
  }
}

/**
 * Reverse lookup for the inbound webhook: which account owns this Plivo
 * number? Plivo doesn't echo our account id, so the `to` number is the
 * join key. Plivo's webhook POSTs `To` WITHOUT a leading `+` (e.g.
 * "918031294956"), while the settings UI saves/stores the number in
 * E.164 WITH a leading `+` (e.g. "+918031294956") — an exact-string
 * match would silently never find the row, so match either form.
 */
export async function findAccountByPlivoNumber(
  plivoNumber: string,
): Promise<{ accountId: string; config: DecryptedPlivoConfig } | null> {
  const db = supabaseAdmin()
  const withPlus = plivoNumber.startsWith('+') ? plivoNumber : `+${plivoNumber}`
  const withoutPlus = plivoNumber.startsWith('+') ? plivoNumber.slice(1) : plivoNumber
  const { data, error } = await db
    .from('plivo_config')
    .select(
      'account_id, auth_id, auth_token_encrypted, plivo_phone_number, plivo_whatsapp_number, ai_voice_enabled, is_active',
    )
    .in('plivo_phone_number', [withPlus, withoutPlus])
    .eq('is_active', true)
    .maybeSingle()
  if (error) throw error
  if (!data) return null
  return {
    accountId: data.account_id as string,
    config: {
      authId: data.auth_id as string,
      authToken: decrypt(data.auth_token_encrypted as string),
      plivoPhoneNumber: data.plivo_phone_number as string | null,
      plivoWhatsappNumber: data.plivo_whatsapp_number as string | null,
      aiVoiceEnabled: data.ai_voice_enabled as boolean,
    },
  }
}
