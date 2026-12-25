'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Loader2, Send, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';

const EVENTS = ['new_lead', 'needs_reply', 'booking', 'daily_summary'] as const;
type AlertEvent = (typeof EVENTS)[number];

interface Recipient {
  id: string;
  name: string;
  phone: string;
  events: AlertEvent[];
  enabled: boolean;
}
interface TemplateState {
  name: string;
  status: string | null;
}
interface LogRow {
  id: string;
  event: AlertEvent | 'test';
  status: 'sending' | 'sent' | 'failed' | 'skipped';
  detail: string;
  created_at: string;
  owner_alert_recipients: { name: string | null; phone: string | null } | null;
  contacts: { name: string | null } | null;
}
interface ReplyRow {
  id: string;
  kind: 'button' | 'text' | 'voice' | 'other';
  outcome: 'booked' | 'call_back' | 'not_interested' | null;
  body: string;
  created_at: string;
  owner_alert_recipients: { name: string | null; phone: string | null } | null;
  contacts: { name: string | null } | null;
}
interface Payload {
  recipients: Recipient[];
  max: number;
  templates: TemplateState[];
  templatePayloads: { name: string }[];
  recent: LogRow[];
  replies: ReplyRow[];
  transcription: boolean;
}

/**
 * Settings > Owner alerts: the numbers that get a WhatsApp message for each new
 * lead, each lead who needs a person, each booking and the 9 PM summary.
 */
