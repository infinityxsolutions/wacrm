'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';

interface Settings {
  enabled: boolean;
  templateName: string;
  language: string;
}
interface Attempt {
  id: string;
  source: string;
  status: 'sending' | 'sent' | 'failed' | 'skipped';
  detail: string;
  created_at: string;
  contacts: { name: string | null; phone: string | null } | null;
}

/** The "message new leads straight away" switch, its template, and what recently happened. */
export function FirstTouchCard() {
  const t = useTranslations('FirstTouchUi');
  const [settings, setSettings] = useState<Settings | null>(null);
  const [templateStatus, setTemplateStatus] = useState<string | null>(null);
  const [recent, setRecent] = useState<Attempt[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = await fetch('/api/first-touch/settings').catch(() => null);
      if (cancelled) return;
      if (!res?.ok) return void setState('failed');
      const body = (await res.json()) as { settings: Settings; templateStatus: string | null; recent: Attempt[] };
      setSettings(body.settings);
      setTemplateStatus(body.templateStatus);
      setRecent(body.recent);
      setState('ready');
    })();
    return () => {
      cancelled = true;
    };
  }, [reload]);

  async function save() {
    if (!settings) return;
    setSaving(true);
    const res = await fetch('/api/first-touch/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    }).catch(() => null);
    setSaving(false);
    if (res?.ok) {
      toast.success(t('saved'));
      return void setReload((n) => n + 1);
    }
    const err = res ? ((await res.json().catch(() => null)) as { error?: string } | null) : null;
    toast.error(err?.error ?? t('saveFailed'));
  }

  if (state === 'loading') {
    return (
      <div className="flex justify-center p-6">
        <Loader2 className="h-5 w-5 animate-spin" aria-label={t('loading')} />
      </div>
    );
  }
  if (state === 'failed' || !settings) return <p className="text-sm text-muted-foreground">{t('loadFailed')}</p>;

  const approved = templateStatus === 'APPROVED';

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('subtitle')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <Label htmlFor="ft-enabled">{t('enabled')}</Label>
            <p className="text-xs text-muted-foreground">{t('enabledHint')}</p>
          </div>
          <Switch id="ft-enabled" checked={settings.enabled} onCheckedChange={(v) => setSettings({ ...settings, enabled: v })} />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="ft-template">{t('template')}</Label>
            <Input id="ft-template" value={settings.templateName} onChange={(e) => setSettings({ ...settings, templateName: e.target.value.toLowerCase() })} />
            <p className="text-xs text-muted-foreground">{t('templateHint')}</p>
          </div>
          <div className="space-y-1">
            <Label htmlFor="ft-language">{t('language')}</Label>
            <Input id="ft-language" value={settings.language} onChange={(e) => setSettings({ ...settings, language: e.target.value })} />
          </div>
        </div>

        <p className="flex flex-wrap items-center gap-2 text-sm">
          {t('templateStatus')}
          <Badge variant={approved ? 'outline' : 'destructive'}>{templateStatus ? t(`status.${templateStatus}`) : t('status.NONE')}</Badge>
        </p>
        {settings.enabled && !approved ? <p className="text-sm text-destructive">{t('notApproved')}</p> : null}

        <Button onClick={save} disabled={saving}>
          {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
          {t('save')}
        </Button>

        <div className="space-y-2">
          <h3 className="text-sm font-medium">{t('recent')}</h3>
          {recent.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('noneYet')}</p>
          ) : (
            <ul className="divide-y rounded-md border">
              {recent.map((a) => (
                <li key={a.id} className="flex flex-col gap-1 p-2 text-sm sm:flex-row sm:items-center sm:justify-between">
                  <span className="min-w-0 truncate">{[a.contacts?.name || t('unnamed'), a.contacts?.phone].filter(Boolean).join(' · ')}</span>
                  <span className="flex flex-wrap items-center gap-2">
                    <Badge variant={a.status === 'failed' ? 'destructive' : 'outline'}>{t(`attempt.${a.status}`)}</Badge>
                    {a.detail ? <span className="text-xs text-muted-foreground">{a.detail}</span> : null}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
