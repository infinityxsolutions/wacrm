'use client';

import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';

export interface PriceItem {
  id: string;
  name: string;
  details: string;
  max_price_minor: number;
  min_price_minor: number;
  offer_price_minor?: number | null;
  starts_from?: boolean;
  active: boolean;
}

/** The body the price-list API takes. Amounts are in rupees. */
export interface PriceBody {
  name: string;
  details: string;
  max: number;
  min: number;
  offer: number | null;
  startsFrom: boolean;
  active: boolean;
}

export function toBody(item: PriceItem): PriceBody {
  return {
    name: item.name,
    details: item.details,
    max: item.max_price_minor / 100,
    min: item.min_price_minor / 100,
    offer: item.offer_price_minor == null ? null : item.offer_price_minor / 100,
    startsFrom: item.starts_from === true,
    active: item.active,
  };
}

/**
 * The fields of one priced service. Used for adding (no `item`) and for editing
 * a service in its own row. `onSave` resolves true when the service was saved.
 */
export function PriceForm({
  item,
  onSave,
  onCancel,
}: {
  item?: PriceItem;
  onSave: (body: PriceBody) => Promise<boolean>;
  onCancel?: () => void;
}) {
  const t = useTranslations('PricesUi');
  const id = useId();
  const start = item ? toBody(item) : null;
  const initial = {
    name: start?.name ?? '',
    details: start?.details ?? '',
    max: start ? String(start.max) : '',
    offer: start?.offer != null ? String(start.offer) : '',
    min: start ? String(start.min) : '',
    startsFrom: start?.startsFrom ?? false,
  };
  const [form, setForm] = useState(initial);
  const [saving, setSaving] = useState(false);

  const max = Number(form.max);
  const min = Number(form.min);
  const offer = form.offer.trim() === '' ? null : Number(form.offer);
  const minTooHigh = form.max !== '' && form.min !== '' && min > max;
  const offerTooHigh = offer !== null && form.max !== '' && offer > max;
  const offerTooLow = offer !== null && form.min !== '' && offer < min;
  const valid =
    form.name.trim().length > 0 && max > 0 && min > 0 && !minTooHigh && !offerTooHigh && !offerTooLow && (offer === null || offer > 0);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!valid || saving) return;
    setSaving(true);
    const ok = await onSave({
      name: form.name,
      details: form.details,
      max,
      min,
      offer,
      startsFrom: form.startsFrom,
      active: item?.active ?? true,
    });
    setSaving(false);
    if (ok && !item) setForm(initial);
  }

  const amount = (key: 'max' | 'offer' | 'min', label: string) => (
    <div className="space-y-2">
      <Label htmlFor={`${id}-${key}`}>{label}</Label>
      <Input
        id={`${id}-${key}`}
        type="number"
        min={0}
        step="any"
        inputMode="decimal"
        value={form[key]}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })}
      />
    </div>
  );

  return (
    <form
      onSubmit={submit}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !saving) onCancel?.();
      }}
      className="w-full space-y-4"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor={`${id}-name`}>{t('name')}</Label>
          <Input
            id={`${id}-name`}
            autoFocus={!!item}
            maxLength={100}
            value={form.name}
            placeholder={t('namePlaceholder')}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${id}-details`}>{t('details')}</Label>
          <Input
            id={`${id}-details`}
            maxLength={300}
            value={form.details}
            placeholder={t('detailsPlaceholder')}
            onChange={(e) => setForm({ ...form, details: e.target.value })}
          />
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        {amount('max', t('listPrice'))}
        {amount('offer', t('offerPrice'))}
        {amount('min', t('minPrice'))}
      </div>
      <div className="flex items-center gap-3">
        <Switch
          id={`${id}-from`}
          checked={form.startsFrom}
          onCheckedChange={(on) => setForm({ ...form, startsFrom: on })}
        />
        <Label htmlFor={`${id}-from`}>{t('startsFrom')}</Label>
      </div>
      {minTooHigh && <p className="text-sm text-destructive">{t('minAboveMax')}</p>}
      {offerTooHigh && <p className="text-sm text-destructive">{t('offerAboveMax')}</p>}
      {offerTooLow && <p className="text-sm text-destructive">{t('offerBelowMin')}</p>}
      <div className="flex gap-2">
        <Button type="submit" disabled={!valid || saving}>
          {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {item ? t('saveChanges') : t('add')}
        </Button>
        {onCancel && (
          <Button type="button" variant="outline" onClick={onCancel} disabled={saving}>
            {t('cancel')}
          </Button>
        )}
      </div>
    </form>
  );
}
