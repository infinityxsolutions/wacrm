'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { CheckCircle2, ChevronRight } from 'lucide-react'
import { useTranslations } from 'next-intl'

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { nextSteps } from '@/lib/dashboard/leads'
import type { DashboardOverview } from '@/lib/dashboard/overview'
import type { AiKnowledgeQuestion } from '@/types'
import { Skeleton } from './skeleton'

/** Tells the business owner what to do now. Questions the AI could not answer are part of it. */
export function NextStepsCard({ data }: { data: DashboardOverview | null }) {
  const t = useTranslations('Dashboard.overview.nextSteps')
  const [questions, setQuestions] = useState(0)
  const [needsPerson, setNeedsPerson] = useState(0)
  const generatedAt = data?.generatedAt

  useEffect(() => {
    let cancelled = false
    fetch('/api/ai/knowledge-questions')
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        if (cancelled || !Array.isArray(body?.questions)) return
        // The list also holds the questions already answered or dismissed.
        setQuestions((body.questions as AiKnowledgeQuestion[]).filter((q) => q.status === 'pending').length)
      })
      .catch((err) => console.error('[dashboard] questions failed:', err))
    fetch('/api/messages?counts=1')
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        if (!cancelled && body?.counts) setNeedsPerson(body.counts.needsPerson)
      })
      .catch((err) => console.error('[dashboard] messages failed:', err))
    return () => {
      cancelled = true
    }
  }, [generatedAt])

  const steps = data ? nextSteps(data, questions, needsPerson) : []

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent>
        {!data ? (
          <Skeleton className="h-28 w-full" />
        ) : steps.length === 0 ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <CheckCircle2 className="size-4 text-primary" aria-hidden />
            {t('allDone')}
          </p>
        ) : (
          <ol className="grid grid-cols-1 gap-2 lg:grid-cols-2">
            {steps.map((s, i) => (
              <li key={s.id}>
                <Link
                  href={s.href}
                  className="group flex h-full items-center gap-3 rounded-lg px-3 py-2.5 ring-1 ring-foreground/10 transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary tabular-nums">
                    {i + 1}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-foreground">{t(`${s.id}.title`, { count: s.count })}</span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">{t(`${s.id}.how`)}</span>
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" aria-hidden />
                </Link>
              </li>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  )
}
