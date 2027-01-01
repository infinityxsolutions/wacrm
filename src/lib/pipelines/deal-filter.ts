import type { Deal } from '@/types'

/** The prospects the dashboard asks the owner to look at. */
export type DealFilter = 'idle' | 'no_amount'

const IDLE_MS = 7 * 24 * 60 * 60 * 1000

export function parseDealFilter(raw: string | null): DealFilter | null {
  return raw === 'idle' || raw === 'no_amount' ? raw : null
}

/** Same rules as the counts in dashboard_overview(). */
export function dealFilter(filter: DealFilter, deal: Pick<Deal, 'status' | 'value' | 'updated_at' | 'created_at'>, now: number): boolean {
  if (deal.status !== 'open') return false
  if (filter === 'no_amount') return !Number(deal.value)
  return now - new Date(deal.updated_at ?? deal.created_at).getTime() > IDLE_MS
}
