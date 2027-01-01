'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';

interface Aftercare {
  enabled: boolean;
  checkInAfterHours: number;
  reviewEnabled: boolean;
  reviewAfterHours: number;
  recallEnabled: boolean;
  recallAfterDays: number;
}

/** Settings for the messages sent after a visit is marked completed (check-in, review, recall). */
export function AftercareCard() {
  const t = useTranslations('AppointmentsUi');
  const [s, setS] = useState<Aftercare | null>(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = await fetch('/api/appointments/aftercare').catch(() => null);
      if (cancelled) return;
      if (!res?.ok) return void setFailed(true);
      setS(((await res.json()) as { settings: Aftercare }).settings);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  function patch(change: Partial<Aftercare>) {
    setS((cur) => (cur ? { ...cur, ...change } : cur));
  }

  async function save() {
    if (!s) return;
    setSaving(true);
    const res = await fetch('/api/appointments/aftercare', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(s),
    }).catch(() => null);
    setSaving(false);
    if (res?.ok) return void toast.success(t('saved'));
    const err = res ? ((await res.json().catch(() => null)) as { error?: string } | null) : null;
    toast.error(err?.error ?? t('saveFailed'));
  }

  if (failed) {
    return (
      <Card>
        <CardContent className="py-6 text-sm text-muted-foreground">{t('aftercareLoadFailed')}</CardContent>
      </Card>
    );
  }
  if (!s) {
    return (
      <Card>
        <CardContent className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          {t('loading')}
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('aftercareTitle')}</CardTitle>
        <CardDescription>{t('aftercareHint')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="after-enabled">{t('aftercareEnabled')}</Label>
          <Switch id="after-enabled" checked={s.enabled} onCheckedChange={(v) => patch({ enabled: v })} />
        </div>

        {s.enabled ? (
          <>
            <Field id="after-checkin" label={t('checkInAfter')} min={1} max={168} value={s.checkInAfterHours} onChange={(v) => patch({ checkInAfterHours: v })} />

            <div className="flex items-center justify-between gap-4">
              <div>
                <Label htmlFor="after-review">{t('reviewEnabled')}</Label>
                <p className="text-xs text-muted-foreground">{t('reviewEnabledHint')}</p>
              </div>
              <Switch id="after-review" checked={s.reviewEnabled} onCheckedChange={(v) => patch({ reviewEnabled: v })} />
            </div>
            {s.reviewEnabled ? (
              <Field id="after-review-hours" label={t('reviewAfter')} min={1} max={336} value={s.reviewAfterHours} onChange={(v) => patch({ reviewAfterHours: v })} />
            ) : null}

            <div className="flex items-center justify-between gap-4">
              <Label htmlFor="after-recall">{t('recallEnabled')}</Label>
              <Switch id="after-recall" checked={s.recallEnabled} onCheckedChange={(v) => patch({ recallEnabled: v })} />
            </div>
            {s.recallEnabled ? (
              <Field id="after-recall-days" label={t('recallAfter')} min={30} max={730} value={s.recallAfterDays} onChange={(v) => patch({ recallAfterDays: v })} />
            ) : null}

            <p className="text-xs text-muted-foreground">{t('aftercareTemplates')}</p>
          </>
        ) : null}

        <Button onClick={save} disabled={saving}>
          {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
          {t('save')}
        </Button>
      </CardContent>
    </Card>
  );
}

function Field(props: { id: string; label: string; min: number; max: number; value: number; onChange: (v: number) => void }) {
  return (
    <div className="space-y-1">
      <Label htmlFor={props.id}>{props.label}</Label>
      <Input
        id={props.id}
        type="number"
        inputMode="numeric"
        min={props.min}
        max={props.max}
        value={props.value}
        onChange={(e) => {
          const n = Math.round(Number(e.target.value));
          if (Number.isFinite(n)) props.onChange(Math.min(props.max, Math.max(props.min, n)));
        }}
      />
    </div>
  );
}
