import { formatCurrency } from '@/lib/currency'
import { formatLocalDate } from '@/lib/owner-alerts/alerts'
import type { SpendStatus } from './ad-spend'

export interface ReportPeriod {
  /** Null when the spend is not known, which is not the same as zero. */
  spend: number | null
  leads: number
  withPhone: number
  messages: number
  booked: number
}

export interface DailyReport {
  /** First day of the total, YYYY-MM-DD. */
  since: string
  today: ReportPeriod
  yesterday: ReportPeriod
  total: ReportPeriod
  needsPerson: number
  currency: string
  spendStatus: SpendStatus
  adAccounts: string[]
}

export function costPerLead(p: Pick<ReportPeriod, 'spend' | 'leads'>): number | null {
  return p.spend === null || p.leads === 0 ? null : p.spend / p.leads
}

/** Variables {{3}} to {{13}} of the owner_daily_report template, in order. */
export function reportTemplateValues(r: DailyReport): string[] {
  const money = (v: number | null) => (v === null ? 'not available' : formatCurrency(Math.round(v), r.currency))
  const n = (v: number) => v.toLocaleString('en-IN')
  return [
    money(r.today.spend),
    n(r.today.leads),
    n(r.today.messages),
    money(costPerLead(r.today)),
    n(r.today.booked),
    formatLocalDate(r.since),
    money(r.total.spend),
    n(r.total.leads),
    n(r.total.messages),
    money(costPerLead(r.total)),
    n(r.needsPerson),
  ]
}
