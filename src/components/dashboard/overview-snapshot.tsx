'use client'

import { GitBranch, MessageSquare } from 'lucide-react'
import { useFormatter, useTranslations } from 'next-intl'

import type { AvailableChartColorsKeys } from '@/components/tremor/chart-colors'
import { DonutChart, DonutChartLegend } from '@/components/tremor/donut-chart'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { formatCurrency } from '@/lib/currency'
import { pipelineTotals } from '@/lib/dashboard/leads'
import type { DashboardOverview } from '@/lib/dashboard/overview'
import { EmptyState } from './empty-state'
import { Skeleton } from './skeleton'

const STAGE_COLORS: AvailableChartColorsKeys[] = ['blue', 'cyan', 'violet', 'amber', 'pink', 'lime', 'emerald', 'gray']

// The "first thing you see" row of the dashboard — two donuts, picture
// first, numbers second. Everything below this (KPI tiles, bar charts,
// tables) stays exactly as before; this just gives the page a pictorial
// lead-in instead of opening straight into dense rows of figures.

export function OverviewSnapshot({
  data,
  currency,
}: {
  data: DashboardOverview | null
  currency: string
}) {
  const t = useTranslations('Dashboard.overview.snapshot')
  const format = useFormatter()

  if (!data) {
    return (
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Skeleton className="h-[280px] w-full" />
        <Skeleton className="h-[280px] w-full" />
      </div>
    )
  }

  const series = data.volume.series
  const totalIn = series.reduce((sum, p) => sum + p.incoming, 0)
  const totalOut = series.reduce((sum, p) => sum + p.outgoing, 0)
  const mixData = [
    { name: t('incoming'), value: totalIn },
    { name: t('outgoing'), value: totalOut },
  ]

  // By number of prospects, not by amount: most deals start with no amount,
  // and a full pipeline must not look empty.
  const stages = data.pipeline.stages.filter((s) => s.dealCount > 0)
  const manyPipelines = new Set(stages.map((s) => s.pipelineId)).size > 1
  const pipelineName = new Map(data.pipeline.pipelines.map((p) => [p.id, p.name]))
  const stageData = stages.map((s) => ({
    name: manyPipelines ? `${pipelineName.get(s.pipelineId) ?? ''} · ${s.name}` : s.name,
    value: s.dealCount,
  }))

  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      <Card className="h-full">
        <CardHeader>
          <CardTitle>{t('mixTitle')}</CardTitle>
          <CardDescription>{t('mixDescription')}</CardDescription>
        </CardHeader>
        <CardContent>
          {totalIn + totalOut === 0 ? (
            <EmptyState icon={MessageSquare} title={t('mixEmpty')} hint={t('mixEmptyHint')} />
          ) : (
            <div className="flex flex-wrap items-center gap-6">
              <div className="h-[180px] w-[180px] shrink-0">
                <DonutChart
                  data={mixData}
                  colors={['teal', 'violet']}
                  valueFormatter={(v) => format.number(v)}
                  label={t('messages')}
                />
              </div>
              <DonutChartLegend
                data={mixData}
                colors={['teal', 'violet']}
                valueFormatter={(v) => format.number(v)}
              />
            </div>
          )}
        </CardContent>
      </Card>

      <Card className="h-full">
        <CardHeader>
          <CardTitle>{t('pipelineTitle')}</CardTitle>
          <CardDescription>{t('pipelineDescription')}</CardDescription>
        </CardHeader>
        <CardContent>
          {stageData.length === 0 ? (
            <EmptyState icon={GitBranch} title={t('pipelineEmpty')} hint={t('pipelineEmptyHint')} />
          ) : (
            <div className="flex flex-wrap items-center gap-6">
              <div className="h-[180px] w-[180px] shrink-0">
                <DonutChart
                  data={stageData}
                  colors={STAGE_COLORS}
                  valueFormatter={(v) => format.number(v)}
                  label={t('prospects')}
                />
              </div>
              <div className="min-w-0 space-y-3">
                <DonutChartLegend
                  data={stageData}
                  colors={STAGE_COLORS}
                  hrefs={stages.map((s) => `/pipelines?pipeline=${s.pipelineId}`)}
                  valueFormatter={(v) => format.number(v)}
                />
                <p className="text-sm text-muted-foreground">
                  {t('openValue')}{' '}
                  <b className="font-semibold text-foreground tabular-nums">
                    {formatCurrency(pipelineTotals(stages).value, currency)}
                  </b>
                </p>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
