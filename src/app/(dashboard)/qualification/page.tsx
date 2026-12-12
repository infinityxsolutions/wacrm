'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { ArrowDown, ArrowUp, Loader2, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { FirstTouchCard } from '@/components/first-touch/first-touch-card';

type Kind = 'text' | 'choice' | 'yesno';
interface Field {
  id: string;
  key: string;
  label: string;
  question: string;
  kind: Kind;
  choices: string[];
  required: boolean;
  sort_order: number;
  active: boolean;
}

const PRESETS = ['detailing', 'real_estate'] as const;
const EMPTY = { label: '', question: '', kind: 'text' as Kind, choices: '', required: true };

export default function QualificationPage() {
  const t = useTranslations('QualificationUi');
  const [fields, setFields] = useState<Field[] | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'forbidden' | 'failed'>('loading');
  const [reload, setReload] = useState(0);
  const [form, setForm] = useState(EMPTY);
  const [editing, setEditing] = useState<Field | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = await fetch('/api/qualification/fields').catch(() => null);
      if (cancelled) return;
      if (res?.status === 403) return void setState('forbidden');
      if (!res || !res.ok) return void setState('failed');
      setFields(((await res.json()) as { fields: Field[] }).fields);
      setState('ready');
    })();
    return () => {
      cancelled = true;
    };
  }, [reload]);

  async function call(url: string, method: string, body?: unknown): Promise<boolean> {
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).catch(() => null);
    if (res?.ok) return true;
    const err = res ? ((await res.json().catch(() => null)) as { error?: string } | null) : null;
    toast.error(err?.error ?? t('saveFailed'));
    return false;
  }

  const choicesList = form.choices.split(/[\n,]/).map((c) => c.trim()).filter(Boolean);
  const valid = form.label.trim().length > 0 && (form.kind !== 'choice' || choicesList.length >= 2);

  async function submit() {
    setSaving(true);
    const body = { label: form.label, question: form.question, kind: form.kind, choices: choicesList, required: form.required, active: editing?.active ?? true };
    const ok = editing ? await call(`/api/qualification/fields/${editing.id}`, 'PATCH', body) : await call('/api/qualification/fields', 'POST', body);
    setSaving(false);
    if (!ok) return;
    setForm(EMPTY);
    setEditing(null);
    setReload((n) => n + 1);
  }

  function edit(f: Field) {
    setEditing(f);
    setForm({ label: f.label, question: f.question, kind: f.kind, choices: f.choices.join('\n'), required: f.required });
  }

  async function toggleActive(f: Field) {
    const ok = await call(`/api/qualification/fields/${f.id}`, 'PATCH', {
      label: f.label, question: f.question, kind: f.kind, choices: f.choices, required: f.required, active: !f.active,
    });
    if (ok) setReload((n) => n + 1);
  }

  async function move(index: number, dir: -1 | 1) {
    const a = fields?.[index];
    const b = fields?.[index + dir];
    if (!a || !b) return;
    // Equal sort values cannot be swapped; give the pair distinct values first.
    const [sa, sb] = a.sort_order === b.sort_order ? [b.sort_order + dir, b.sort_order] : [b.sort_order, a.sort_order];
    const ok = (await call(`/api/qualification/fields/${a.id}`, 'PATCH', { sort_order: Math.max(0, sa) })) &&
      (await call(`/api/qualification/fields/${b.id}`, 'PATCH', { sort_order: Math.max(0, sb) }));
    if (ok) setReload((n) => n + 1);
  }

  async function remove(f: Field) {
    if (!window.confirm(t('confirmDelete', { name: f.label }))) return;
    if (await call(`/api/qualification/fields/${f.id}`, 'DELETE')) setReload((n) => n + 1);
  }

  async function addPreset(preset: string) {
    if (await call('/api/qualification/presets', 'POST', { preset })) setReload((n) => n + 1);
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-4 md:p-6">
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        <p className="text-muted-foreground">{t('subtitle')}</p>
      </div>

      {state === 'forbidden' && <p className="text-sm">{t('adminOnly')}</p>}
      {state === 'failed' && <p className="text-sm text-destructive">{t('loadFailed')}</p>}

      {state === 'ready' && (
        <>
          <FirstTouchCard />
          {fields?.length === 0 && (
            <Card>
              <CardHeader>
                <CardTitle>{t('startWith')}</CardTitle>
                <CardDescription>{t('startWithHint')}</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-2">
                {PRESETS.map((p) => (
                  <Button key={p} variant="outline" onClick={() => addPreset(p)}>
                    {t(`preset.${p}`)}
                  </Button>
                ))}
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader>
              <CardTitle>{editing ? t('editQuestion') : t('addQuestion')}</CardTitle>
              <CardDescription>{t('rule')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="q-label">{t('label')}</Label>
                  <Input id="q-label" maxLength={60} value={form.label} placeholder={t('labelPlaceholder')} onChange={(e) => setForm({ ...form, label: e.target.value })} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="q-kind">{t('kind')}</Label>
                  <select
                    id="q-kind"
                    value={form.kind}
                    disabled={!!editing}
                    onChange={(e) => setForm({ ...form, kind: e.target.value as Kind })}
                    className="h-9 w-full rounded-lg border border-border bg-muted px-2.5 text-sm text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-60"
                  >
                    <option value="text">{t('kinds.text')}</option>
                    <option value="choice">{t('kinds.choice')}</option>
                    <option value="yesno">{t('kinds.yesno')}</option>
                  </select>
                </div>
                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor="q-question">{t('question')}</Label>
                  <Input id="q-question" maxLength={200} value={form.question} placeholder={t('questionPlaceholder')} onChange={(e) => setForm({ ...form, question: e.target.value })} />
                </div>
                {form.kind === 'choice' && (
                  <div className="space-y-2 sm:col-span-2">
                    <Label htmlFor="q-choices">{t('choices')}</Label>
                    <textarea
                      id="q-choices"
                      rows={3}
                      value={form.choices}
                      placeholder={t('choicesPlaceholder')}
                      onChange={(e) => setForm({ ...form, choices: e.target.value })}
                      className="w-full rounded-lg border border-border bg-muted px-2.5 py-2 text-sm text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary"
                    />
                  </div>
                )}
              </div>
              <div className="flex items-center gap-2">
                <Switch id="q-required" checked={form.required} onCheckedChange={(v) => setForm({ ...form, required: v })} />
                <Label htmlFor="q-required">{t('required')}</Label>
              </div>
              <div className="flex gap-2">
                <Button onClick={submit} disabled={!valid || saving}>
                  {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {editing ? t('saveChanges') : t('add')}
                </Button>
                {editing && (
                  <Button variant="outline" onClick={() => { setEditing(null); setForm(EMPTY); }}>
                    {t('cancel')}
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>

          <div className="space-y-3">
            {fields?.map((f, i) => (
              <Card key={f.id}>
                <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{i + 1}. {f.label}</span>
                      <Badge variant="secondary">{t(`kinds.${f.kind}`)}</Badge>
                      {!f.required && <Badge variant="outline">{t('optional')}</Badge>}
                      {!f.active && <Badge variant="secondary">{t('paused')}</Badge>}
                    </div>
                    {f.question && <p className="text-sm text-muted-foreground">{f.question}</p>}
                    {f.kind === 'choice' && <p className="text-sm">{f.choices.join(' · ')}</p>}
                  </div>
                  <div className="flex items-center gap-2">
                    <Button variant="ghost" size="icon" disabled={i === 0} onClick={() => move(i, -1)} aria-label={t('moveUp')}>
                      <ArrowUp className="h-4 w-4" />
                    </Button>
                    <Button variant="ghost" size="icon" disabled={i === (fields?.length ?? 0) - 1} onClick={() => move(i, 1)} aria-label={t('moveDown')}>
                      <ArrowDown className="h-4 w-4" />
                    </Button>
                    <Switch checked={f.active} onCheckedChange={() => toggleActive(f)} aria-label={t('active')} />
                    <Button variant="outline" size="sm" onClick={() => edit(f)}>{t('edit')}</Button>
                    <Button variant="ghost" size="icon" onClick={() => remove(f)} aria-label={t('delete')}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
