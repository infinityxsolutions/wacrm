'use client';

import { useTranslations } from 'next-intl';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import type { NichePack } from '@/lib/autopilot/niche-pack';
import type { NicheForm } from '@/lib/autopilot/niche-form';

const MAX_ROWS = 20;

type TextKey = Exclude<keyof NicheForm, 'tone' | 'offerings' | 'extras'>;

interface Props {
  pack: NichePack;
  form: NicheForm;
  onChange: (next: NicheForm) => void;
}

/** The questionnaire for a niche pack: business, what they sell, pack-specific details, offer and tone. */
export function NicheFields({ pack, form, onChange }: Props) {
  const t = useTranslations('Autopilot');
  const set = <K extends keyof NicheForm>(key: K, value: NicheForm[K]) => onChange({ ...form, [key]: value });
  const setRow = (i: number, patch: Partial<NicheForm['offerings'][number]>) =>
    set(
      'offerings',
      form.offerings.map((o, idx) => (idx === i ? { ...o, ...patch } : o)),
    );

  const text = (key: TextKey, label: string, placeholder = '') => (
    <div className="space-y-1.5">
      <Label htmlFor={`niche-${key}`}>{label}</Label>
      <Input id={`niche-${key}`} value={form[key]} placeholder={placeholder} onChange={(e) => set(key, e.target.value)} />
    </div>
  );

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>{t('business.title')}</CardTitle>
          <CardDescription>{t('business.desc')}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-2">
          {text('businessName', t('business.name'))}
          {text('city', t('business.city'), 'Hyderabad')}
          {text('address', t('business.address'))}
          {text('mapsLink', t('business.maps'), 'https://maps.google.com/...')}
          {text('contactPhone', t('business.phone'), '+91 ...')}
          {text('openingHours', t('business.hours'), 'Mon–Sat 9am–8pm, Sunday closed')}
          {text('languages', t('business.languages'), 'English, Hindi')}
          {text('instagram', t('business.instagram'), '@yourbusiness')}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{pack.offeringsLabel}</CardTitle>
          <CardDescription>{t('niche.offeringsDesc')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {form.offerings.map((o, i) => (
            <div key={i} className="grid gap-2 rounded-md border p-3 sm:grid-cols-[2fr_1fr_2fr_auto]">
              <div className="space-y-1">
                <Label className="text-xs">{t('niche.name')}</Label>
                <Input value={o.name} placeholder={pack.offeringNameHint} onChange={(e) => setRow(i, { name: e.target.value })} />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">{t('niche.price')}</Label>
                <Input value={o.price} placeholder={pack.offeringPriceHint} onChange={(e) => setRow(i, { price: e.target.value })} />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">{t('niche.note')}</Label>
                <Input value={o.note} placeholder={pack.offeringNoteHint} onChange={(e) => setRow(i, { note: e.target.value })} />
              </div>
              <div className="flex items-end">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t('niche.remove')}
                  disabled={form.offerings.length === 1}
                  onClick={() =>
                    set(
                      'offerings',
                      form.offerings.filter((_, idx) => idx !== i),
                    )
                  }
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            </div>
          ))}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={form.offerings.length >= MAX_ROWS}
            onClick={() => set('offerings', [...form.offerings, { name: '', price: '', note: '' }])}
          >
            <Plus className="mr-1 h-4 w-4" /> {t('niche.addRow')}
          </Button>
          <p className="text-xs text-muted-foreground">{t('services.priceHint')}</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('niche.detailsTitle')}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-2">
          {pack.extraFields.map((f) => (
            <div key={f.key} className={`space-y-1.5 ${f.long ? 'md:col-span-2' : ''}`}>
              <Label htmlFor={`extra-${f.key}`}>{f.label}</Label>
              {f.long ? (
                <Textarea
                  id={`extra-${f.key}`}
                  rows={2}
                  value={form.extras[f.key] ?? ''}
                  placeholder={f.placeholder}
                  onChange={(e) => set('extras', { ...form.extras, [f.key]: e.target.value })}
                />
              ) : (
                <Input
                  id={`extra-${f.key}`}
                  value={form.extras[f.key] ?? ''}
                  placeholder={f.placeholder}
                  onChange={(e) => set('extras', { ...form.extras, [f.key]: e.target.value })}
                />
              )}
            </div>
          ))}
          {text('paymentMethods', t('policies.payment'), 'UPI, Cash, Card')}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('marketing.title')}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-2">
          {text('currentOffer', t('marketing.offer'), 'Flat 10% off this week')}
          {text('googleReviewLink', t('marketing.review'), 'https://g.page/r/...')}
          <div className="space-y-1.5 md:col-span-2">
            <Label htmlFor="niche-highlights">{t('marketing.highlights')}</Label>
            <Textarea id="niche-highlights" rows={3} value={form.highlights} onChange={(e) => set('highlights', e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label>{t('marketing.tone')}</Label>
            <div className="flex gap-2">
              {(['friendly', 'premium'] as const).map((v) => (
                <Button key={v} type="button" size="sm" variant={form.tone === v ? 'default' : 'outline'} onClick={() => set('tone', v)}>
                  {t(`marketing.toneOption.${v}`)}
                </Button>
              ))}
            </div>
          </div>
        </CardContent>
      </Card>
    </>
  );
}
