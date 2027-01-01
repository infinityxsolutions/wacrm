'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { useFormatter, useTranslations } from 'next-intl'

import { buttonVariants } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { useCan } from '@/hooks/use-can'
import { formatCurrency } from '@/lib/currency'
import { costPerLead, type DailyReport, type ReportPeriod } from '@/lib/reports/format'
import { Skeleton } from './skeleton'

const PERIODS = ['today', 'yesterday', 'total'] as const

/** What the ads cost and brought in. Owners and admins only, because it shows money. */
export function DailyReportCard({ refreshKey }: { refreshKey: string | undefined }) {
  const t = useTranslations('Dashboard.overview.report')
  const format = useFormatter()
  const allowed = useCan('edit-settings')
  const [report, setReport] = useState<DailyReport | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!allowed) return
    let cancelled = false
    fetch('/api/reports/daily')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((body) => {
        if (cancelled) return
        setReport(body.report)
        setFailed(false)
      })
      .catch((err) => {
        if (cancelled) return
        console.error('[dashboard] daily report failed:', err)
        setFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [allowed, refreshKey])

  if (!allowed || (failed && !report)) return null
  if (!report) return <Skeleton className="h-72 w-full" />

  const money = (v: number | null) => (v === null ? '—' : formatCurrency(Math.round(v), report.currency))
  const rows: { id: string; value: (p: ReportPeriod) => string; strong?: boolean }[] = [
    { id: 'spend', value: (p) => money(p.spend), strong: true },
    { id: 'leads', value: (p) => format.number(p.leads), strong: true },
    { id: 'withPhone', value: (p) => format.number(p.withPhone) },
    { id: 'messages', value: (p) => format.number(p.messages) },
    { id: 'cost', value: (p) => money(costPerLead(p)), strong: true },
    { id: 'booked', value: (p) => format.number(p.booked) },
  ]
  const [y, m, d] = report.since.split('-').map(Number)
  const since = format.dateTime(new Date(y!, m! - 1, d!), { day: 'numeric', month: 'short' })
  const needsToken = report.spendStatus === 'no_token' || report.spendStatus === 'no_permission'

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('how')}</CardDescription>
        <CardAction>
          <Link href="/settings?tab=owner-alerts" className={buttonVariants({ variant: 'ghost', size: 'sm' })}>
            {t('whatsapp')}
          </Link>
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-3">
        {report.spendStatus !== 'ok' ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/40 bg-primary/5 px-4 py-2.5 text-sm text-foreground">
            {t(report.spendStatus)}
            {needsToken ? (
              <Link href="/settings?tab=facebook-leads" className={buttonVariants({ size: 'sm' })}>
                {t('connect')}
              </Link>
            ) : null}
          </div>
        ) : null}
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-muted-foreground">
                <td />
                {PERIODS.map((p) => (
                  <th key={p} scope="col" className="py-2 pl-3 text-right font-medium">
                    {p === 'total' ? t('total', { date: since }) : t(p)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.map((r) => (
                <tr key={r.id}>
                  <th scope="row" className={`py-2 text-left font-normal ${r.strong ? 'text-foreground' : 'text-muted-foreground'}`}>
                    {t(r.id)}
                  </th>
                  {PERIODS.map((p) => (
                    <td key={p} className={`py-2 pl-3 text-right tabular-nums ${r.strong ? 'font-semibold text-foreground' : 'text-muted-foreground'}`}>
                      {r.value(report[p])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {report.adAccounts.length > 0 ? (
          <p className="text-xs text-muted-foreground">{t('adAccount', { names: report.adAccounts.join(', ') })}</p>
        ) : null}
      </CardContent>
    </Card>
  )
}
