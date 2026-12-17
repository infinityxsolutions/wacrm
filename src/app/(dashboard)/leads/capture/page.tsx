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
import { Textarea } from '@/components/ui/textarea';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { CaptureConfig } from '@/lib/lead-capture/store';
import { LeadsTabs } from '@/components/layout/leads-tabs';

interface Recent {
  id: string;
  channel: 'website' | 'google';
  name: string | null;
  phone: string | null;
  email: string | null;
  campaign: string | null;
  is_test: boolean;
  created_at: string;
  contact_id: string | null;
}

interface Payload {
  config: CaptureConfig | null;
  recent: Recent[];
}

/** The ready-made form. It posts as text/plain, which a browser sends without a preflight, and passes the page's UTM tags along. */
function formSnippet(url: string): string {
  return `<form id="gx-lead">
  <input name="name" placeholder="Your name" required>
  <input name="phone" type="tel" placeholder="Phone number" required>
  <input name="service" placeholder="Service you need">
  <input name="hp" tabindex="-1" autocomplete="off" style="display:none">
  <button type="submit">Send</button>
</form>
<script>
document.getElementById('gx-lead').addEventListener('submit', async function (e) {
  e.preventDefault();
  var form = e.target;
  var data = Object.fromEntries(new FormData(form));
  data.page_url = location.href;
  var q = new URLSearchParams(location.search);
  ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'].forEach(function (k) {
    if (q.get(k)) data[k] = q.get(k);
  });
  var res = await fetch('${url}', {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify(data)
  }).catch(function () { return null; });
  form.innerHTML = res && res.ok
    ? '<p>Thanks! We will contact you shortly.</p>'
    : '<p>Sorry, something went wrong. Please call us.</p>';
});
</script>`;
}

