'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { useAuth } from '@/hooks/use-auth'
import { getNotificationPermission, readBrowserNotifyPref } from '@/lib/notifications/browser-notify'

const POLL_MS = 60_000
export const MESSAGES_CHANGED_EVENT = 'growthxai:messages-changed'

interface Waiting {
  channel: string
  id: string
  name: string | null
  href: string
  at: string
}

/**
 * How many chats, on any channel, need a person. Also tells the team when a
 * new one appears: a message on screen, and a desktop alert for people who
 * switched those on. What was already waiting when the page opened stays quiet.
 */
export function useNeedsPerson(): number {
  const { accountId } = useAuth()
  const router = useRouter()
  const t = useTranslations('AllMessages')
  const [count, setCount] = useState(0)
  const notify = useRef<(chat: Waiting) => void>(() => {})

  useEffect(() => {
    notify.current = (chat) => {
      const title = t('alertTitle', { name: chat.name ?? t('unnamed') })
      const body = t(`channel.${chat.channel}`)
      toast(title, { description: body, duration: 15_000, action: { label: t('open'), onClick: () => router.push(chat.href) } })
      if (!readBrowserNotifyPref() || getNotificationPermission() !== 'granted' || document.visibilityState === 'visible') return
      try {
        const n = new Notification(title, { body, tag: `needs-person:${chat.id}` })
        n.onclick = () => {
          window.focus()
          router.push(chat.href)
          n.close()
        }
      } catch {
        // Some browsers refuse the constructor; the message on screen is enough.
      }
    }
  })

  useEffect(() => {
    if (!accountId) return
    let cancelled = false
    let seen: Set<string> | null = null
    const check = async () => {
      const res = await fetch('/api/messages?counts=1', { cache: 'no-store' }).catch(() => null)
      if (!res?.ok || cancelled) return
      const body = (await res.json()) as { needsPerson: Waiting[] }
      if (cancelled) return
      setCount(body.needsPerson.length)
      // The time is part of the key: a chat that needs a person again is news again.
      const keys = new Set(body.needsPerson.map((c) => `${c.channel}:${c.id}:${c.at}`))
      if (seen) {
        const known = seen
        body.needsPerson
          .filter((c) => !known.has(`${c.channel}:${c.id}:${c.at}`))
          .slice(0, 3)
          .forEach((c) => notify.current(c))
      }
      seen = new Set([...(seen ?? []), ...keys])
    }
    void check()
    const timer = window.setInterval(() => void check(), POLL_MS)
    const refresh = () => void check()
    window.addEventListener(MESSAGES_CHANGED_EVENT, refresh)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      window.removeEventListener(MESSAGES_CHANGED_EVENT, refresh)
    }
  }, [accountId])

  return count
}
