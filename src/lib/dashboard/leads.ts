import type { LeadGroup } from '@/lib/leads/list'
import type { DashboardOverview, PipelineStageStat } from './overview'

export interface PlatformTotal {
  channel: string
  leads: number
}

export interface LeadTotals {
  platforms: PlatformTotal[]
  leads: number
  qualified: number
  booked: number
  won: number
  wonValue: number
}

/** A Click-to-WhatsApp lead is stored under two names, depending on when it came in. */
const CHANNEL_ALIAS: Record<string, string> = { whatsapp_ctwa: 'whatsapp_ad' }

export function totalLeads(groups: LeadGroup[]): LeadTotals {
  const byChannel = new Map<string, number>()
  const totals: LeadTotals = { platforms: [], leads: 0, qualified: 0, booked: 0, won: 0, wonValue: 0 }
  for (const g of groups) {
    const channel = CHANNEL_ALIAS[g.channel] ?? g.channel
    byChannel.set(channel, (byChannel.get(channel) ?? 0) + g.leads)
    totals.leads += g.leads
    totals.qualified += g.qualified
    totals.booked += g.booked
    totals.won += g.won
    totals.wonValue += g.wonValue
  }
  totals.platforms = [...byChannel]
    .map(([channel, leads]) => ({ channel, leads }))
    .filter((p) => p.leads > 0)
    .sort((a, b) => b.leads - a.leads || a.channel.localeCompare(b.channel))
  return totals
}

export function pipelineTotals(stages: PipelineStageStat[]): { prospects: number; value: number } {
  return stages.reduce(
    (sum, s) => ({ prospects: sum.prospects + s.dealCount, value: sum.value + s.totalValue }),
    { prospects: 0, value: 0 },
  )
}

export type NextStepId = 'questions' | 'needsPerson' | 'closing' | 'failed' | 'idle' | 'noValue' | 'unassigned'

export interface NextStep {
  id: NextStepId
  count: number
  href: string
}

/** What the business owner should do now, most urgent first. Empty when all is done. */
export function nextSteps(data: DashboardOverview, openQuestions: number, needsPerson: number): NextStep[] {
  const a = data.attention
  const { prospects, value } = pipelineTotals(data.pipeline.stages)
  const idle = data.pipeline.stats.reduce((sum, s) => sum + s.idleDeals, 0)
  const mostIdle = [...data.pipeline.stats].sort((a, b) => b.idleDeals - a.idleDeals)[0]?.pipelineId
  const fullest = [...data.pipeline.stages].sort((a, b) => b.dealCount - a.dealCount)[0]?.pipelineId
  const firstFailed = a.failedMessages?.[0]?.conversationId
  const steps: NextStep[] = [
    { id: 'needsPerson', count: needsPerson, href: '/messages?filter=needs_person' },
    { id: 'closing', count: a.windowsClosing, href: '/inbox?filter=expiring' },
    { id: 'questions', count: openQuestions, href: '/knowledge-gaps' },
    { id: 'failed', count: a.failed, href: firstFailed ? `/inbox?c=${firstFailed}` : '/inbox' },
    { id: 'idle', count: idle, href: `/pipelines?show=idle&pipeline=${mostIdle ?? ''}` },
    { id: 'noValue', count: value === 0 ? prospects : 0, href: `/pipelines?show=no_amount&pipeline=${fullest ?? ''}` },
    { id: 'unassigned', count: a.unassigned, href: '/inbox?filter=unassigned' },
  ]
  return steps.filter((s) => s.count > 0)
}
