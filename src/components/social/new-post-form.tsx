'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { ImagePlus, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import type { SocialPost } from './types';

function PhotoPicker({ label, chooseLabel, file, onChange }: { label: string; chooseLabel: string; file: File | null; onChange: (f: File | null) => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const urlRef = useRef<string | null>(null);
  useEffect(() => () => { if (urlRef.current) URL.revokeObjectURL(urlRef.current); }, []);

  function pick(next: File | null) {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = next ? URL.createObjectURL(next) : null;
    setUrl(urlRef.current);
    onChange(next);
  }

  return (
    <div className="space-y-2">
      <Label>{label}</Label>
      <label className="flex aspect-[4/3] cursor-pointer items-center justify-center overflow-hidden rounded-lg border border-dashed bg-muted/40 text-sm text-muted-foreground hover:bg-muted">
        {url && file ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={url} alt={label} className="h-full w-full object-cover" />
        ) : (
          <span className="flex items-center gap-2"><ImagePlus className="h-4 w-4" aria-hidden />{chooseLabel}</span>
        )}
        <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" onChange={(e) => pick(e.target.files?.[0] ?? null)} />
      </label>
    </div>
  );
}

/** The form that turns two raw photos and a few notes into an AI-captioned draft. */
export function NewPostForm({ aiReady, hasLogo, onCreated }: { aiReady: boolean; hasLogo: boolean; onCreated: (post: SocialPost) => void }) {
  const t = useTranslations('SocialUi.form');
  const [before, setBefore] = useState<File | null>(null);
  const [after, setAfter] = useState<File | null>(null);
  const [service, setService] = useState('');
  const [vehicle, setVehicle] = useState('');
  const [details, setDetails] = useState('');
  const [labels, setLabels] = useState(true);
  const [useLogo, setUseLogo] = useState(false);
  const [logo, setLogo] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [resetKey, setResetKey] = useState(0);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!before || !after || !service.trim()) {
      toast.error(t('needPhotos'));
      return;
    }
    const body = new FormData();
    body.set('before', before);
    body.set('after', after);
    body.set('service', service);
    body.set('vehicle', vehicle);
    body.set('details', details);
    body.set('overlay_labels', String(labels));
    body.set('overlay_logo', String(useLogo));
    if (useLogo && logo) body.set('logo', logo);
    setBusy(true);
    try {
      const res = await fetch('/api/social/posts', { method: 'POST', body });
      const data = (await res.json().catch(() => ({}))) as { post?: SocialPost; error?: string };
      if (!res.ok || !data.post) {
        toast.error(data.error ?? t('needPhotos'));
        return;
      }
      toast.success(t('created'));
      onCreated(data.post);
      setBefore(null);
      setAfter(null);
      setLogo(null);
      setVehicle('');
      setDetails('');
      setResetKey((k) => k + 1);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('detailsHint')}</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="space-y-5" key={resetKey}>
          <div className="grid gap-4 sm:grid-cols-2">
            <PhotoPicker label={t('before')} chooseLabel={t('choose')} file={before} onChange={setBefore} />
            <PhotoPicker label={t('after')} chooseLabel={t('choose')} file={after} onChange={setAfter} />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="social-service">{t('service')}</Label>
              <Input id="social-service" value={service} maxLength={100} placeholder={t('servicePlaceholder')} onChange={(e) => setService(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="social-vehicle">{t('vehicle')}</Label>
              <Input id="social-vehicle" value={vehicle} maxLength={100} placeholder={t('vehiclePlaceholder')} onChange={(e) => setVehicle(e.target.value)} />
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="social-details">{t('details')}</Label>
            <Textarea id="social-details" value={details} maxLength={600} rows={3} placeholder={t('detailsPlaceholder')} onChange={(e) => setDetails(e.target.value)} />
          </div>
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-4">
              <Label htmlFor="social-labels">{t('labels')}</Label>
              <Switch id="social-labels" checked={labels} onCheckedChange={setLabels} />
            </div>
            <div className="flex items-center justify-between gap-4">
              <Label htmlFor="social-logo">{t('logo')}</Label>
              <Switch id="social-logo" checked={useLogo} onCheckedChange={setUseLogo} />
            </div>
            {useLogo && (
              <div className="space-y-2">
                {hasLogo && !logo && <p className="text-sm text-muted-foreground">{t('logoSaved')}</p>}
                <Label htmlFor="social-logo-file">{t('logoUpload')}</Label>
                <Input id="social-logo-file" type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => setLogo(e.target.files?.[0] ?? null)} />
              </div>
            )}
          </div>
          <Button type="submit" disabled={busy || !aiReady}>
            {busy ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />{t('creating')}</> : t('create')}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
