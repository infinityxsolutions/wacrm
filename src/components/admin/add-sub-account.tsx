'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Loader2, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { COPY_PARTS, DEFAULT_COPY, type CopyOptions, type CopyPart } from '@/lib/platform/sub-accounts';

interface Option {
  id: string;
  name: string;
}

/**
 * "Add sub-account" for the platform owner: a new business under their own
 * login, optionally copying another business's setup. Collapsed by default.
 */
export function AddSubAccount({
  businesses,
  plans,
  onCreated,
}: {
  businesses: Option[];
  plans: Option[];
  onCreated: () => Promise<void> | void;
}) {
  const t = useTranslations('PlatformAdmin');
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [source, setSource] = useState('');
  const [copy, setCopy] = useState<CopyOptions>({ ...DEFAULT_COPY });
  const [planId, setPlanId] = useState('');
  const [comped, setComped] = useState(true);
  const [busy, setBusy] = useState(false);

  const reset = () => {
    setName('');
    setSource('');
    setCopy({ ...DEFAULT_COPY });
    setPlanId('');
    setComped(true);
  };

  const submit = async () => {
    if (name.trim().length < 2) {
      toast.error(t('subNameRequired'));
      return;
    }
    setBusy(true);
    try {
      const res = await fetch('/api/platform/accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          source_account_id: source || null,
          copy: source ? copy : undefined,
          plan_id: planId || null,
          comped,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; copied?: Record<string, number> };
      if (!res.ok) {
        toast.error(data.error ?? t('subCreateFailed'));
        return;
      }
      const copiedTotal = Object.values(data.copied ?? {}).reduce((s, n) => s + n, 0);
      toast.success(t('subCreated', { name: name.trim(), count: copiedTotal }));
      reset();
      setOpen(false);
      await onCreated();
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <Button onClick={() => setOpen(true)}>
        <Plus className="mr-2 h-4 w-4" /> {t('subAdd')}
      </Button>
    );
  }

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">{t('subTitle')}</CardTitle>
        <CardDescription>{t('subDescription')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="sub-name">{t('subName')}</Label>
            <Input
              id="sub-name"
              value={name}
              maxLength={80}
              placeholder={t('subNamePlaceholder')}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="sub-source">{t('subCopyFrom')}</Label>
            <select
              id="sub-source"
              className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
              value={source}
              onChange={(e) => setSource(e.target.value)}
            >
              <option value="">{t('subStartEmpty')}</option>
              {businesses.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {source && (
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{t('subWhatToCopy')}</legend>
            <div className="grid gap-2 sm:grid-cols-3">
              {COPY_PARTS.map((part: CopyPart) => (
                <label key={part} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="h-4 w-4"
                    checked={copy[part]}
                    onChange={(e) => setCopy((c) => ({ ...c, [part]: e.target.checked }))}
                  />
                  {t(`subPart_${part}`)}
                </label>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">{t('subCopyNote')}</p>
          </fieldset>
        )}

        <div className="flex flex-wrap items-end gap-4">
          <div className="space-y-1">
            <Label htmlFor="sub-plan">{t('subPlan')}</Label>
            <select
              id="sub-plan"
              className="h-9 rounded-md border border-input bg-background px-2 text-sm"
              value={planId}
              onChange={(e) => setPlanId(e.target.value)}
            >
              <option value="">{t('subPlanDefault')}</option>
              {plans.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <label className="flex items-center gap-2 pb-2 text-sm">
            <input type="checkbox" className="h-4 w-4" checked={comped} onChange={(e) => setComped(e.target.checked)} />
            {t('subComped')}
          </label>
        </div>

        <div className="flex gap-2">
          <Button disabled={busy} onClick={() => void submit()}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {t('subCreate')}
          </Button>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              reset();
              setOpen(false);
            }}
          >
            {t('subCancel')}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
