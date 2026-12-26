import type { SupabaseClient } from '@supabase/supabase-js'
import type { AccountRole } from './roles'

// ============================================================
// Account switching.
//
// The active account belongs to the SIGN-IN SESSION, not to the person: two
// browsers on one login can each be in a different business. Every database rule
// reads `current_account_membership()` (migration 118), which answers with this
// session's row in `session_accounts`, or the person's home account
// (`profiles.account_id`) when the session never switched. Switching writes that
// one row; it never bypasses the rules and never touches another session.
//
// Who may switch to what:
//   - an account the person OWNS            -> becomes its owner again
//   - any account, for a platform admin     -> joins as an admin (written to the
//     platform audit log). Platform admins are named only in server config.
// Nobody else can move into an account, however they ask.
// ============================================================

export interface SwitchUser {
  id: string
  email: string | null
  isPlatformAdmin: boolean
  /** The `session_id` of the verified access token: which browser is asking. */
  sessionId: string
}

export interface SwitchableAccount {
  id: string
  name: string
  /** Why the person may switch here. */
  access: 'owner' | 'platform'
  current: boolean
}

/** The data the rules need; a Supabase adapter below, in-memory fakes in tests. */
export interface SwitchStore {
  currentAccountId(userId: string, sessionId: string): Promise<string | null>
  ownedAccounts(userId: string): Promise<{ id: string; name: string }[]>
  allAccounts(limit: number): Promise<{ id: string; name: string }[]>
  account(id: string): Promise<{ id: string; name: string; ownerUserId: string } | null>
  setActiveAccount(userId: string, sessionId: string, accountId: string, role: 'owner' | 'admin'): Promise<void>
  audit(entry: { actorEmail: string; accountId: string; details: Record<string, unknown> }): Promise<void>
}

export const MAX_SWITCH_LIST = 200

export class SwitchDeniedError extends Error {
  readonly status = 403 as const
  constructor() {
    super('You cannot switch to that account')
    this.name = 'SwitchDeniedError'
  }
}

export async function listSwitchable(store: SwitchStore, user: SwitchUser): Promise<SwitchableAccount[]> {
  const current = await store.currentAccountId(user.id, user.sessionId)
  const owned = await store.ownedAccounts(user.id)
  const byId = new Map<string, SwitchableAccount>()
  for (const a of owned) byId.set(a.id, { id: a.id, name: a.name, access: 'owner', current: a.id === current })
  if (user.isPlatformAdmin) {
    for (const a of await store.allAccounts(MAX_SWITCH_LIST)) {
      if (!byId.has(a.id)) byId.set(a.id, { id: a.id, name: a.name, access: 'platform', current: a.id === current })
    }
  }
  return [...byId.values()].sort((x, y) => Number(y.current) - Number(x.current) || x.name.localeCompare(y.name))
}

/** Move the person's active account. Throws SwitchDeniedError when not allowed. */
export async function switchAccount(
  store: SwitchStore,
  user: SwitchUser,
  targetAccountId: string,
): Promise<{ accountId: string; role: AccountRole; changed: boolean }> {
  const target = await store.account(targetAccountId)
  if (!target) throw new SwitchDeniedError()

  const owns = target.ownerUserId === user.id
  if (!owns && !user.isPlatformAdmin) throw new SwitchDeniedError()
  const role = owns ? 'owner' : 'admin'

  const current = await store.currentAccountId(user.id, user.sessionId)
  if (current === target.id) return { accountId: target.id, role, changed: false }

  await store.setActiveAccount(user.id, user.sessionId, target.id, role)
  if (!owns) {
    await store.audit({
      actorEmail: (user.email ?? 'unknown').toLowerCase(),
      accountId: target.id,
      details: { from: current, role },
    })
  }
  return { accountId: target.id, role, changed: true }
}

/**
 * The `session_id` claim of an access token. Only call this with the token of a
 * session that `auth.getUser()` has just verified; this function does not check
 * the signature. Null when it is not that user's token or carries no session.
 */
export function sessionIdFromToken(accessToken: string | undefined, userId: string): string | null {
  const payload = accessToken?.split('.')[1]
  if (!payload) return null
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      sub?: unknown
      session_id?: unknown
    }
    if (claims.sub !== userId || typeof claims.session_id !== 'string') return null
    return /^[0-9a-f-]{36}$/i.test(claims.session_id) ? claims.session_id : null
  } catch {
    return null
  }
}

/** Rows of sessions this old are long signed out; removed when the person next switches. */
const STALE_SESSION_DAYS = 90

/** Supabase adapter. Pass the service-role client: nothing else may write `session_accounts`. */
export function supabaseSwitchStore(db: SupabaseClient): SwitchStore {
  return {
    async currentAccountId(userId, sessionId) {
      const session = await db
        .from('session_accounts')
        .select('account_id, account_role, accounts(owner_user_id)')
        .eq('session_id', sessionId)
        .eq('user_id', userId)
        .maybeSingle()
      if (session.error) throw session.error
      const row = session.data as unknown as {
        account_id: string
        account_role: string
        accounts: { owner_user_id: string } | null
      } | null
      // Same rule as current_account_membership(): an owner row counts only while they own it.
      if (row && (row.account_role !== 'owner' || row.accounts?.owner_user_id === userId)) return row.account_id

      const { data, error } = await db.from('profiles').select('account_id').eq('user_id', userId).maybeSingle()
      if (error) throw error
      return (data as { account_id: string } | null)?.account_id ?? null
    },
    async ownedAccounts(userId) {
      const { data, error } = await db.from('accounts').select('id, name').eq('owner_user_id', userId)
      if (error) throw error
      return (data ?? []) as { id: string; name: string }[]
    },
    async allAccounts(limit) {
      const { data, error } = await db
        .from('accounts')
        .select('id, name')
        .order('created_at', { ascending: false })
        .limit(limit)
      if (error) throw error
      return (data ?? []) as { id: string; name: string }[]
    },
    async account(id) {
      const { data, error } = await db.from('accounts').select('id, name, owner_user_id').eq('id', id).maybeSingle()
      if (error) throw error
      const r = data as { id: string; name: string; owner_user_id: string } | null
      return r ? { id: r.id, name: r.name, ownerUserId: r.owner_user_id } : null
    },
    async setActiveAccount(userId, sessionId, accountId, role) {
      const now = new Date()
      const { error } = await db.from('session_accounts').upsert(
        {
          session_id: sessionId,
          user_id: userId,
          account_id: accountId,
          account_role: role,
          updated_at: now.toISOString(),
        },
        { onConflict: 'session_id' },
      )
      if (error) throw error

      const cutoff = new Date(now.getTime() - STALE_SESSION_DAYS * 86_400_000).toISOString()
      const pruned = await db.from('session_accounts').delete().eq('user_id', userId).lt('updated_at', cutoff)
      if (pruned.error) console.error('[switch-account] cleanup failed:', pruned.error.message)
    },
    async audit(entry) {
      const { error } = await db.from('platform_audit_log').insert({
        actor_email: entry.actorEmail,
        action: 'switch_account',
        account_id: entry.accountId,
        details: entry.details,
      })
      // The switch has already happened; losing the log line must be loud, not fatal.
      if (error) console.error('[switch-account] audit log failed:', error.message)
    },
  }
}
