'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { ArrowLeft, ArrowRight, ImagePlus, Loader2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { FIT_MODES, MAX_CAROUSEL_PHOTOS, POST_FORMATS, POST_GOALS, type FitMode, type PostFormat, type PostGoal } from '@/lib/social/kinds';
import { ASPECT, type SocialPost } from './types';

interface Picked {
  id: number;
  file: File;
  url: string;
}

const selectClass =
  'h-9 w-full rounded-lg border border-input bg-transparent px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50';

/** Photos of any size, a format, and a topic: the AI writes the captions and hashtags. One photo makes a photo post, two to ten a carousel. */
export function MediaPostForm({ aiReady, onCreated }: { aiReady: boolean; onCreated: (post: SocialPost) => void }) {
  const t = useTranslations('SocialUi.media');
  const [photos, setPhotos] = useState<Picked[]>([]);
  const [format, setFormat] = useState<PostFormat>('portrait');
  const [fit, setFit] = useState<FitMode>('cover');
  const [goal, setGoal] = useState<PostGoal>('showcase');
  const [topic, setTopic] = useState('');
  const [details, setDetails] = useState('');
  const [busy, setBusy] = useState(false);
  const [nextId, setNextId] = useState(1);

  // Release the preview URLs when the form goes away.
  useEffect(() => () => photos.forEach((p) => URL.revokeObjectURL(p.url)), []); // eslint-disable-line react-hooks/exhaustive-deps

  function add(files: FileList | null) {
    if (!files) return;
    const room = MAX_CAROUSEL_PHOTOS - photos.length;
    const chosen = Array.from(files).slice(0, room);
    if (files.length > room) toast.error(t('tooMany', { max: MAX_CAROUSEL_PHOTOS }));
    let id = nextId;
    const added = chosen.map((file) => ({ id: id++, file, url: URL.createObjectURL(file) }));
    setNextId(id);
    setPhotos((cur) => [...cur, ...added]);
  }

  function remove(id: number) {
    setPhotos((cur) => {
      const gone = cur.find((p) => p.id === id);
      if (gone) URL.revokeObjectURL(gone.url);
      return cur.filter((p) => p.id !== id);
    });
  }

  function move(index: number, by: -1 | 1) {
    setPhotos((cur) => {
      const to = index + by;
      if (to < 0 || to >= cur.length) return cur;
      const next = [...cur];
      [next[index], next[to]] = [next[to]!, next[index]!];
      return next;
    });
  }

  const storyTooMany = format === 'story' && photos.length > 1;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (photos.length === 0) return void toast.error(t('needPhotos'));
    if (storyTooMany) return void toast.error(t('storyOne'));
    const body = new FormData();
    body.set('mode', 'media');
    body.set('format', format);
    body.set('fit', fit);
    body.set('goal', goal);
    body.set('topic', topic);
    body.set('details', details);
    for (const p of photos) body.append('photos', p.file);
    setBusy(true);
    try {
      const res = await fetch('/api/social/posts', { method: 'POST', body });
      const data = (await res.json().catch(() => ({}))) as { post?: SocialPost; error?: string };
      if (!res.ok || !data.post) return void toast.error(data.error ?? t('needPhotos'));
      toast.success(t('created'));
      onCreated(data.post);
      photos.forEach((p) => URL.revokeObjectURL(p.url));
      setPhotos([]);
      setTopic('');
      setDetails('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('hint')}</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="space-y-5">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <Label>{t('photos')}</Label>
              <span className="text-xs text-muted-foreground">{t('count', { count: photos.length, max: MAX_CAROUSEL_PHOTOS })}</span>
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-5">
              {photos.map((p, i) => (
                <div key={p.id} className="space-y-1">
                  <div className={`relative overflow-hidden rounded-lg border bg-muted ${ASPECT[format]}`}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={p.url} alt={t('photoN', { n: i + 1 })} className={`h-full w-full ${fit === 'cover' ? 'object-cover' : 'object-contain'}`} />
                    <button type="button" aria-label={t('remove')} onClick={() => remove(p.id)} className="absolute right-1 top-1 rounded-full bg-background/90 p-1 shadow">
                      <X className="h-3.5 w-3.5" aria-hidden />
                    </button>
                  </div>
                  <div className="flex items-center justify-between">
                    <Button type="button" size="icon" variant="ghost" className="h-7 w-7" aria-label={t('moveEarlier')} disabled={i === 0} onClick={() => move(i, -1)}>
                      <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
                    </Button>
                    <span className="text-xs text-muted-foreground">{i + 1}</span>
                    <Button type="button" size="icon" variant="ghost" className="h-7 w-7" aria-label={t('moveLater')} disabled={i === photos.length - 1} onClick={() => move(i, 1)}>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                    </Button>
                  </div>
                </div>
              ))}
              {photos.length < MAX_CAROUSEL_PHOTOS && (
                <label className={`flex cursor-pointer items-center justify-center rounded-lg border border-dashed bg-muted/40 text-sm text-muted-foreground hover:bg-muted ${ASPECT[format]}`}>
                  <span className="flex flex-col items-center gap-1 px-2 text-center"><ImagePlus className="h-4 w-4" aria-hidden />{t('add')}</span>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    multiple
                    className="sr-only"
                    onChange={(e) => {
                      add(e.target.files);
                      e.target.value = '';
                    }}
                  />
                </label>
              )}
            </div>
            <p className="text-xs text-muted-foreground">{photos.length > 1 ? t('carouselNote') : t('singleNote')}</p>
            {storyTooMany && <p className="text-sm text-destructive">{t('storyOne')}</p>}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="media-format">{t('format')}</Label>
              <select id="media-format" className={selectClass} value={format} onChange={(e) => setFormat(e.target.value as PostFormat)}>
                {POST_FORMATS.map((f) => (
                  <option key={f} value={f}>{t(`formats.${f}`)}</option>
                ))}
              </select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="media-fit">{t('fit')}</Label>
              <select id="media-fit" className={selectClass} value={fit} onChange={(e) => setFit(e.target.value as FitMode)}>
                {FIT_MODES.map((f) => (
                  <option key={f} value={f}>{t(`fits.${f}`)}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="media-goal">{t('goal')}</Label>
              <select id="media-goal" className={selectClass} value={goal} onChange={(e) => setGoal(e.target.value as PostGoal)}>
                {POST_GOALS.map((g) => (
                  <option key={g} value={g}>{t(`goals.${g}`)}</option>
                ))}
              </select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="media-topic">{t('topic')}</Label>
              <Input id="media-topic" value={topic} maxLength={300} placeholder={t('topicPlaceholder')} onChange={(e) => setTopic(e.target.value)} />
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="media-details">{t('details')}</Label>
            <Textarea id="media-details" value={details} maxLength={600} rows={3} placeholder={t('detailsPlaceholder')} onChange={(e) => setDetails(e.target.value)} />
            <p className="text-xs text-muted-foreground">{t('detailsHint')}</p>
          </div>

          <Button type="submit" disabled={busy || !aiReady || photos.length === 0 || storyTooMany}>
            {busy ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />{t('creating')}</> : t('create')}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
