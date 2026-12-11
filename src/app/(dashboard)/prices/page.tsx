'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Loader2, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';

interface PriceItem {
  id: string;
  name: string;
  details: string;
  max_price_minor: number;
  min_price_minor: number;
  active: boolean;
}

const rupees = (minor: number) => Math.round(minor / 100).toLocaleString('en-IN');
const EMPTY = { name: '', details: '', max: '', min: '' };

export default function PricesPage() {
  const t = useTranslations('PricesUi');
  const [items, setItems] = useState<PriceItem[] | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'forbidden' | 'failed'>('loading');
  const [reload, setReload] = useState(0);
  const [form, setForm] = useState(EMPTY);
  const [editing, setEditing] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = await fetch('/api/pricing/items').catch(() => null);
      if (cancelled) return;
      if (res?.status === 403) return void setState('forbidden');
      if (!res || !res.ok) return void setState('failed');
      setItems(((await res.json()) as { items: PriceItem[] }).items);
      setState('ready');
    })();
    return () => {
      cancelled = true;
    };
  }, [reload]);

  const max = Number(form.max);
  const min = Number(form.min);
  const valid = form.name.trim().length > 0 && max > 0 && min > 0 && min <= max;

  async function save(body: Record<string, unknown>, id: string | null) {
    const res = await fetch(id ? `/api/pricing/items/${id}` : '/api/pricing/items', {
      method: id ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).catch(() => null);
    if (res?.ok) return true;
    const err = res ? ((await res.json().catch(() => null)) as { error?: string } | null) : null;
    toast.error(err?.error ?? t('saveFailed'));
    return false;
  }

  async function submit() {
    setSaving(true);
    const active = items?.find((i) => i.id === editing)?.active ?? true;
    const ok = await save({ name: form.name, details: form.details, max, min, active }, editing);
    setSaving(false);
    if (!ok) return;
    setForm(EMPTY);
    setEditing(null);
    setReload((n) => n + 1);
  }

  async function toggle(item: PriceItem) {
    const ok = await save(
      { name: item.name, details: item.details, max: item.max_price_minor / 100, min: item.min_price_minor / 100, active: !item.active },
      item.id,
    );
    if (ok) setReload((n) => n + 1);
  }

  async function remove(item: PriceItem) {
    if (!window.confirm(t('confirmDelete', { name: item.name }))) return;
    const res = await fetch(`/api/pricing/items/${item.id}`, { method: 'DELETE' }).catch(() => null);
    if (res?.ok) setReload((n) => n + 1);
    else toast.error(t('saveFailed'));
  }

  function edit(item: PriceItem) {
    setEditing(item.id);
    setForm({ name: item.name, details: item.details, max: String(item.max_price_minor / 100), min: String(item.min_price_minor / 100) });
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
          <Card>
            <CardHeader>
              <CardTitle>{editing ? t('editItem') : t('addItem')}</CardTitle>
              <CardDescription>{t('rule')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="price-name">{t('name')}</Label>
                  <Input id="price-name" maxLength={100} value={form.name} placeholder={t('namePlaceholder')} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="price-details">{t('details')}</Label>
                  <Input id="price-details" maxLength={300} value={form.details} placeholder={t('detailsPlaceholder')} onChange={(e) => setForm({ ...form, details: e.target.value })} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="price-max">{t('listPrice')}</Label>
                  <Input id="price-max" type="number" min={1} inputMode="decimal" value={form.max} onChange={(e) => setForm({ ...form, max: e.target.value })} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="price-min">{t('minPrice')}</Label>
                  <Input id="price-min" type="number" min={1} inputMode="decimal" value={form.min} onChange={(e) => setForm({ ...form, min: e.target.value })} />
                </div>
              </div>
              {form.max !== '' && form.min !== '' && min > max && <p className="text-sm text-destructive">{t('minAboveMax')}</p>}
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
            {items?.length === 0 && <p className="text-sm text-muted-foreground">{t('empty')}</p>}
            {items?.map((item) => (
              <Card key={item.id}>
                <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="font-medium">{item.name}</span>
                      {!item.active && <Badge variant="secondary">{t('paused')}</Badge>}
                    </div>
                    {item.details && <p className="text-sm text-muted-foreground">{item.details}</p>}
                    <p className="text-sm">
                      {t('listPrice')}: Rs {rupees(item.max_price_minor)} · {t('minPrice')}: Rs {rupees(item.min_price_minor)}
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    <Switch checked={item.active} onCheckedChange={() => toggle(item)} aria-label={t('active')} />
                    <Button variant="outline" size="sm" onClick={() => edit(item)}>{t('edit')}</Button>
                    <Button variant="ghost" size="icon" onClick={() => remove(item)} aria-label={t('delete')}>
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
