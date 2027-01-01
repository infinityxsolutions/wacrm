'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { Users } from 'lucide-react'
import { useFormatter, useTranslations } from 'next-intl'

import { DonutChart, DonutChartLegend } from '@/components/tremor/donut-chart'
import type { AvailableChartColorsKeys } from '@/components/tremor/chart-colors'
import { buttonVariants } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { formatCurrency } from '@/lib/currency'
import { pipelineTotals, totalLeads, type LeadTotals } from '@/lib/dashboard/leads'
import type { DashboardOverview, OverviewRange } from '@/lib/dashboard/overview'
import { LEAD_CHANNELS } from '@/lib/leads/list'
import { EmptyState } from './empty-state'
import { Skeleton } from './skeleton'

const KNOWN_CHANNELS = new Set<string>(LEAD_CHANNELS)
/** A platform keeps its color whichever platforms are on show. */
const CHANNEL_COLOR: Record<string, AvailableChartColorsKeys> = {
  instagram: 'pink',
  whatsapp_ad: 'emerald',
  facebook_lead_ad: 'blue',
  whatsapp: 'lime',
  facebook_messenger: 'violet',
  website: 'amber',
  google_lead_form: 'cyan',
}

export function LeadCharts({
  data,
  range,
  currency,
}: {
  data: DashboardOverview | null
  range: OverviewRange
  currency: string
}) {
  const t = useTranslations('Dashboard.overview.leads')
  const tChannel = useTranslations('LeadsUi.channel')
  const format = useFormatter()
  const [loaded, setLoaded] = useState<{ range: OverviewRange; totals: LeadTotals | null } | null>(null)
  const generatedAt = data?.generatedAt

  useEffect(() => {
    let cancelled = false
    fetch(`/api/leads?days=${range}`)
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((body) => {
        if (!cancelled) setLoaded({ range, totals: totalLeads(body.groups ?? []) })
      })
      .catch((err) => {
        if (cancelled) return
        console.error('[dashboard] leads failed:', err)
        setLoaded({ range, totals: null })
      })
    return () => {
      cancelled = true
    }
  }, [range, generatedAt])

  const current = loaded?.range === range ? loaded : null
  if (!data || !current) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-20 w-full" />
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Skeleton className="h-[280px] w-full" />
          <Skeleton className="h-[280px] w-full" />
        </div>
      </div>
    )
  }

  const totals = current.totals
  const pipeline = pipelineTotals(data.pipeline.stages)
  const label = (c: string) => (KNOWN_CHANNELS.has(c) ? tChannel(c) : c)
  const platforms = (totals?.platforms ?? []).map((p) => ({ name: label(p.channel), value: p.leads }))
  const colors = (totals?.platforms ?? []).map((p) => CHANNEL_COLOR[p.channel] ?? 'gray')
  const steps = totals
    ? [
        { id: 'leads', href: `/leads?days=${range}`, value: totals.leads },
        { id: 'qualified', href: `/leads?days=${range}`, value: totals.qualified },
        { id: 'booked', href: '/appointments', value: totals.booked },
        { id: 'won', href: '/funnel', value: totals.won },
      ]
    : []
  const figures = [
    { id: 'totalLeads', href: '/leads', value: totals ? format.number(totals.leads) : '—' },
    { id: 'prospects', href: '/pipelines', value: format.number(pipeline.prospects) },
    { id: 'openAmount', href: pipeline.value === 0 && pipeline.prospects > 0 ? '/pipelines?show=no_amount' : '/pipelines', value: formatCurrency(pipeline.value, currency) },
    { id: 'wonAmount', href: '/funnel', value: totals ? formatCurrency(totals.wonValue, currency) : '—' },
  ]

  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {figures.map((f) => (
          <div key={f.id} className="relative rounded-xl bg-card px-4 py-3 ring-1 ring-foreground/10 transition-colors hover:bg-muted/50">
            <dt className="text-sm text-muted-foreground">
              <Link href={f.href} className="after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring">
                {t(f.id)}
              </Link>
            </dt>
            <dd className="mt-1 text-2xl font-semibold text-foreground tabular-nums">{f.value}</dd>
          </div>
        ))}
      </dl>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Card className="h-full">
          <CardHeader>
            <CardTitle>{t('platformTitle')}</CardTitle>
            <CardDescription>{t('platformDescription')}</CardDescription>
            <CardAction>
              <Link href="/leads" className={buttonVariants({ variant: 'ghost', size: 'sm' })}>
                {t('seeAll')}
              </Link>
            </CardAction>
          </CardHeader>
          <CardContent>
            {!totals ? (
              <p className="text-sm text-muted-foreground">{t('loadFailed')}</p>
            ) : totals.leads === 0 ? (
              <EmptyState icon={Users} title={t('empty')} hint={t('emptyHint')} />
            ) : (
              <div className="flex flex-wrap items-center gap-6">
                <div className="h-[180px] w-[180px] shrink-0">
                  <DonutChart data={platforms} colors={colors} valueFormatter={(v) => format.number(v)} label={t('unit')} />
                </div>
                <DonutChartLegend
                  data={platforms}
                  colors={colors}
                  hrefs={(totals?.platforms ?? []).map((p) => `/leads?channel=${p.channel}&days=${range}`)}
                  valueFormatter={(v) =>
                    `${format.number(v)} · ${format.number(v / totals.leads, { style: 'percent', maximumFractionDigits: 0 })}`
                  }
                />
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="h-full">
          <CardHeader>
            <CardTitle>{t('journeyTitle')}</CardTitle>
            <CardDescription>{t('journeyDescription')}</CardDescription>
          </CardHeader>
          <CardContent>
            {!totals ? (
              <p className="text-sm text-muted-foreground">{t('loadFailed')}</p>
            ) : (
              <ul className="space-y-4">
                {steps.map((s) => {
                  const share = totals.leads ? s.value / totals.leads : 0
                  return (
                    <li key={s.id}>
                      <div className="flex items-baseline justify-between gap-3 text-sm">
                        <Link href={s.href} className="text-foreground hover:underline">
                          {t(`journey.${s.id}`)}
                        </Link>
                        <span className="font-medium text-foreground tabular-nums">
                          {format.number(s.value)}{' '}
                          <span className="text-xs font-normal text-muted-foreground">
                            {format.number(share, { style: 'percent', maximumFractionDigits: 1 })}
                          </span>
                        </span>
                      </div>
                      <div className="mt-1.5 h-3 rounded-full bg-muted">
                        <div
                          className="h-full rounded-full bg-primary"
                          style={{ width: s.value > 0 ? `max(${share * 100}%, 0.75rem)` : 0 }}
                        />
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
