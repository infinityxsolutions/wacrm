import { expect, it } from 'vitest'
import { buildReportParams, ownerAlertTemplatePayloads } from '@/lib/owner-alerts/alerts'
import { costPerLead, reportTemplateValues, type DailyReport } from './format'

const period = { spend: 1250, leads: 14, withPhone: 9, messages: 61, booked: 2 }
const report: DailyReport = {
  since: '2026-12-22', today: period, yesterday: period, total: { ...period, spend: 9800, leads: 189, messages: 1540 },
  needsPerson: 6, currency: 'INR', spendStatus: 'ok', adAccounts: ['Dentix'],
}

it('works out the cost per lead, and never divides by zero', () => {
  expect(costPerLead({ spend: 1000, leads: 4 })).toBe(250)
  expect(costPerLead({ spend: 1000, leads: 0 })).toBeNull()
  expect(costPerLead({ spend: null, leads: 4 })).toBeNull()
})

it('fills every variable of the WhatsApp report', () => {
  const params = buildReportParams(
    { event: 'daily_summary', localDate: '2027-01-01', newLeads: 1, replied: 0, booked: 0, waiting: 0, newLeadNames: [], report: reportTemplateValues(report) },
    'Dentix',
  )!
  const template = ownerAlertTemplatePayloads('https://x.example').find((p) => p.name === 'owner_daily_report')!
  expect(params.body).toHaveLength(template.sample_values!.body!.length)
  expect(params.body).toEqual(['Dentix', '1 Jan', expect.stringContaining('1,250'), '14', '61', expect.stringContaining('89'), '2', '22 Dec', expect.stringContaining('9,800'), '189', '1,540', expect.stringContaining('52'), '6'])
})

it('says so when the spend is not known, instead of showing zero', () => {
  const values = reportTemplateValues({ ...report, today: { ...period, spend: null } })
  expect(values[0]).toBe('not available')
  expect(values[3]).toBe('not available')
})
