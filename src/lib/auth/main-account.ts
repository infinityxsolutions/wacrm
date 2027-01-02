import type { SupabaseClient } from '@supabase/supabase-js'
import { ForbiddenError } from '@/lib/auth/account'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

// ============================================================
// "Main account only".
//
// A sub-account is a client's business (Gloss Garage, Dentix) created under the platform
// owner's login: accounts.parent_account_id is set (migration 112). Some things belong to the
// main account only: the platform console, and the API-key side of the public API. This is the
// one place that answers "is this business a sub-account?", so every guard agrees.
// ============================================================

/** Thrown when a sub-account asks for something only the main account may use. Maps to HTTP 403. */
export class MainAccountOnlyError extends ForbiddenError {
  constructor() {
    super(t('mainAccountOnly'))
    this.name = 'MainAccountOnlyError'
  }
}

/**
 * Whether this business is a sub-account. Before migration 112 there is no such column and no
 * sub-accounts exist, so that reads as "no". Any other database error is thrown, so a guard
 * never quietly lets a sub-account through.
 */
export async function isSubAccount(db: SupabaseClient, accountId: string): Promise<boolean> {
  const { data, error } = await db.from('accounts').select('parent_account_id').eq('id', accountId).maybeSingle()
  if (error) {
    if ((error as { code?: string }).code === '42703') return false
    throw error
  }
  return !!(data as { parent_account_id: string | null } | null)?.parent_account_id
}

/** Throw MainAccountOnlyError when the business is a sub-account. */
export async function assertMainAccount(db: SupabaseClient, accountId: string): Promise<void> {
  if (await isSubAccount(db, accountId)) throw new MainAccountOnlyError()
}

// A business never changes between main and sub-account during normal use, and the public API
// checks this on every call, so the answer is remembered briefly.
const CACHE_MS = 60_000
const cache = new Map<string, { value: boolean; at: number }>()

export async function isSubAccountCached(db: SupabaseClient, accountId: string, now: number = Date.now()): Promise<boolean> {
  const hit = cache.get(accountId)
  if (hit && now - hit.at < CACHE_MS) return hit.value
  const value = await isSubAccount(db, accountId)
  cache.set(accountId, { value, at: now })
  if (cache.size > 2000) cache.clear()
  return value
}

export function __resetMainAccountCacheForTests(): void {
  cache.clear()
}