export default function LeadCapturePage() {
  const t = useTranslations('LeadCaptureUi');
  const [data, setData] = useState<Payload | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [reload, setReload] = useState(0);
  const [saving, setSaving] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [country, setCountry] = useState('91');
  const [origins, setOrigins] = useState('');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = await fetch('/api/lead-capture/settings').catch(() => null);
      if (cancelled) return;
      if (!res?.ok) return void setState('failed');
      const payload = (await res.json()) as Payload;
      setData(payload);
      setCountry(payload.config?.defaultCountryCode ?? '91');
      setOrigins((payload.config?.allowedOrigins ?? []).join('\n'));
      setState('ready');
    })();
    return () => {
      cancelled = true;
    };
  }, [reload]);

  async function save(patch: Record<string, unknown>, done: string) {
    setSaving(true);
    const res = await fetch('/api/lead-capture/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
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

  const { config, recent } = data;
  const origin = window.location.origin;
  const websiteUrl = config ? `${origin}/api/lead-capture/${config.publicKey}` : '';
  const googleUrl = config ? `${websiteUrl}/google` : '';

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-4 sm:p-6">
      <LeadsTabs />
      <div>
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        <p className="text-sm text-muted-foreground">{t('subtitle')}</p>
      </div>

      {!config ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('introTitle')}</CardTitle>
            <CardDescription>{t('introText')}</CardDescription>
          </CardHeader>
          <CardContent>
            <Button disabled={saving} onClick={() => save({ enabled: true }, t('saved'))}>
              {saving ? <Loader2 className="mr-2 size-4 animate-spin" /> : null}
              {t('turnOn')}
            </Button>
          </CardContent>
        </Card>
      ) : (
        <>
          <Card>
            <CardContent className="flex items-center justify-between gap-4 pt-6">
              <div>
                <p className="font-medium">{config.enabled ? t('enabled') : t('disabledNote')}</p>
              </div>
              <Switch checked={config.enabled} disabled={saving} onCheckedChange={(on) => save({ enabled: on }, t('saved'))} aria-label={t('enabled')} />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{t('websiteTitle')}</CardTitle>
              <CardDescription>{t('websiteHint')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1">
                <Label>{t('endpoint')}</Label>
                <div className="flex gap-2">
                  <Input readOnly value={websiteUrl} onFocus={(e) => e.currentTarget.select()} />
                  <Button variant="outline" onClick={() => copy(websiteUrl)}>
                    {t('copy')}
                  </Button>
                </div>
              </div>
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <Label>{t('snippet')}</Label>
                  <Button size="sm" variant="outline" onClick={() => copy(formSnippet(websiteUrl))}>
                    {t('copy')}
                  </Button>
                </div>
                <pre className="max-h-72 overflow-auto rounded-md border bg-muted p-3 text-xs">{formSnippet(websiteUrl)}</pre>
              </div>
              <p className="text-xs text-muted-foreground">{t('fieldsHint')}</p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{t('googleTitle')}</CardTitle>
              <CardDescription>{t('googleHint')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1">
                <Label>{t('webhookUrl')}</Label>
                <div className="flex gap-2">
                  <Input readOnly value={googleUrl} onFocus={(e) => e.currentTarget.select()} />
                  <Button variant="outline" onClick={() => copy(googleUrl)}>
                    {t('copy')}
                  </Button>
                </div>
              </div>
              <div className="space-y-1">
                <Label>{t('googleKey')}</Label>
                <div className="flex gap-2">
                  <Input readOnly type={showKey ? 'text' : 'password'} value={config.googleKey} onFocus={(e) => e.currentTarget.select()} />
                  <Button variant="outline" onClick={() => setShowKey((v) => !v)}>
                    {showKey ? t('hide') : t('show')}
                  </Button>
                  <Button variant="outline" onClick={() => copy(config.googleKey)}>
                    {t('copy')}
                  </Button>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{t('settingsTitle')}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1">
                <Label htmlFor="cc">{t('countryCode')}</Label>
                <Input id="cc" className="w-28" inputMode="numeric" maxLength={4} value={country} onChange={(e) => setCountry(e.target.value)} />
                <p className="text-xs text-muted-foreground">{t('countryCodeHint')}</p>
              </div>
              <div className="space-y-1">
                <Label htmlFor="origins">{t('origins')}</Label>
                <Textarea id="origins" rows={3} value={origins} onChange={(e) => setOrigins(e.target.value)} placeholder="https://mystudio.com" />
                <p className="text-xs text-muted-foreground">{t('originsHint')}</p>
              </div>
              <Button
                disabled={saving}
                onClick={() =>
                  save(
                    {
                      defaultCountryCode: country.trim(),
                      allowedOrigins: origins
                        .split('\n')
                        .map((l) => l.trim())
                        .filter(Boolean),
                    },
                    t('saved'),
                  )
                }
              >
                {saving ? <Loader2 className="mr-2 size-4 animate-spin" /> : null}
                {t('save')}
              </Button>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{t('keysTitle')}</CardTitle>
              <CardDescription>{t('keysHint')}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={saving}
                onClick={() => {
                  if (window.confirm(t('rotateConfirmWebsite'))) void save({ rotate: 'public' }, t('rotated'));
                }}
              >
                {t('rotateWebsite')}
              </Button>
              <Button
                variant="outline"
                disabled={saving}
                onClick={() => {
                  if (window.confirm(t('rotateConfirmGoogle'))) void save({ rotate: 'google' }, t('rotated'));
                }}
              >
                {t('rotateGoogle')}
              </Button>
            </CardContent>
          </Card>
        </>
      )}

      <Card>
        <CardHeader>
          <CardTitle>{t('recentTitle')}</CardTitle>
          <CardDescription>{t('recentHint')}</CardDescription>
        </CardHeader>
        <CardContent>
          {recent.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('recentEmpty')}</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('col.when')}</TableHead>
                    <TableHead>{t('col.lead')}</TableHead>
                    <TableHead>{t('col.channel')}</TableHead>
                    <TableHead>{t('col.campaign')}</TableHead>
                    <TableHead>{t('col.result')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {recent.map((r) => (
                    <TableRow key={r.id}>
                      <TableCell className="whitespace-nowrap text-sm">{new Date(r.created_at).toLocaleString()}</TableCell>
                      <TableCell>
                        <div className="font-medium">{r.name || t('unnamed')}</div>
                        <div className="text-xs text-muted-foreground">{[r.phone, r.email].filter(Boolean).join(' · ')}</div>
                      </TableCell>
                      <TableCell>{t(`channel.${r.channel}`)}</TableCell>
                      <TableCell className="text-sm">{r.campaign ?? t('noCampaign')}</TableCell>
                      <TableCell>
                        {r.is_test ? (
                          <Badge variant="secondary">{t('result.test')}</Badge>
                        ) : r.contact_id ? (
                          <Badge variant="outline">{t('result.contact')}</Badge>
                        ) : (
                          <Badge variant="destructive">{t('result.noContact')}</Badge>
                        )}
                      </TableCell>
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
