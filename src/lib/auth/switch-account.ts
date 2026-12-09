import type { SupabaseClient } from '@supabase/supabase-js'
import type { AccountRole } from './roles'

// ============================================================
// Account switching.
//
// A person has exactly one "active" account at a time (their profile row), and
// every database rule reads that row, so switching is a controlled change of
// that one row, never a bypass of the rules.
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
  currentAccountId(userId: string): Promise<string | null>
  ownedAccounts(userId: string): Promise<{ id: string; name: string }[]>
  allAccounts(limit: number): Promise<{ id: string; name: string }[]>
  account(id: string): Promise<{ id: string; name: string; ownerUserId: string } | null>
  setActiveAccount(userId: string, accountId: string, role: AccountRole): Promise<void>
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
  const current = await store.currentAccountId(user.id)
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
  const role: AccountRole = owns ? 'owner' : 'admin'

  const current = await store.currentAccountId(user.id)
  if (current === target.id) return { accountId: target.id, role, changed: false }

  await store.setActiveAccount(user.id, target.id, role)
  if (!owns) {
    await store.audit({
      actorEmail: (user.email ?? 'unknown').toLowerCase(),
      accountId: target.id,
      details: { from: current, role },
    })
  }
  return { accountId: target.id, role, changed: true }
}

/** Supabase adapter. Pass the service-role client: it is the only one allowed to change a profile's account. */
export function supabaseSwitchStore(db: SupabaseClient): SwitchStore {
  return {
    async currentAccountId(userId) {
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
    async setActiveAccount(userId, accountId, role) {
      const { error } = await db
        .from('profiles')
        .update({ account_id: accountId, account_role: role })
        .eq('user_id', userId)
      if (error) throw error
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
