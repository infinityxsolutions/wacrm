'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Trash2 } from 'lucide-react';
import { PriceForm, toBody, type PriceBody, type PriceItem } from '@/components/prices/price-form';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';

const rupees = (minor: number) => Math.round(minor / 100).toLocaleString('en-IN');

export default function PricesPage() {
  const t = useTranslations('PricesUi');
  const [items, setItems] = useState<PriceItem[] | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'forbidden' | 'failed'>('loading');
  const [reload, setReload] = useState(0);
  const [editing, setEditing] = useState<string | null>(null);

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

  async function save(body: PriceBody, id: string | null) {
    const res = await fetch(id ? `/api/pricing/items/${id}` : '/api/pricing/items', {
      method: id ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).catch(() => null);
    if (res?.ok) {
      setReload((n) => n + 1);
      return true;
    }
    const err = res ? ((await res.json().catch(() => null)) as { error?: string } | null) : null;
    toast.error(err?.error ?? t('saveFailed'));
    return false;
  }

  async function remove(item: PriceItem) {
    if (!window.confirm(t('confirmDelete', { name: item.name }))) return;
    const res = await fetch(`/api/pricing/items/${item.id}`, { method: 'DELETE' }).catch(() => null);
    if (res?.ok) setReload((n) => n + 1);
    else toast.error(t('saveFailed'));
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
              <CardTitle>{t('addItem')}</CardTitle>
              <CardDescription>{t('rule')}</CardDescription>
            </CardHeader>
            <CardContent>
              <PriceForm onSave={(body) => save(body, null)} />
            </CardContent>
          </Card>

          <div className="space-y-3">
            {items?.length === 0 && <p className="text-sm text-muted-foreground">{t('empty')}</p>}
            {items?.map((item) => editing === item.id ? (
              <Card key={item.id} className="ring-2 ring-primary/40">
                <CardContent className="p-4">
                  <PriceForm
                    item={item}
                    onCancel={() => setEditing(null)}
                    onSave={async (body) => {
                      const ok = await save(body, item.id);
                      if (ok) setEditing(null);
                      return ok;
                    }}
                  />
                </CardContent>
              </Card>
            ) : (
              <Card key={item.id}>
                <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="font-medium">{item.name}</span>
                      {item.starts_from && <Badge variant="outline">{t('startsFromBadge')}</Badge>}
                      {!item.active && <Badge variant="secondary">{t('paused')}</Badge>}
                    </div>
                    {item.details && <p className="text-sm text-muted-foreground">{item.details}</p>}
                    <p className="text-sm">
                      {item.offer_price_minor != null ? (
                        <>
                          <span className="font-medium">{t('offerLabel')}: Rs {rupees(item.offer_price_minor)}</span> · {t('listPrice')}:{' '}
                          <s className="text-muted-foreground">Rs {rupees(item.max_price_minor)}</s>
                        </>
                      ) : (
                        <>{t('listPrice')}: Rs {rupees(item.max_price_minor)}</>
                      )}{' '}
                      · {t('minPrice')}: Rs {rupees(item.min_price_minor)}
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    <Switch checked={item.active} onCheckedChange={() => save({ ...toBody(item), active: !item.active }, item.id)} aria-label={t('active')} />
                    <Button variant="outline" size="sm" onClick={() => setEditing(item.id)}>{t('edit')}</Button>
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
