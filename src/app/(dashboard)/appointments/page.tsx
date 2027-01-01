'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Loader2, Plus, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { AftercareCard } from '@/components/appointments/aftercare-card';
import { formatSlot, STUDIO_HOURS, type OpeningHours, type Weekday } from '@/lib/appointments/slots';

const DAYS: Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const SLOT_LENGTHS = [15, 30, 45, 60, 90, 120, 180, 240];
const MAX_WINDOWS = 3;

interface Settings {
  enabled: boolean;
  timezone: string;
  hours: OpeningHours;
  slotMinutes: number;
  capacity: number;
  minNoticeHours: number;
  maxDaysAhead: number;
  reminderHoursBefore: number;
  remindersEnabled: boolean;
}

type Status = 'booked' | 'confirmed' | 'cancelled' | 'completed' | 'no_show';
interface Row {
  id: string;
  service: string;
  starts_at: string;
  ends_at: string;
  status: Status;
  source: 'ai' | 'manual';
  channel: string;
  contacts: { name: string | null; phone: string | null } | null;
}

function zones(current: string): string[] {
  const all = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  return all.includes(current) ? all : [current, ...all];
}

export default function AppointmentsPage() {
  const t = useTranslations('AppointmentsUi');
  const [settings, setSettings] = useState<Settings | null>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [scope, setScope] = useState<'upcoming' | 'past'>('upcoming');
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [reload, setReload] = useState(0);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [s, a] = await Promise.all([
        fetch('/api/appointments/settings').catch(() => null),
        fetch(`/api/appointments?scope=${scope}`).catch(() => null),
      ]);
      if (cancelled) return;
      if (!s?.ok || !a?.ok) return void setState('failed');
      setSettings(((await s.json()) as { settings: Settings }).settings);
      setRows(((await a.json()) as { appointments: Row[] }).appointments);
      setState('ready');
    })();
    return () => {
      cancelled = true;
    };
  }, [scope, reload]);

  const zoneList = useMemo(() => (settings ? zones(settings.timezone) : []), [settings]);

  function patch(change: Partial<Settings>) {
    setSettings((s) => (s ? { ...s, ...change } : s));
  }

  function setWindows(day: Weekday, windows: [string, string][]) {
    setSettings((s) => (s ? { ...s, hours: { ...s.hours, [day]: windows } } : s));
  }

  async function save() {
    if (!settings) return;
    setSaving(true);
    const res = await fetch('/api/appointments/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    }).catch(() => null);
    setSaving(false);
    if (res?.ok) return void toast.success(t('saved'));
    const err = res ? ((await res.json().catch(() => null)) as { error?: string } | null) : null;
    toast.error(err?.error ?? t('saveFailed'));
  }

  async function setStatus(id: string, status: Status) {
    const res = await fetch(`/api/appointments/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    }).catch(() => null);
    if (res?.ok) return void setReload((n) => n + 1);
    const err = res ? ((await res.json().catch(() => null)) as { error?: string } | null) : null;
    toast.error(err?.error ?? t('saveFailed'));
  }

  if (state === 'loading') {
    return (
      <div className="flex justify-center p-10">
        <Loader2 className="h-5 w-5 animate-spin" aria-label={t('loading')} />
      </div>
    );
  }
  if (state === 'failed' || !settings || !rows) {
    return <p className="p-6 text-sm text-muted-foreground">{t('loadFailed')}</p>;
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-4 md:p-6">
      <div>
        <h1 className="text-xl font-semibold">{t('title')}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t('subtitle')}</p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t('bookings')}</CardTitle>
          <CardDescription>{t('bookingsHint')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex gap-2">
            {(['upcoming', 'past'] as const).map((s) => (
              <Button key={s} size="sm" variant={scope === s ? 'default' : 'outline'} onClick={() => setScope(s)}>
                {t(`scope.${s}`)}
              </Button>
            ))}
          </div>
          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t(scope === 'upcoming' ? 'emptyUpcoming' : 'emptyPast')}</p>
          ) : (
            <ul className="divide-y rounded-md border">
              {rows.map((r) => (
                <li key={r.id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="font-medium">{formatSlot(new Date(r.starts_at), settings.timezone)}</p>
                    <p className="truncate text-sm text-muted-foreground">
                      {[r.contacts?.name || t('unnamed'), r.contacts?.phone, r.service].filter(Boolean).join(' · ')}
                    </p>
                    <div className="mt-1 flex flex-wrap gap-1">
                      <Badge variant={r.status === 'cancelled' || r.status === 'no_show' ? 'destructive' : 'outline'}>{t(`status.${r.status}`)}</Badge>
                      <Badge variant="secondary">{t(`source.${r.source}`)}</Badge>
                      {r.channel ? <Badge variant="secondary">{r.channel}</Badge> : null}
                    </div>
                  </div>
                  {r.status === 'booked' || r.status === 'confirmed' ? (
                    <div className="flex shrink-0 gap-2">
                      {r.status === 'booked' ? (
                        <Button size="sm" variant="outline" onClick={() => setStatus(r.id, 'confirmed')}>
                          {t('actions.confirm')}
                        </Button>
                      ) : null}
                      <Button size="sm" variant="outline" onClick={() => setStatus(r.id, 'completed')}>
                        {t('actions.complete')}
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setStatus(r.id, 'no_show')}>
                        {t('actions.noShow')}
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setStatus(r.id, 'cancelled')}>
                        {t('actions.cancel')}
                      </Button>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('settingsTitle')}</CardTitle>
          <CardDescription>{t('settingsHint')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="flex items-center justify-between gap-4">
            <div>
              <Label htmlFor="appt-enabled">{t('enabled')}</Label>
              <p className="text-xs text-muted-foreground">{t('enabledHint')}</p>
            </div>
            <Switch id="appt-enabled" checked={settings.enabled} onCheckedChange={(v) => patch({ enabled: v })} />
          </div>

          <div className="space-y-1">
            <Label htmlFor="appt-tz">{t('timezone')}</Label>
            <select
              id="appt-tz"
              className="h-9 w-full rounded-md border bg-background px-2 text-sm"
              value={settings.timezone}
              onChange={(e) => patch({ timezone: e.target.value })}
            >
              {zoneList.map((z) => (
                <option key={z} value={z}>
                  {z}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>{t('hours')}</Label>
              <Button type="button" size="sm" variant="ghost" onClick={() => patch({ hours: STUDIO_HOURS })}>
                {t('useStudioHours')}
              </Button>
            </div>
            {DAYS.map((day) => {
              const windows = settings.hours[day] ?? [];
              return (
                <div key={day} className="flex flex-col gap-2 rounded-md border p-2 sm:flex-row sm:items-center">
                  <div className="flex w-32 items-center gap-2">
                    <Switch
                      aria-label={t(`day.${day}`)}
                      checked={windows.length > 0}
                      onCheckedChange={(on) => setWindows(day, on ? [['09:00', '18:00']] : [])}
                    />
                    <span className="text-sm">{t(`day.${day}`)}</span>
                  </div>
                  <div className="flex flex-1 flex-wrap items-center gap-2">
                    {windows.length === 0 ? <span className="text-sm text-muted-foreground">{t('closed')}</span> : null}
                    {windows.map((w, i) => (
                      <div key={i} className="flex items-center gap-1">
                        <Input
                          type="time"
                          aria-label={t('from')}
                          className="w-28"
                          value={w[0]}
                          onChange={(e) => setWindows(day, windows.map((x, j) => (j === i ? [e.target.value, x[1]] : x)))}
                        />
                        <span className="text-muted-foreground">–</span>
                        <Input
                          type="time"
                          aria-label={t('to')}
                          className="w-28"
                          value={w[1]}
                          onChange={(e) => setWindows(day, windows.map((x, j) => (j === i ? [x[0], e.target.value] : x)))}
                        />
                        <Button type="button" size="icon" variant="ghost" aria-label={t('removeWindow')} onClick={() => setWindows(day, windows.filter((_, j) => j !== i))}>
                          <X className="h-4 w-4" />
                        </Button>
                      </div>
                    ))}
                    {windows.length > 0 && windows.length < MAX_WINDOWS ? (
                      <Button type="button" size="sm" variant="ghost" onClick={() => setWindows(day, [...windows, ['14:00', '18:00']])}>
                        <Plus className="mr-1 h-4 w-4" />
                        {t('addWindow')}
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="appt-slot">{t('slotMinutes')}</Label>
              <select
                id="appt-slot"
                className="h-9 w-full rounded-md border bg-background px-2 text-sm"
                value={settings.slotMinutes}
                onChange={(e) => patch({ slotMinutes: Number(e.target.value) })}
              >
                {SLOT_LENGTHS.map((m) => (
                  <option key={m} value={m}>
                    {t('minutes', { count: m })}
                  </option>
                ))}
              </select>
            </div>
            <NumberField id="appt-capacity" label={t('capacity')} hint={t('capacityHint')} min={1} max={20} value={settings.capacity} onChange={(v) => patch({ capacity: v })} />
            <NumberField id="appt-notice" label={t('minNotice')} hint={t('minNoticeHint')} min={0} max={168} value={settings.minNoticeHours} onChange={(v) => patch({ minNoticeHours: v })} />
            <NumberField id="appt-ahead" label={t('maxAhead')} hint={t('maxAheadHint')} min={1} max={60} value={settings.maxDaysAhead} onChange={(v) => patch({ maxDaysAhead: v })} />
          </div>

          <div className="flex items-center justify-between gap-4">
            <div>
              <Label htmlFor="appt-reminders">{t('reminders')}</Label>
              <p className="text-xs text-muted-foreground">{t('remindersHint')}</p>
            </div>
            <Switch id="appt-reminders" checked={settings.remindersEnabled} onCheckedChange={(v) => patch({ remindersEnabled: v })} />
          </div>
          {settings.remindersEnabled ? (
            <NumberField id="appt-lead" label={t('reminderLead')} hint={t('reminderLeadHint')} min={1} max={72} value={settings.reminderHoursBefore} onChange={(v) => patch({ reminderHoursBefore: v })} />
          ) : null}

          <Button onClick={save} disabled={saving}>
            {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            {t('save')}
          </Button>
        </CardContent>
      </Card>

      <AftercareCard />
    </div>
  );
}

function NumberField(props: { id: string; label: string; hint: string; min: number; max: number; value: number; onChange: (v: number) => void }) {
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
      <p className="text-xs text-muted-foreground">{props.hint}</p>
    </div>
  );
}
