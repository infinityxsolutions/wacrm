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

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ConfigRow = Record<string, any>

/**
 * The one account for a Page. Saving refuses a Page that another workspace
 * already uses, but older data can hold the same Page twice: the newest
 * save wins (a single-row query used to fail outright, losing every lead).
 */
function pickOne(data: ConfigRow[] | null, pageId: string): ConfigRow | null {
  const rows = data ?? []
  if (rows.length > 1) console.warn(`[facebook-leads] Page ${pageId} is connected to more than one workspace; using the most recently saved`)
  return rows[0] ?? null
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
    .order('updated_at', { ascending: false })
    .limit(2)
  if (error) throw error
  const row = pickOne(data, pageId)
  if (!row) return null
  return {
    accountId: row.account_id as string,
    pageAccessToken: decrypt(row.page_access_token_encrypted as string),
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
    .order('updated_at', { ascending: false })
    .limit(2)
  if (error) throw error
  const row = pickOne(data, pageId)
  if (!row) return null
  return {
    accountId: row.account_id as string,
    pageAccessToken: decrypt(row.page_access_token_encrypted as string),
    aiEnabled: row.messenger_ai_enabled as boolean,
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
    .order('updated_at', { ascending: false })
    .limit(2)
  if (error) throw error
  const row = pickOne(data, pageId)
  if (!row || row.comments_ai_enabled !== true) return null
  return {
    accountId: row.account_id as string,
    pageAccessToken: decrypt(row.page_access_token_encrypted as string),
  }
}
