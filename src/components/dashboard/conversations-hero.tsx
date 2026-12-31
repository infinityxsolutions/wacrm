'use client'

import { MessageSquare } from 'lucide-react'
import { useFormatter, useTranslations } from 'next-intl'

import { Card } from '@/components/ui/card'
import {
  compare,
  seriesValues,
  type DashboardOverview,
} from '@/lib/dashboard/overview'
import { DeltaBadge } from './kpi-tile'
import { Skeleton } from './skeleton'
import { Sparkline } from './sparkline'

// The headline number of the dashboard: conversations started in this
// period. Message-mix (incoming/outgoing message counts) stays exactly
// as it was in its own donut card below — this is in addition to that,
// not a replacement, so the conversation count gets top billing without
// losing the message-level detail some people also want.

export function ConversationsHero({ data }: { data: DashboardOverview | null }) {
  const t = useTranslations('Dashboard.overview.kpi')
  const format = useFormatter()

  if (!data) {
    return <Skeleton className="h-[104px] w-full" />
  }

  const { kpis, volume } = data
  const change = compare(kpis.newConversations, kpis.newConversationsPrevious)
  const comparisonLabel = t(`vsPrevious.${data.days}`)

  return (
    <Card size="sm" className="flex flex-row items-center gap-5 px-6 py-5">
      <div className="flex size-12 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
        <MessageSquare className="size-6" aria-hidden />
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-muted-foreground">{t('newConversations')}</p>
        <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <p className="text-4xl leading-none font-bold tracking-tight text-foreground tabular-nums">
            {format.number(kpis.newConversations)}
          </p>
          <DeltaBadge change={change} />
          <span className="text-xs text-muted-foreground">{comparisonLabel}</span>
        </div>
      </div>
      <div className="hidden w-40 shrink-0 sm:block">
        <Sparkline values={seriesValues(volume.series, 'newConversations')} />
      </div>
    </Card>
  )
}
