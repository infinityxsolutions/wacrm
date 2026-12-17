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

/** Reverse lookup for the webhook: which account owns this Facebook Page? Meta's leadgen payload carries the page id, not our account id. */
export async function findAccountByPageId(
  pageId: string,
): Promise<{ accountId: string; pageAccessToken: string } | null> {
  const db = supabaseAdmin()
  const { data, error } = await db
    .from('facebook_leads_config')
    .select('account_id, page_access_token_encrypted')
    .eq('page_id', pageId)
    .eq('is_active', true)
    .maybeSingle()
  if (error) throw error
  if (!data) return null
  return {
    accountId: data.account_id as string,
    pageAccessToken: decrypt(data.page_access_token_encrypted as string),
  }
}

/** Same connected-Page lookup, scoped to accounts that turned Messenger on (078) — a Page can have Lead Ads active without Messenger, or vice versa. */
export async function findMessengerAccountByPageId(
  pageId: string,
): Promise<{ accountId: string; pageAccessToken: string; aiEnabled: boolean } | null> {
  const db = supabaseAdmin()
  const { data, error } = await db
    .from('facebook_leads_config')
    .select('account_id, page_access_token_encrypted, messenger_ai_enabled')
    .eq('page_id', pageId)
    .eq('is_active', true)
    .eq('messenger_enabled', true)
    .maybeSingle()
  if (error) throw error
  if (!data) return null
  return {
    accountId: data.account_id as string,
    pageAccessToken: decrypt(data.page_access_token_encrypted as string),
    aiEnabled: data.messenger_ai_enabled as boolean,
  }
}

/** The connected Page that has AI comment replies switched on (103). Null when the Page is unknown, inactive or the switch is off. */
export async function findCommentsAccountByPageId(
  pageId: string,
): Promise<{ accountId: string; pageAccessToken: string } | null> {
  const db = supabaseAdmin()
  const { data, error } = await db
    .from('facebook_leads_config')
    .select('account_id, page_access_token_encrypted, comments_ai_enabled')
    .eq('page_id', pageId)
    .eq('is_active', true)
    .maybeSingle()
  if (error) throw error
  if (!data || data.comments_ai_enabled !== true) return null
  return {
    accountId: data.account_id as string,
    pageAccessToken: decrypt(data.page_access_token_encrypted as string),
  }
}
