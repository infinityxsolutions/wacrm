import type { SupabaseClient } from '@supabase/supabase-js'
import { generateGoogleKey, generatePublicKey, isPlausiblePublicKey } from './keys'
import type { CaptureSettingsPatch } from './input'

export const CONFIG_COLUMNS = 'account_id, enabled, public_key, google_key, allowed_origins, default_country_code'

export interface CaptureConfig {
  accountId: string
  enabled: boolean
  publicKey: string
  googleKey: string
  allowedOrigins: string[]
  defaultCountryCode: string
}

interface ConfigRow {
  account_id: string
  enabled: boolean
  public_key: string
  google_key: string
  allowed_origins: string[] | null
  default_country_code: string
}

export function toConfig(row: ConfigRow): CaptureConfig {
  return {
    accountId: row.account_id,
    enabled: row.enabled,
    publicKey: row.public_key,
    googleKey: row.google_key,
    allowedOrigins: row.allowed_origins ?? [],
    defaultCountryCode: row.default_country_code,
  }
}

/**
 * The account behind a public form key, or null. The key's shape is checked first so a
 * random probe never costs a database query. A switched-off account is still returned:
 * the caller decides what to say to the visitor.
 */
export async function loadConfigByPublicKey(db: SupabaseClient, key: string): Promise<CaptureConfig | null> {
  if (!isPlausiblePublicKey(key)) return null
  const { data, error } = await db.from('lead_capture_config').select(CONFIG_COLUMNS).eq('public_key', key).maybeSingle()
  if (error) throw error
  return data ? toConfig(data as ConfigRow) : null
}

export async function loadConfigForAccount(db: SupabaseClient, accountId: string): Promise<CaptureConfig | null> {
  const { data, error } = await db.from('lead_capture_config').select(CONFIG_COLUMNS).eq('account_id', accountId).maybeSingle()
  if (error) throw error
  return data ? toConfig(data as ConfigRow) : null
}

/**
 * Applies a settings change to what the account has now (or nothing yet) and returns the row to
 * save. Keys are generated the first time and only replaced when the owner asks to rotate them.
 */
export function applyPatch(accountId: string, existing: CaptureConfig | null, patch: CaptureSettingsPatch) {
  return {
    account_id: accountId,
    enabled: patch.enabled ?? existing?.enabled ?? false,
    public_key: patch.rotate === 'public' || !existing ? generatePublicKey() : existing.publicKey,
    google_key: patch.rotate === 'google' || !existing ? generateGoogleKey() : existing.googleKey,
    allowed_origins: patch.allowedOrigins ?? existing?.allowedOrigins ?? [],
    default_country_code: patch.defaultCountryCode ?? existing?.defaultCountryCode ?? '91',
  }
}

/** Runs on the caller's client, so row-level security limits it to account admins. */
export async function saveConfig(db: SupabaseClient, accountId: string, patch: CaptureSettingsPatch): Promise<CaptureConfig> {
  const existing = await loadConfigForAccount(db, accountId)
  const row = applyPatch(accountId, existing, patch)
  const { data, error } = await db.from('lead_capture_config').upsert(row, { onConflict: 'account_id' }).select(CONFIG_COLUMNS).single()
  if (error) throw error
  return toConfig(data as ConfigRow)
}
