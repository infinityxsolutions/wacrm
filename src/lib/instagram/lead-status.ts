export const LEAD_STATUSES = ['new', 'contacted', 'booked', 'won', 'lost'] as const
export type LeadStatus = (typeof LEAD_STATUSES)[number]

export const isLeadStatus = (v: unknown): v is LeadStatus => LEAD_STATUSES.includes(v as LeadStatus)

/** The CRM deal status that matches a lead status, so pipeline reports stay in step. */
export function dealStatusFor(status: LeadStatus): 'open' | 'won' | 'lost' {
  return status === 'won' ? 'won' : status === 'lost' ? 'lost' : 'open'
}

/** Validate a lead update body: a status and/or notes. */
export function parseLeadUpdate(raw: unknown): { ok: true; value: { status?: LeadStatus; notes?: string | null } } | { ok: false } {
  const b = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const value: { status?: LeadStatus; notes?: string | null } = {}
  if (b.status !== undefined) {
    if (!isLeadStatus(b.status)) return { ok: false }
    value.status = b.status
  }
  if (b.notes !== undefined) {
    if (b.notes !== null && typeof b.notes !== 'string') return { ok: false }
    value.notes = typeof b.notes === 'string' ? b.notes.trim().slice(0, 1000) || null : null
  }
  return Object.keys(value).length > 0 ? { ok: true, value } : { ok: false }
}
