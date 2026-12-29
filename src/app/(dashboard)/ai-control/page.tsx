'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { CircleCheck, Loader2, PauseCircle } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { AiControls } from '@/lib/ai-controls/controls';
import type { FeedItem } from '@/lib/ai-controls/feed';

interface Payload {
  controls: AiControls;
  feed: FeedItem[];
}

const KINDS = ['reply', 'handoff', 'blocked', 'paused', 'resumed', 'first_message', 'call_back', 'capture_phone', 'add_note', 'save_answer', 'ready_to_book', 'book_appointment', 'mark_refusal', 'tag', 'deal_move'];
const CHANNELS = ['whatsapp', 'instagram', 'call', 'system', 'facebook'];

export default function AiControlPage() {
  const t = useTranslations('AiControlUi');
  const locale = useLocale();
  const [data, setData] = useState<Payload | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/ai-controls')
      .then(async (res) => {
        if (!res.ok) throw new Error('failed');
        return (await res.json()) as Payload;
      })
      .then((json) => {
        if (cancelled) return;
        setData(json);
        setState('ready');
      })
      .catch(() => {
        if (!cancelled) setState('failed');
      });
    return () => {
      cancelled = true;
    };
  }, [reload]);

  async function setPaused(paused: boolean) {
    setSaving(true);
    const res = await fetch('/api/ai-controls', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paused, reason }),
    }).catch(() => null);
    setSaving(false);
    if (!res?.ok) return void toast.error(t('saveFailed'));
    toast.success(paused ? t('pausedToast') : t('resumedToast'));
    setReason('');
    setReload((n) => n + 1);
  }

  if (state === 'loading' && !data) {
    return (
      <div className="flex items-center gap-2 p-6 text-muted-foreground">
        <Loader2 className="size-4 animate-spin" /> {t('loading')}
      </div>
    );
  }
  if (state === 'failed' || !data) {
    return (
      <div className="space-y-3 p-6">
        <p className="text-sm text-destructive">{t('loadFailed')}</p>
        <Button
          variant="outline"
          onClick={() => {
            setState('loading');
            setReload((n) => n + 1);
          }}
        >
          {t('retry')}
        </Button>
      </div>
    );
  }

  const { controls, feed } = data;
  const when = (iso: string) => new Date(iso).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
  const kindLabel = (k: string) => (KINDS.includes(k) ? t(`kind.${k}`) : k);
  const channelLabel = (c: string) => (CHANNELS.includes(c) ? t(`channel.${c}`) : c);

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-4 sm:p-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        <p className="text-sm text-muted-foreground">{t('subtitle')}</p>
      </div>

      <Card className={controls.paused ? 'border-amber-500' : undefined}>
        <CardContent className="space-y-4 pt-6">
          <div className="flex items-start gap-3">
            {controls.paused ? <PauseCircle className="mt-0.5 size-6 shrink-0 text-amber-600" /> : <CircleCheck className="mt-0.5 size-6 shrink-0 text-green-600" />}
            <div className="space-y-1">
              <p className="font-medium">{controls.paused ? t('pausedTitle') : t('running')}</p>
              {controls.paused ? (
                <>
                  {controls.pausedAt && <p className="text-sm text-muted-foreground">{t('pausedSince', { when: when(controls.pausedAt) })}</p>}
                  {controls.reason && <p className="text-sm text-muted-foreground">{t('pausedReason', { reason: controls.reason })}</p>}
                </>
              ) : (
                <p className="text-sm text-muted-foreground">{t('runningHint')}</p>
              )}
            </div>
          </div>

          {!controls.paused && (
            <div className="space-y-2">
              <Label htmlFor="pause-reason">{t('reasonLabel')}</Label>
              <Input id="pause-reason" value={reason} maxLength={300} placeholder={t('reasonPlaceholder')} onChange={(e) => setReason(e.target.value)} />
            </div>
          )}

          <Button variant={controls.paused ? 'default' : 'destructive'} disabled={saving} onClick={() => setPaused(!controls.paused)}>
            {saving && <Loader2 className="mr-2 size-4 animate-spin" />}
            {controls.paused ? t('resume') : t('pause')}
          </Button>
          <p className="text-xs text-muted-foreground">{t('adminOnly')}</p>
        </CardContent>
      </Card>

      <div className="grid gap-4 sm:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t('coversTitle')}</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="list-disc space-y-1 pl-5 text-sm">
              {(t.raw('covers') as string[]).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t('keepsTitle')}</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="list-disc space-y-1 pl-5 text-sm">
              {(t.raw('keeps') as string[]).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('activityTitle')}</CardTitle>
        </CardHeader>
        <CardContent>
          {feed.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('activityEmpty')}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('colWhen')}</TableHead>
                  <TableHead>{t('colChannel')}</TableHead>
                  <TableHead>{t('colWhat')}</TableHead>
                  <TableHead>{t('colContact')}</TableHead>
                  <TableHead>{t('colDetail')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {feed.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell className="whitespace-nowrap text-xs">{when(item.at)}</TableCell>
                    <TableCell>
                      <Badge variant="secondary">{channelLabel(item.channel)}</Badge>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-sm">{kindLabel(item.kind)}</TableCell>
                    <TableCell className="text-sm">{item.contact ?? '—'}</TableCell>
                    <TableCell className="max-w-xs break-words text-xs text-muted-foreground">{item.detail}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