export function OwnerAlertsSettings() {
  const t = useTranslations('OwnerAlertsUi');
  const [data, setData] = useState<Payload | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [newPhone, setNewPhone] = useState('');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = await fetch('/api/owner-alerts').catch(() => null);
      if (cancelled) return;
      if (!res?.ok) return void setState('failed');
      setData((await res.json()) as Payload);
      setState('ready');
    })();
    return () => {
      cancelled = true;
    };
  }, [reload]);

  async function call(key: string, url: string, init: RequestInit, okMessage: string) {
    setBusy(key);
    const res = await fetch(url, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    }).catch(() => null);
    setBusy(null);
    if (res?.ok) {
      toast.success(okMessage);
      setReload((n) => n + 1);
      return true;
    }
    const err = res ? ((await res.json().catch(() => null)) as { error?: string } | null) : null;
    toast.error(err?.error ?? t('saveFailed'));
    return false;
  }

  async function add() {
    const ok = await call(
      'add',
      '/api/owner-alerts',
      { method: 'POST', body: JSON.stringify({ name: newName, phone: newPhone }) },
      t('added'),
    );
    if (ok) {
      setNewName('');
      setNewPhone('');
    }
  }

  function update(r: Recipient, patch: Partial<Recipient>) {
    void call(`edit-${r.id}`, `/api/owner-alerts/${r.id}`, { method: 'PATCH', body: JSON.stringify(patch) }, t('saved'));
  }

  function toggleEvent(r: Recipient, event: AlertEvent, on: boolean) {
    const events = on ? [...new Set([...r.events, event])] : r.events.filter((e) => e !== event);
    update(r, { events });
  }

  async function submitTemplates() {
    if (!data) return;
    const missing = data.templatePayloads.filter((p) => !data.templates.find((tm) => tm.name === p.name)?.status);
    if (missing.length === 0) return;
    if (!window.confirm(t('submitConfirm', { count: missing.length }))) return;
    setBusy('templates');
    let failed = 0;
    for (const payload of missing) {
      const res = await fetch('/api/whatsapp/templates/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }).catch(() => null);
      if (!res?.ok) failed += 1;
    }
    setBusy(null);
    if (failed === 0) toast.success(t('submitted'));
    else toast.error(t('submitFailed', { count: failed }));
    setReload((n) => n + 1);
  }

  if (state === 'loading') {
    return (
      <div className="flex justify-center p-6">
        <Loader2 className="h-5 w-5 animate-spin" aria-label={t('loading')} />
      </div>
    );
  }
  if (state === 'failed' || !data) return <p className="text-sm text-muted-foreground">{t('loadFailed')}</p>;

  const missingTemplates = data.templates.filter((tm) => !tm.status).length;
  const allApproved = data.templates.every((tm) => tm.status === 'APPROVED');
  const atLimit = data.recipients.length >= data.max;

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>{t('title')}</CardTitle>
          <CardDescription>{t('subtitle')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <h3 className="text-sm font-medium">{t('templatesTitle')}</h3>
            <ul className="divide-y rounded-md border">
              {data.templates.map((tm) => (
                <li key={tm.name} className="flex items-center justify-between gap-2 p-2 text-sm">
                  <span className="font-mono text-xs">{tm.name}</span>
                  <Badge variant={tm.status === 'APPROVED' ? 'outline' : tm.status ? 'secondary' : 'destructive'}>
                    {tm.status ? t(`templateStatus.${tm.status in STATUS_KEYS ? tm.status : 'OTHER'}`) : t('templateStatus.NONE')}
                  </Badge>
                </li>
              ))}
            </ul>
            {!allApproved ? <p className="text-xs text-muted-foreground">{t('templatesHint')}</p> : null}
            {missingTemplates > 0 ? (
              <Button variant="outline" onClick={submitTemplates} disabled={busy === 'templates'}>
                {busy === 'templates' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                {t('submitTemplates', { count: missingTemplates })}
              </Button>
            ) : null}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('numbersTitle')}</CardTitle>
          <CardDescription>{t('numbersSubtitle', { max: data.max })}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {data.recipients.length === 0 ? <p className="text-sm text-muted-foreground">{t('noNumbers')}</p> : null}
          <ul className="space-y-3">
            {data.recipients.map((r) => (
              <li key={r.id} className="space-y-3 rounded-md border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{r.name || t('unnamed')}</p>
                    <p className="text-xs text-muted-foreground">+{r.phone}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Label htmlFor={`oa-on-${r.id}`} className="text-xs">
                      {t('enabled')}
                    </Label>
                    <Switch id={`oa-on-${r.id}`} checked={r.enabled} onCheckedChange={(v) => update(r, { enabled: v })} />
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => call(`test-${r.id}`, `/api/owner-alerts/${r.id}/test`, { method: 'POST' }, t('testSent'))}
                      disabled={busy === `test-${r.id}` || !r.enabled}
                    >
                      {busy === `test-${r.id}` ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : <Send className="mr-1 h-3 w-3" />}
                      {t('sendTest')}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={t('remove')}
                      onClick={() => {
                        if (window.confirm(t('removeConfirm'))) {
                          void call(`del-${r.id}`, `/api/owner-alerts/${r.id}`, { method: 'DELETE' }, t('removed'));
                        }
                      }}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {EVENTS.map((e) => (
                    <label key={e} className="flex items-center gap-2 text-sm">
                      <Checkbox checked={r.events.includes(e)} onCheckedChange={(v) => toggleEvent(r, e, v === true)} />
                      {t(`events.${e}`)}
                    </label>
                  ))}
                </div>
              </li>
            ))}
          </ul>

          {!atLimit ? (
            <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
              <div className="space-y-1">
                <Label htmlFor="oa-name">{t('name')}</Label>
                <Input id="oa-name" value={newName} placeholder={t('namePlaceholder')} onChange={(e) => setNewName(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="oa-phone">{t('phone')}</Label>
                <Input id="oa-phone" value={newPhone} placeholder="+91 98765 43210" onChange={(e) => setNewPhone(e.target.value)} />
              </div>
              <Button onClick={add} disabled={busy === 'add' || !newPhone.trim()}>
                {busy === 'add' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                {t('add')}
              </Button>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{t('atLimit', { max: data.max })}</p>
          )}
          <p className="text-xs text-muted-foreground">{t('phoneHint')}</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('repliesTitle')}</CardTitle>
          <CardDescription>{t('repliesSubtitle')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {!data.transcription ? <p className="text-xs text-muted-foreground">{t('voiceHint')}</p> : null}
          {data.replies.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('noReplies')}</p>
          ) : (
            <ul className="divide-y rounded-md border">
              {data.replies.map((row) => (
                <li key={row.id} className="space-y-1 p-2 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0 truncate">
                      {[row.contacts?.name || t('unnamed'), row.owner_alert_recipients?.name || row.owner_alert_recipients?.phone]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                    <Badge variant="outline">{row.outcome ? t(`outcome.${row.outcome}`) : t(`replyKind.${row.kind}`)}</Badge>
                  </div>
                  {row.body && row.kind !== 'button' ? <p className="text-xs text-muted-foreground">{row.body}</p> : null}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('recentTitle')}</CardTitle>
        </CardHeader>
        <CardContent>
          {data.recent.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('noneYet')}</p>
          ) : (
            <ul className="divide-y rounded-md border">
              {data.recent.map((row) => (
                <li key={row.id} className="flex flex-col gap-1 p-2 text-sm sm:flex-row sm:items-center sm:justify-between">
                  <span className="min-w-0 truncate">
                    {[t(`events.${row.event}`), row.contacts?.name, row.owner_alert_recipients?.name || row.owner_alert_recipients?.phone]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                  <span className="flex flex-wrap items-center gap-2">
                    <Badge variant={row.status === 'failed' ? 'destructive' : 'outline'}>{t(`logStatus.${row.status}`)}</Badge>
                    {row.detail ? <span className="text-xs text-muted-foreground">{row.detail}</span> : null}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

const STATUS_KEYS: Record<string, true> = { APPROVED: true, PENDING: true, REJECTED: true, DRAFT: true, PAUSED: true, DISABLED: true };
