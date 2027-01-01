'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useState } from 'react'
import { Siren } from 'lucide-react'
import { useFormatter, useTranslations } from 'next-intl'
import { useAuth } from '@/hooks/use-auth'

export const URGENT_EVENT = 'growthxai:urgent'
export const CALL_LIST_CHANGED_EVENT = 'growthxai:call-list-changed'
const POLL_MS = 60_000
const SNOOZE_MS = 15 * 60_000

interface Urgent {
  urgent: number
  first: { name: string | null; replyBy: string | null } | null
}

/** A red bar on every page while a lead needs action now. It also tells the menu how many there are. */
export function UrgentBar() {
  const t = useTranslations('CallList')
  const format = useFormatter()
  const pathname = usePathname()
  const { accountId } = useAuth()
  const [data, setData] = useState<Urgent | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [hiddenUntil, setHiddenUntil] = useState(0)

  useEffect(() => {
    if (!accountId) return
    let cancelled = false
    const check = async () => {
      const res = await fetch('/api/call-list?urgent=1', { cache: 'no-store' }).catch(() => null)
      if (!res?.ok || cancelled) return
      const body = (await res.json()) as Urgent
      if (cancelled) return
      setData(body)
      setNow(Date.now())
      window.dispatchEvent(new CustomEvent(URGENT_EVENT, { detail: body.urgent }))
    }
    void check()
    const timer = window.setInterval(() => void check(), POLL_MS)
    const refresh = () => void check()
    window.addEventListener(CALL_LIST_CHANGED_EVENT, refresh)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      window.removeEventListener(CALL_LIST_CHANGED_EVENT, refresh)
    }
  }, [accountId])

  if (!data?.urgent || now < hiddenUntil || pathname === '/call-list') return null
  const replyBy = data.first?.replyBy ? new Date(data.first.replyBy) : null

  return (
    <div role="alert" className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg bg-red-600 px-4 py-2.5 text-sm text-white">
      <Siren className="size-5 shrink-0 animate-pulse" aria-hidden />
      <p className="min-w-0 flex-1 basis-56">
        <b className="font-semibold">{t('barTitle', { count: data.urgent })}</b>{' '}
        {replyBy && replyBy.getTime() > now
          ? t('barDeadline', { name: data.first?.name ?? t('unnamed'), time: format.dateTime(replyBy, { hour: 'numeric', minute: '2-digit' }) })
          : null}
      </p>
      <div className="flex items-center gap-3">
        <button type="button" className="text-white underline-offset-2 hover:underline" onClick={() => setHiddenUntil(Date.now() + SNOOZE_MS)}>
          {t('barSnooze')}
        </button>
        <Link href="/call-list" className="rounded-md bg-white px-3 py-1.5 font-medium text-red-700 hover:bg-red-50">
          {t('barOpen')}
        </Link>
      </div>
    </div>
  )
}
