import { describe, expect, it } from 'vitest'
import type { LeadGroup } from '@/lib/leads/list'
import type { DashboardOverview } from './overview'
import { nextSteps, pipelineTotals, totalLeads } from './leads'

const group = (channel: string, leads: number, more: Partial<LeadGroup> = {}): LeadGroup => ({
  channel, campaign: null, leads, qualified: 0, booked: 0, won: 0, wonValue: 0, ...more,
})
const stage = (dealCount: number, totalValue: number) => ({
  id: 's', pipelineId: 'p', name: 'New', color: '', dealCount, totalValue,
})
const overview = (attention: object, stages: object[], idleDeals = 0) =>
  ({
    attention: { waiting: 0, windowsClosing: 0, failed: 0, unassigned: 0, ...attention },
    pipeline: { pipelines: [], stages, stats: [{ idleDeals }] },
  }) as unknown as DashboardOverview

describe('totalLeads', () => {
  it('adds campaigns of one platform, and both names of a WhatsApp ad lead', () => {
    const t = totalLeads([
      group('whatsapp_ad', 38),
      group('instagram', 60, { booked: 1, qualified: 1 }),
      group('instagram', 33, { campaign: 'Aligners' }),
      group('whatsapp_ctwa', 7, { won: 1, wonValue: 1599 }),
    ])
    expect(t.platforms).toEqual([{ channel: 'instagram', leads: 93 }, { channel: 'whatsapp_ad', leads: 45 }])
    expect(t).toMatchObject({ leads: 138, qualified: 1, booked: 1, won: 1, wonValue: 1599 })
  })
  it('is empty with no leads', () => {
    expect(totalLeads([])).toMatchObject({ platforms: [], leads: 0 })
  })
})

describe('pipelineTotals', () => {
  it('counts prospects even when no deal has a value', () => {
    expect(pipelineTotals([stage(111, 0), stage(5, 0)])).toEqual({ prospects: 116, value: 0 })
  })
})

describe('nextSteps', () => {
  it('lists only what needs doing, most urgent first, each with a link to the exact place', () => {
    const steps = nextSteps(overview({ windowsClosing: 1, unassigned: 88 }, [stage(118, 0)], 7), 2, 11)
    expect(steps.map((s) => s.id)).toEqual(['needsPerson', 'closing', 'questions', 'idle', 'noValue', 'unassigned'])
    expect(steps[0]!.href).toBe('/messages?filter=needs_person')
    expect(steps[4]!.href).toBe('/pipelines?show=no_amount&pipeline=p')
  })
  it('does not ask for deal values once some are set', () => {
    expect(nextSteps(overview({}, [stage(3, 5000)]), 0, 0)).toEqual([])
  })
})
