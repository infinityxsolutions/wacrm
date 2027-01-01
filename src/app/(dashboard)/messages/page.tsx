'use client'

import Link from 'next/link'
import { Suspense, useCallback, useEffect, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { Camera, Check, Inbox, Loader2, MessageCircle, MessageSquare, MessagesSquare } from 'lucide-react'
import { useFormatter, useTranslations } from 'next-intl'
import { toast } from 'sonner'

import { EmptyState } from '@/components/dashboard/empty-state'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { useCan } from '@/hooks/use-can'
import { MESSAGES_CHANGED_EVENT } from '@/hooks/use-needs-person'
import {
  CHAT_CHANNELS,
  CHAT_FILTERS,
  countChats,
  filterChats,
  parseChatFilter,
  type ChannelTab,
  type ChatChannel,
  type ChatItem,
} from '@/lib/messages/unified'

const POLL_MS = 30_000
const ICON: Record<ChatChannel, typeof Inbox> = {
  whatsapp: MessageSquare,
  instagram: Camera,
  messenger: MessageCircle,
  facebook_comment: MessagesSquare,
}
// Facebook comments have no tab of their own: they are under Comments.
const TABS: ChannelTab[] = ['every', 'whatsapp', 'instagram', 'messenger', 'comments']

/** GrowthXAi cannot answer an old Instagram comment by hand; the Instagram app can. */
const igComment = (c: ChatItem) => c.isComment && c.channel === 'instagram'

export default function MessagesPage() {
  return (
    <Suspense fallback={null}>
      <Messages />
    </Suspense>
  )
}

function Messages() {
  const t = useTranslations('AllMessages')
  const format = useFormatter()
  const router = useRouter()
  const params = useSearchParams()
  const canReply = useCan('send-messages')
  const filter = parseChatFilter(params.get('filter'))
  const raw = params.get('channel') as ChannelTab | null
  const tab: ChannelTab = raw && (TABS.includes(raw) || (CHAT_CHANNELS as readonly string[]).includes(raw)) ? raw : 'every'
  const [chats, setChats] = useState<ChatItem[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [now, setNow] = useState(() => new Date())

  const load = useCallback(async () => {
    const res = await fetch('/api/messages', { cache: 'no-store' }).catch(() => null)
    if (!res?.ok) return setFailed(true)
    const body = (await res.json()) as { chats: ChatItem[] }
    setChats(body.chats)
    setFailed(false)
    setNow(new Date())
  }, [])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set after the request, not during the effect
    void load()
    const timer = window.setInterval(() => void load(), POLL_MS)
    return () => window.clearInterval(timer)
  }, [load])

  const go = (next: { filter?: string; channel?: string }) => {
    const q = new URLSearchParams({ filter, channel: tab, ...next })
    router.replace(`/messages?${q}`, { scroll: false })
  }

  const done = async (c: ChatItem) => {
    setBusy(c.id)
    const res = await fetch('/api/messages/done', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: c.channel, id: c.id }),
    }).catch(() => null)
    setBusy(null)
    if (!res?.ok) return void toast.error(t('doneFailed'))
    setChats((list) => list?.map((x) => (x.id === c.id && x.channel === c.channel ? { ...x, state: 'answered', reason: null } : x)) ?? null)
    window.dispatchEvent(new Event(MESSAGES_CHANGED_EVENT))
  }

  const counts = countChats(chats ?? [])
  const badge = (k: ChannelTab) => (k === 'every' ? counts.needsPerson : (counts.byChannel[k] ?? 0))
  const filterCount = { needs_person: counts.needsPerson, waiting: counts.waiting, all: chats?.length ?? 0 }
  const shown = filterChats(chats ?? [], filter, tab)

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div>
        <h1 className="text-2xl font-semibold text-foreground">{t('title')}</h1>
        <p className="text-sm text-muted-foreground">{t('subtitle')}</p>
      </div>

      <div className="flex flex-wrap gap-2" role="group" aria-label={t('show')}>
        {CHAT_FILTERS.map((f) => (
          <Button key={f} size="sm" variant={filter === f ? 'default' : 'outline'} aria-pressed={filter === f} onClick={() => go({ filter: f })}>
            {t(`filter.${f}`)}
            <span className="ml-1 tabular-nums opacity-70">{filterCount[f]}</span>
          </Button>
        ))}
      </div>

      <div className="flex flex-wrap gap-1 border-b border-border" role="group" aria-label={t('platform')}>
        {TABS.map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={tab === k}
            onClick={() => go({ channel: k })}
            className={`-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium ${
              tab === k ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'
            }`}
          >
            {t(`channel.${k}`)}
            {badge(k) > 0 ? (
              <span className="rounded-full bg-destructive/10 px-1.5 text-xs text-destructive tabular-nums" title={t('filter.needs_person')}>
                {badge(k)}
              </span>
            ) : null}
          </button>
        ))}
      </div>

      {failed ? (
        <div className="flex flex-wrap items-center gap-3 text-sm text-destructive">
          {t('loadFailed')}
          <Button size="sm" variant="outline" onClick={() => void load()}>
            {t('retry')}
          </Button>
        </div>
      ) : null}

      {!chats ? (
        failed ? null : (
          <p className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> {t('loading')}
          </p>
        )
      ) : shown.length === 0 ? (
        <EmptyState icon={Inbox} title={t(filter === 'needs_person' ? 'emptyNeeds' : 'empty')} hint={t('emptyHint')} />
      ) : (
        <ul className="divide-y divide-border rounded-xl bg-card ring-1 ring-foreground/10">
          {shown.map((c) => {
            const Icon = ICON[c.channel]
            return (
              <li key={`${c.channel}:${c.id}`} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:flex-nowrap">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                  <Icon className="size-4" aria-hidden />
                </span>
                <div className="min-w-0 flex-1 basis-56">
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                    <span className="max-w-full truncate font-medium text-foreground">{c.name ?? t('unnamed')}</span>
                    <span className="text-xs text-muted-foreground">
                      {t(`channel.${c.channel}`)}
                      {c.isComment && c.channel === 'instagram' ? ` · ${t('comment')}` : ''} · {format.relativeTime(new Date(c.at), now)}
                    </span>
                    {c.reason ? <Badge variant="destructive">{t(`reason.${c.reason}`)}</Badge> : null}
                    {c.state === 'waiting' ? <Badge variant="secondary">{t('aiReplying')}</Badge> : null}
                  </p>
                  <p className="truncate text-sm text-muted-foreground">{c.preview || t('noText')}</p>
                  {igComment(c) && c.state !== 'answered' ? <p className="mt-0.5 text-xs text-muted-foreground">{t('igComment')}</p> : null}
                  {c.state !== 'answered' && !c.canReply ? <p className="mt-0.5 text-xs text-muted-foreground">{t(c.channel === 'whatsapp' ? 'lateWhatsapp' : 'late')}</p> : null}
                </div>
                <div className="flex shrink-0 gap-2">
                  {c.state !== 'answered' && canReply ? (
                    <Button size="sm" variant="ghost" disabled={busy !== null} title={t('doneHint')} onClick={() => void done(c)}>
                      {busy === c.id ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
                      {t('done')}
                    </Button>
                  ) : null}
                  <Link href={c.href} className={buttonVariants({ size: 'sm', variant: c.state === 'needs_person' ? 'default' : 'outline' })}>
                    {t(c.state === 'needs_person' && c.canReply && !c.isComment ? 'reply' : 'open')}
                  </Link>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
