'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { CheckCircle2, CircleAlert, Loader2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { CALLBACK_SOURCES, type CallbackSettings } from '@/lib/callbacks/settings';

interface Attempt {
  id: string;
  source: string;
  status: string;
  detail: string;
  summary: string;
  quote_service: string;
  quote_minor: number | null;
  handed_over: boolean;
  attempt_no: number;
  created_at: string;
  contacts: { name: string | null; phone: string | null } | null;
}

interface Payload {
  settings: CallbackSettings;
  noticeBody: string;
  checks: { templateStatus: string | null; voiceReady: boolean; aiReady: boolean; hasPrices: boolean };
  recent: Attempt[];
  options: { tags: { id: string; name: string }[]; stages: { id: string; name: string; pipelineName: string }[] };
}

const ZONES = ['Asia/Kolkata', 'Asia/Dubai', 'Asia/Singapore', 'Europe/London', 'America/New_York', 'America/Los_Angeles', 'Australia/Sydney', 'UTC'];

const toTime = (min: number) => `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
const fromTime = (v: string) => {
  const [h, m] = v.split(':').map(Number);
  return Number.isFinite(h) && Number.isFinite(m) ? (h as number) * 60 + (m as number) : NaN;
};

function Check({ ok, text }: { ok: boolean; text: string }) {
  return (
    <li className="flex items-start gap-2 text-sm">
      {ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-green-600" /> : <CircleAlert className="mt-0.5 size-4 shrink-0 text-amber-600" />}
      <span>{text}</span>
    </li>
  );
}

export default function CallbacksPage() {
  const t = useTranslations('CallbacksUi');
  const [data, setData] = useState<Payload | null>(null);
  const [form, setForm] = useState<CallbackSettings | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/callbacks/settings')
      .then(async (res) => {
        if (!res.ok) throw new Error('failed');
        return (await res.json()) as Payload;
      })
      .then((json) => {
        if (cancelled) return;
        setData(json);
        setForm(json.settings);
        setState('ready');
      })
      .catch(() => {
        if (!cancelled) setState('failed');
      });
    return () => {
      cancelled = true;
    };
  }, [reload]);

  async function save(next: CallbackSettings, done: string) {
    setSaving(true);
    const res = await fetch('/api/callbacks/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(next),
    }).catch(() => null);
    setSaving(false);
    if (!res?.ok) return void toast.error(t('saveFailed'));
    toast.success(done);
    setReload((n) => n + 1);
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t('copied'));
    } catch {
      toast.error(t('saveFailed'));
    }
  }

  if (state === 'loading' && !data) {
    return (
      <div className="flex items-center gap-2 p-6 text-muted-foreground">
        <Loader2 className="size-4 animate-spin" /> {t('loading')}
      </div>
    );
  }
  if (state === 'failed' || !data || !form) {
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

  const set = <K extends keyof CallbackSettings>(key: K, value: CallbackSettings[K]) => setForm({ ...form, [key]: value });
  const num = (key: 'delayMinutes' | 'maxAttempts' | 'retryAfterMinutes') => (e: React.ChangeEvent<HTMLInputElement>) => set(key, Number(e.target.value));
  const toggleSource = (s: (typeof CALLBACK_SOURCES)[number]) =>
    set('sources', form.sources.includes(s) ? form.sources.filter((x) => x !== s) : [...form.sources, s]);
  const toggleId = (key: 'allowTagIds' | 'allowStageIds', id: string) =>
    set(key, form[key].includes(id) ? form[key].filter((x) => x !== id) : form[key].length >= 10 ? form[key] : [...form[key], id]);
  const { checks } = data;

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-4 sm:p-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        <p className="text-sm text-muted-foreground">{t('subtitle')}</p>
      </div>

      <Card>
        <CardContent className="flex items-center justify-between gap-4 pt-6">
          <div>
            <p className="font-medium">{data.settings.enabled ? t('enabled') : t('disabled')}</p>
            <p className="text-xs text-muted-foreground">{t('killHint')}</p>
          </div>
          <Switch
            checked={data.settings.enabled}
            disabled={saving}
            onCheckedChange={(on) => save({ ...data.settings, enabled: on }, on ? t('turnedOn') : t('turnedOff'))}
            aria-label={t('enabled')}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('checksTitle')}</CardTitle>
          <CardDescription>{t('checksHint')}</CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="space-y-2">
            <Check
              ok={checks.templateStatus === 'APPROVED'}
              text={checks.templateStatus === 'APPROVED' ? t('checkTemplateOk', { name: data.settings.noticeTemplate }) : t('checkTemplateNo', { name: data.settings.noticeTemplate })}
            />
            <Check ok={checks.voiceReady} text={checks.voiceReady ? t('checkVoiceOk') : t('checkVoiceNo')} />
            <Check ok={checks.aiReady} text={checks.aiReady ? t('checkAiOk') : t('checkAiNo')} />
            <Check ok={checks.hasPrices} text={checks.hasPrices ? t('checkPricesOk') : t('checkPricesNo')} />
          </ul>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('whoTitle')}</CardTitle>
          <CardDescription>{t('whoHint')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {CALLBACK_SOURCES.map((s) => (
            <label key={s} className="flex items-center justify-between gap-4 text-sm">
              <span>{t(`source.${s}`)}</span>
              <Switch checked={form.sources.includes(s)} onCheckedChange={() => toggleSource(s)} aria-label={t(`source.${s}`)} />
            </label>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('crmTitle')}</CardTitle>
          <CardDescription>{t('crmHint')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label>{t('crmTags')}</Label>
            {data.options.tags.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('crmNoTags')}</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {data.options.tags.map((tag) => (
                  <Button key={tag.id} type="button" size="sm" variant={form.allowTagIds.includes(tag.id) ? 'default' : 'outline'} onClick={() => toggleId('allowTagIds', tag.id)}>
                    {tag.name}
                  </Button>
                ))}
              </div>
            )}
          </div>
          <div className="space-y-2">
            <Label>{t('crmStages')}</Label>
            {data.options.stages.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('crmNoStages')}</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {data.options.stages.map((st) => (
                  <Button key={st.id} type="button" size="sm" variant={form.allowStageIds.includes(st.id) ? 'default' : 'outline'} onClick={() => toggleId('allowStageIds', st.id)}>
                    {st.pipelineName ? `${st.pipelineName}: ${st.name}` : st.name}
                  </Button>
                ))}
              </div>
            )}
          </div>
          <p className="text-xs text-muted-foreground">{t('crmLimit')}</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('hoursTitle')}</CardTitle>
          <CardDescription>{t('hoursHint')}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-3">
          <div className="space-y-1">
            <Label htmlFor="cb-tz">{t('timezone')}</Label>
            <Input id="cb-tz" list="cb-zones" value={form.timezone} onChange={(e) => set('timezone', e.target.value)} />
            <datalist id="cb-zones">
              {ZONES.map((z) => (
                <option key={z} value={z} />
              ))}
            </datalist>
          </div>
          <div className="space-y-1">
            <Label htmlFor="cb-from">{t('from')}</Label>
            <Input id="cb-from" type="time" value={toTime(form.hoursStartMin)} onChange={(e) => set('hoursStartMin', fromTime(e.target.value))} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="cb-to">{t('to')}</Label>
            <Input id="cb-to" type="time" value={toTime(Math.min(form.hoursEndMin, 1439))} onChange={(e) => set('hoursEndMin', fromTime(e.target.value))} />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('timingTitle')}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-3">
          <div className="space-y-1">
            <Label htmlFor="cb-delay">{t('delay')}</Label>
            <Input id="cb-delay" type="number" min={1} max={120} value={form.delayMinutes} onChange={num('delayMinutes')} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="cb-attempts">{t('attempts')}</Label>
            <Input id="cb-attempts" type="number" min={1} max={3} value={form.maxAttempts} onChange={num('maxAttempts')} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="cb-retry">{t('retryAfter')}</Label>
            <Input id="cb-retry" type="number" min={30} max={1440} step={30} value={form.retryAfterMinutes} onChange={num('retryAfterMinutes')} />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('messageTitle')}</CardTitle>
          <CardDescription>{t('messageHint')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-1 sm:col-span-1">
              <Label htmlFor="cb-biz">{t('businessName')}</Label>
              <Input id="cb-biz" maxLength={60} value={form.businessName} onChange={(e) => set('businessName', e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="cb-tpl">{t('templateName')}</Label>
              <Input id="cb-tpl" value={form.noticeTemplate} onChange={(e) => set('noticeTemplate', e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="cb-lang">{t('language')}</Label>
              <Input id="cb-lang" value={form.noticeLanguage} onChange={(e) => set('noticeLanguage', e.target.value)} />
            </div>
          </div>
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <Label>{t('templateBody')}</Label>
              <Button size="sm" variant="outline" onClick={() => copy(data.noticeBody)}>
                {t('copy')}
              </Button>
            </div>
            <pre className="whitespace-pre-wrap rounded-md border bg-muted p-3 text-xs">{data.noticeBody}</pre>
            <p className="text-xs text-muted-foreground">{t('templateBodyHint')}</p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('rulesTitle')}</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            <li>{t('rule1')}</li>
            <li>{t('rule2')}</li>
            <li>{t('rule3')}</li>
            <li>{t('rule4')}</li>
          </ul>
        </CardContent>
      </Card>

      <div className="flex justify-end">
        <Button disabled={saving} onClick={() => save(form, t('saved'))}>
          {saving ? <Loader2 className="mr-2 size-4 animate-spin" /> : null}
          {t('save')}
        </Button>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t('recentTitle')}</CardTitle>
        </CardHeader>
        <CardContent>
          {data.recent.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('recentEmpty')}</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('colContact')}</TableHead>
                    <TableHead>{t('colSource')}</TableHead>
                    <TableHead>{t('colStatus')}</TableHead>
                    <TableHead>{t('colResult')}</TableHead>
                    <TableHead>{t('colWhen')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.recent.map((a) => (
                    <TableRow key={a.id}>
                      <TableCell>
                        <div className="font-medium">{a.contacts?.name || a.contacts?.phone || '-'}</div>
                        {a.contacts?.name && a.contacts.phone ? <div className="text-xs text-muted-foreground">{a.contacts.phone}</div> : null}
                      </TableCell>
                      <TableCell>{CALLBACK_SOURCES.includes(a.source as (typeof CALLBACK_SOURCES)[number]) ? t(`source.${a.source as (typeof CALLBACK_SOURCES)[number]}`) : a.source}</TableCell>
                      <TableCell>
                        <Badge variant={a.status === 'failed' ? 'destructive' : 'secondary'}>{t(`status.${a.status}`)}</Badge>
                        {a.handed_over ? <Badge className="ml-1" variant="outline">{t('handedOver')}</Badge> : null}
                      </TableCell>
                      <TableCell className="max-w-xs text-xs text-muted-foreground">{a.summary || a.detail || ''}</TableCell>
                      <TableCell className="whitespace-nowrap text-xs">{new Date(a.created_at).toLocaleString()}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
