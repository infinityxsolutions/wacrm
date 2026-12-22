// ============================================================
// Sub-accounts: a business the platform owner creates under their own
// login (no separate sign-up), optionally copying another business's
// setup. The database function `create_sub_account` (migration 111) does
// the work in one transaction; this module validates the request so the
// route stays thin and the rules are unit-testable.
// ============================================================

/** What can be copied from a source business. Order is the UI order. */
export const COPY_PARTS = [
  'pipelines',
  'tags',
  'custom_fields',
  'quick_replies',
  'qualification',
  'automations',
  'flows',
  'ai_settings',
  'appointments',
  'knowledge',
  'prices',
] as const

export type CopyPart = (typeof COPY_PARTS)[number]
export type CopyOptions = Record<CopyPart, boolean>

/**
 * Ticked by default: the structure of a business. Knowledge base and price
 * list describe the source business itself, so they are off by default.
 */
export const DEFAULT_COPY: CopyOptions = {
  pipelines: true,
  tags: true,
  custom_fields: true,
  quick_replies: true,
  qualification: true,
  automations: true,
  flows: true,
  ai_settings: true,
  appointments: true,
  knowledge: false,
  prices: false,
}

export interface SubAccountRequest {
  name: string
  sourceAccountId: string | null
  copy: CopyOptions
  planId: string | null
  comped: boolean
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function parseSubAccountRequest(body: unknown): SubAccountRequest | { error: string } {
  if (!body || typeof body !== 'object') return { error: 'Invalid request body' }
  const b = body as Record<string, unknown>

  const name = typeof b.name === 'string' ? b.name.trim().replace(/\s+/g, ' ') : ''
  if (name.length < 2 || name.length > 80) return { error: 'The business name must be 2 to 80 characters' }

  let sourceAccountId: string | null = null
  if (b.source_account_id !== undefined && b.source_account_id !== null && b.source_account_id !== '') {
    if (typeof b.source_account_id !== 'string' || !UUID.test(b.source_account_id)) {
      return { error: 'source_account_id is invalid' }
    }
    sourceAccountId = b.source_account_id.toLowerCase()
  }

  const copy: CopyOptions = { ...DEFAULT_COPY }
  if (b.copy !== undefined) {
    if (!b.copy || typeof b.copy !== 'object' || Array.isArray(b.copy)) return { error: 'copy must be an object' }
    const raw = b.copy as Record<string, unknown>
    for (const key of Object.keys(raw)) {
      if (!(COPY_PARTS as readonly string[]).includes(key)) return { error: `Unknown copy option: ${key}` }
      if (typeof raw[key] !== 'boolean') return { error: `copy.${key} must be true or false` }
      copy[key as CopyPart] = raw[key] as boolean
    }
  }
  // Without a source there is nothing to copy.
  if (!sourceAccountId) for (const k of COPY_PARTS) copy[k] = false

  let planId: string | null = null
  if (b.plan_id !== undefined && b.plan_id !== null && b.plan_id !== '') {
    if (typeof b.plan_id !== 'string' || !/^[a-z0-9_]{2,32}$/.test(b.plan_id)) return { error: 'plan_id is invalid' }
    planId = b.plan_id
  }

  if (b.comped !== undefined && typeof b.comped !== 'boolean') return { error: 'comped must be true or false' }
  const comped = b.comped === true

  return { name, sourceAccountId, copy, planId, comped }
}

/** Map a database error from create_sub_account to a message for the admin. */
export function subAccountErrorMessage(message: string | undefined): { status: number; error: string } {
  const m = message ?? ''
  if (m.includes('invalid_name')) return { status: 400, error: 'The business name must be 2 to 80 characters' }
  if (m.includes('invalid_parent')) {
    return { status: 409, error: 'Your login has no primary business to put this under' }
  }
  if (m.includes('source_not_found')) return { status: 404, error: 'The business to copy from no longer exists' }
  return { status: 500, error: 'Could not create the sub-account' }
}
