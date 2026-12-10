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

export interface DecryptedBolnaConfig {
  apiKey: string
  isActive: boolean
}

/** Loads and decrypts an account's active Bolna config. Service-role only (automation engine, not browser-facing). */
export async function loadDecryptedBolnaConfig(accountId: string): Promise<DecryptedBolnaConfig | null> {
  const db = supabaseAdmin()
  const { data, error } = await db
    .from('bolna_config')
    .select('api_key_encrypted, is_active')
    .eq('account_id', accountId)
    .eq('is_active', true)
    .maybeSingle()
  if (error) throw error
  if (!data) return null
  return {
    apiKey: decrypt(data.api_key_encrypted as string),
    isActive: data.is_active as boolean,
  }
}
