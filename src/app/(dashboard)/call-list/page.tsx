'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { Camera, Download, Loader2, MessageCircle, MessageSquare, Phone, PhoneCall } from 'lucide-react'
import { useFormatter, useTranslations } from 'next-intl'
import { toast } from 'sonner'

import { EmptyState } from '@/components/dashboard/empty-state'
import { CALL_LIST_CHANGED_EVENT } from '@/components/layout/urgent-bar'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useCan } from '@/hooks/use-can'
import { toCsv } from '@/lib/call-list/csv'
import { FOLLOW_UP_STATUSES, LEAD_LEVELS, type CallListItem, type LeadLevel } from '@/lib/call-list/rules'
import { LEAD_CHANNELS } from '@/lib/leads/list'

const POLL_MS = 60_000
const KNOWN_CHANNELS = new Set<string>(LEAD_CHANNELS)
const ICON = { whatsapp: MessageSquare, instagram: Camera, messenger: MessageCircle, facebook_comment: MessageCircle }
const EDGE: Record<LeadLevel, string> = {
  urgent: 'ring-2 ring-red-500/60',
  ready: 'ring-1 ring-foreground/10',
  later: 'ring-1 ring-foreground/10',
}

export default function CallListPage() {
  const t = useTranslations('CallList')
  const tChannel = useTranslations('LeadsUi.channel')
  const format = useFormatter()
  const canEdit = useCan('send-messages')
  const [items, setItems] = useState<CallListItem[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [now, setNow] = useState(() => new Date())

  const load = useCallback(async () => {
    const res = await fetch('/api/call-list', { cache: 'no-store' }).catch(() => null)
    if (!res?.ok) return setFailed(true)
    setItems(((await res.json()) as { items: CallListItem[] }).items)
    setFailed(false)
    setNow(new Date())
  }, [])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set after the request, not during the effect
    void load()
    const timer = window.setInterval(() => void load(), POLL_MS)
    return () => window.clearInterval(timer)
  }, [load])

  const save = async (item: CallListItem, patch: { status?: CallListItem['status']; note?: string }) => {
    const res = await fetch('/api/call-list', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: item.key, ...patch }),
    }).catch(() => null)
    if (!res?.ok) return void toast.error(t('saveFailed'))
    toast.success(t('saved'))
    window.dispatchEvent(new Event(CALL_LIST_CHANGED_EVENT))
    await load()
  }

  const source = (s: string) => (KNOWN_CHANNELS.has(s) ? tChannel(s) : s)
  const clock = (iso: string) => format.dateTime(new Date(iso), { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
  const todo = (i: CallListItem) => t(`todo.${i.phone ? 'call' : 'reply'}`)

  const download = () => {
    const head = ['level', 'name', 'phone', 'interest', 'why', 'said', 'form', 'callTime', 'replyBy', 'status', 'note', 'source'].map((k) => t(`col.${k}`))
    const rows = (items ?? []).map((i) => [
      t(`level.${i.level}`),
      i.name ?? t('unnamed'),
      i.phone ?? '',
      i.interest ?? '',
      i.reasons.map((r) => t(`reason.${r}`)).join('; '),
      i.said.join(' | '),
      i.answers.map((a) => `${a.question} ${a.answer}`).join(' | '),
      i.callTime ?? i.preferredTime ?? '',
      i.replyBy ? clock(i.replyBy) : '',
      t(`status.${i.status ?? 'to_do'}`),
      i.note ?? '',
      source(i.source),
    ])
    const url = URL.createObjectURL(new Blob([toCsv([head, ...rows])], { type: 'text/csv;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `call-list-${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-foreground">{t('title')}</h1>
          <p className="text-sm text-muted-foreground">{t('subtitle')}</p>
        </div>
        <Button variant="outline" size="sm" disabled={!items?.length} onClick={download}>
          <Download className="size-4" />
          {t('download')}
        </Button>
      </div>

      {failed ? (
        <div className="flex flex-wrap items-center gap-3 text-sm text-destructive">
          {t('loadFailed')}
          <Button size="sm" variant="outline" onClick={() => void load()}>
            {t('retry')}
          </Button>
        </div>
      ) : null}
      {!items && !failed ? (
        <p className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> {t('loading')}
        </p>
      ) : null}
      {items?.length === 0 ? <EmptyState icon={Phone} title={t('empty')} hint={t('emptyHint')} /> : null}

      {LEAD_LEVELS.map((level) => {
        const group = (items ?? []).filter((i) => i.level === level)
        if (group.length === 0) return null
        return (
          <section key={level} className="space-y-3">
            <h2 className={`flex items-baseline gap-2 text-base font-semibold ${level === 'urgent' ? 'text-red-600 dark:text-red-400' : 'text-foreground'}`}>
              {t(`level.${level}`)}
              <span className="text-sm font-normal text-muted-foreground">
                {group.length} · {t(`levelHint.${level}`)}
              </span>
            </h2>
            <ul className="space-y-3">
              {group.map((i) => (
                <li key={i.key} className={`space-y-3 rounded-xl bg-card p-4 ${EDGE[level]}`}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 basis-64 space-y-1">
                      <p className="text-sm">
                        <span className="font-semibold text-foreground">{i.name ?? t('unnamed')}</span>
                        <span className="text-muted-foreground">
                          {i.interest ? ` · ${i.interest}` : ''} · {source(i.source)} · {format.relativeTime(new Date(i.lastAt), now)}
                        </span>
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {i.replyBy ? (
                          <Badge variant="destructive">{t('replyBy', { time: clock(i.replyBy) })}</Badge>
                        ) : null}
                        {i.reasons
                          .filter((r) => r !== 'reply_ending' && r !== 'reply_waiting')
                          .map((r) => (
                            <Badge key={r} variant="secondary">
                              {t(`reason.${r}`)}
                            </Badge>
                          ))}
                        {i.callNow ? <Badge>{t('callNow', { time: i.callTime! })}</Badge> : null}
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {i.phone ? (
                        <a href={`tel:+${i.phone.replace(/\D/g, '')}`} className={buttonVariants({ size: 'sm' })}>
                          <PhoneCall className="size-4" />
                          {t('call', { phone: `+${i.phone.replace(/\D/g, '')}` })}
                        </a>
                      ) : null}
                      {i.chats.map((c) => {
                        const Icon = ICON[c.channel]
                        return (
                          <Link key={c.href} href={c.href} className={buttonVariants({ size: 'sm', variant: i.phone ? 'outline' : 'default' })}>
                            <Icon className="size-4" />
                            {t('chat', { channel: c.channel })}
                          </Link>
                        )
                      })}
                    </div>
                  </div>

                  <div className="space-y-1 text-sm">
                    <p className="text-foreground">{todo(i)}</p>
                    {i.said.length > 0 ? (
                      <p className="text-muted-foreground">
                        {t('said')} {i.said.map((s) => `“${s}”`).join(' ')}
                      </p>
                    ) : null}
                    {i.answers.length > 0 ? (
                      <ul className="text-muted-foreground">
                        {i.answers.map((a) => (
                          <li key={a.question}>
                            <span className="first-letter:uppercase">{a.question}</span> <b className="font-medium text-foreground">{a.answer}</b>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {i.preferredTime ? <p className="text-muted-foreground">{t('preferred', { time: i.preferredTime })}</p> : null}
                  </div>

                  <div className="grid gap-2 sm:grid-cols-[12rem_1fr]">
                    <select
                      className="h-9 rounded-md border border-border bg-background px-2 text-sm text-foreground disabled:opacity-60"
                      aria-label={t('col.status')}
                      disabled={!canEdit}
                      value={i.status ?? 'to_do'}
                      onChange={(e) => void save(i, { status: e.target.value === 'to_do' ? null : (e.target.value as CallListItem['status']) })}
                    >
                      {['to_do', ...FOLLOW_UP_STATUSES].map((s) => (
                        <option key={s} value={s}>
                          {t(`status.${s}`)}
                        </option>
                      ))}
                    </select>
                    <Textarea
                      rows={1}
                      maxLength={1000}
                      className="min-h-9"
                      disabled={!canEdit}
                      placeholder={t('notePlaceholder')}
                      aria-label={t('col.note')}
                      value={notes[i.key] ?? i.note ?? ''}
                      onChange={(e) => setNotes((n) => ({ ...n, [i.key]: e.target.value }))}
                      onBlur={(e) => {
                        if (e.target.value.trim() !== (i.note ?? '')) void save(i, { note: e.target.value })
                      }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )
      })}
    </div>
  )
}
