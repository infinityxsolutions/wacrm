'use client';

import { useState } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { CalendarClock, Loader2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { parseFailures } from '@/lib/social/failures';
import { ASPECT, isStory, type SocialPost } from './types';

type Network = 'instagram' | 'facebook';
const NETWORKS: Network[] = ['instagram', 'facebook'];

async function call(url: string, method: string, body?: unknown): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { ok: res.ok, data: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

/** A value for <input type="datetime-local">, in the viewer's own time zone. */
const localInput = (date: Date): string => {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

/** One post: its photos, editable words, and the publish or schedule step. */
export function PostCard({
  post,
  connected,
  onChange,
  onDeleted,
}: {
  post: SocialPost;
  connected: Record<Network, boolean>;
  onChange: (post: SocialPost) => void;
  onDeleted: (id: string) => void;
}) {
  const t = useTranslations('SocialUi');
  const format = useFormatter();
  const [caption, setCaption] = useState(post.caption);
  const [hashtags, setHashtags] = useState(post.hashtags);
  const [fbCaption, setFbCaption] = useState(post.fb_caption);
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState(false);
  const [targets, setTargets] = useState<Record<Network, boolean>>({ instagram: connected.instagram, facebook: connected.facebook });
  const [when, setWhen] = useState(() => localInput(new Date(Date.now() + 60 * 60 * 1000)));
  // The earliest time the picker offers; the server still checks it.
  const [minWhen] = useState(() => localInput(new Date(Date.now() + 5 * 60 * 1000)));
  const [busy, setBusy] = useState<'publish' | 'schedule' | 'unschedule' | null>(null);

  const editable = post.status === 'draft' || post.status === 'failed' || post.status === 'scheduled';
  const story = isStory(post);
  const legacy = post.kind === 'before_after';
  const failures = parseFailures(post.error);
  const networkName = (n: Network) => t(n);
  const anyConnected = connected.instagram || connected.facebook;
  const chosen = NETWORKS.filter((n) => targets[n] && connected[n]);
  const dirty =
    caption.trim() !== post.caption.trim() || hashtags.trim() !== post.hashtags.trim() || fbCaption.trim() !== post.fb_caption.trim();
  const fmt = (iso: string) => format.dateTime(new Date(iso), { dateStyle: 'medium', timeStyle: 'short' });

  const apply = (next: SocialPost) => {
    onChange(next);
    setCaption(next.caption);
    setHashtags(next.hashtags);
    setFbCaption(next.fb_caption);
  };

  async function save() {
    setSaving(true);
    const change: Record<string, string> = {};
    if (caption.trim() !== post.caption.trim()) change.caption = caption;
    if (hashtags.trim() !== post.hashtags.trim()) change.hashtags = hashtags;
    if (fbCaption.trim() !== post.fb_caption.trim()) change.fb_caption = fbCaption;
    const r = await call(`/api/social/posts/${post.id}`, 'PATCH', change);
    setSaving(false);
    if (!r.ok) return void toast.error(String(r.data.error ?? t('loadFailed')));
    apply((r.data as { post: SocialPost }).post);
    toast.success(t('posts.captionSaved'));
  }

  // Edits are saved first, so what goes out is what is on the screen.
  async function saveFirst(): Promise<boolean> {
    if (!dirty) return true;
    await save();
    return true;
  }

  async function publish() {
    if (chosen.length === 0) return void toast.error(t('posts.pickNetwork'));
    setBusy('publish');
    await saveFirst();
    const r = await call(`/api/social/posts/${post.id}/publish`, 'POST', { targets: chosen });
    setBusy(null);
    if (!r.ok) return void toast.error(String(r.data.error ?? t('loadFailed')));
    const next = (r.data as { post: SocialPost }).post;
    apply(next);
    setOpen(false);
    if (next.status === 'published') toast.success(t('posts.published'));
    else toast.error(t('posts.partial'));
  }

  async function schedule() {
    if (chosen.length === 0) return void toast.error(t('posts.pickNetwork'));
    const date = new Date(when);
    if (Number.isNaN(date.getTime())) return void toast.error(t('posts.pickTime'));
    setBusy('schedule');
    await saveFirst();
    const r = await call(`/api/social/posts/${post.id}/schedule`, 'POST', { targets: chosen, scheduled_at: date.toISOString() });
    setBusy(null);
    if (!r.ok) return void toast.error(String(r.data.error ?? t('loadFailed')));
    apply((r.data as { post: SocialPost }).post);
    setOpen(false);
    toast.success(t('posts.scheduledOk'));
  }

  async function unschedule() {
    setBusy('unschedule');
    const r = await call(`/api/social/posts/${post.id}/schedule`, 'DELETE');
    setBusy(null);
    if (!r.ok) return void toast.error(String(r.data.error ?? t('loadFailed')));
    apply((r.data as { post: SocialPost }).post);
    toast.success(t('posts.unscheduled'));
  }

  async function remove() {
    if (!window.confirm(t('posts.deleteConfirm'))) return;
    const r = await call(`/api/social/posts/${post.id}`, 'DELETE');
    if (!r.ok) return void toast.error(String(r.data.error ?? t('loadFailed')));
    onDeleted(post.id);
    toast.success(t('posts.deleted'));
  }

  const photos = post.kind === 'carousel' ? post.media_urls : [];

  return (
    <Card>
      <CardContent className="space-y-4 p-4">
        <div className="relative">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={post.composite_url} alt={post.service} className={`${ASPECT[post.kind === 'before_after' ? 'portrait' : post.format]} w-full rounded-lg object-cover`} loading="lazy" />
          <div className="absolute left-2 top-2 flex gap-1">
            <Badge variant="secondary">{t(`posts.kinds.${post.kind}`)}</Badge>
            {!legacy && <Badge variant="secondary">{t(`media.formatShort.${post.format}`)}</Badge>}
          </div>
        </div>
        {photos.length > 1 && (
          <div className="flex gap-1 overflow-x-auto">
            {photos.map((url, i) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img key={url} src={url} alt={t('media.photoN', { n: i + 1 })} className="h-12 w-12 shrink-0 rounded object-cover" loading="lazy" />
            ))}
          </div>
        )}

        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate font-medium">{post.service}</p>
            {post.vehicle && <p className="truncate text-sm text-muted-foreground">{post.vehicle}</p>}
          </div>
          <Badge variant={post.status === 'published' ? 'default' : post.status === 'failed' ? 'destructive' : 'secondary'}>{t(`posts.status.${post.status}`)}</Badge>
        </div>

        {post.status === 'scheduled' && post.scheduled_at && (
          <p className="flex items-center gap-2 text-sm">
            <CalendarClock className="h-4 w-4 shrink-0" aria-hidden />
            {t('posts.scheduledFor', { date: fmt(post.scheduled_at), networks: post.targets.map((n) => networkName(n as Network)).join(', ') })}
          </p>
        )}

        {story && <p className="text-sm text-muted-foreground">{t('posts.storyNote')}</p>}

        {!story && editable && (
          <div className="space-y-3">
            <div className="space-y-2">
              <Label htmlFor={`caption-${post.id}`}>{t(legacy ? 'posts.caption' : 'posts.captionInstagram')}</Label>
              <Textarea id={`caption-${post.id}`} value={caption} rows={legacy ? 6 : 5} maxLength={2200} onChange={(e) => setCaption(e.target.value)} />
            </div>
            {!legacy && (
              <>
                <div className="space-y-2">
                  <Label htmlFor={`tags-${post.id}`}>{t('posts.hashtags')}</Label>
                  <Textarea id={`tags-${post.id}`} value={hashtags} rows={2} maxLength={600} onChange={(e) => setHashtags(e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor={`fb-${post.id}`}>{t('posts.captionFacebook')}</Label>
                  <Textarea id={`fb-${post.id}`} value={fbCaption} rows={4} maxLength={5000} onChange={(e) => setFbCaption(e.target.value)} />
                </div>
              </>
            )}
          </div>
        )}
        {!story && !editable && (
          <div className="space-y-2 text-sm">
            <p className="whitespace-pre-wrap">{post.caption}</p>
            {post.hashtags && <p className="whitespace-pre-wrap text-muted-foreground">{post.hashtags}</p>}
          </div>
        )}

        {failures.length > 0 && (
          <ul className="space-y-1 text-sm text-destructive">
            {failures.map((f) => (
              <li key={f.target}>{t(`failure.${f.failure}`, { network: networkName(f.target) })}</li>
            ))}
          </ul>
        )}
        {post.status === 'published' && post.published_at && (
          <p className="text-sm text-muted-foreground">{t('posts.publishedOn', { date: fmt(post.published_at) })}</p>
        )}

        {editable && open && (
          <div className="space-y-3 rounded-lg border p-3">
            <p className="text-sm font-medium">{t('posts.publishTo')}</p>
            {NETWORKS.map((n) => (
              <div key={n} className="flex items-center justify-between gap-4">
                <Label htmlFor={`${post.id}-${n}`}>
                  {networkName(n)}
                  {!connected[n] && <span className="ml-2 text-xs text-muted-foreground">{t('notConnected')}</span>}
                </Label>
                <Switch id={`${post.id}-${n}`} checked={targets[n] && connected[n]} disabled={!connected[n]} onCheckedChange={(v) => setTargets((s) => ({ ...s, [n]: v }))} />
              </div>
            ))}
            {!anyConnected && <p className="text-sm text-muted-foreground">{t('posts.noNetworks')}</p>}

            <div className="space-y-2 border-t pt-3">
              <Label htmlFor={`when-${post.id}`}>{t('posts.scheduleFor')}</Label>
              <Input id={`when-${post.id}`} type="datetime-local" value={when} min={minWhen} onChange={(e) => setWhen(e.target.value)} />
              <p className="text-xs text-muted-foreground">{t('posts.scheduleHint')}</p>
            </div>

            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={schedule} disabled={busy !== null || !anyConnected}>
                {busy === 'schedule' ? <><Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" aria-hidden />{t('posts.scheduling')}</> : t('posts.schedule')}
              </Button>
              <Button size="sm" variant="outline" onClick={publish} disabled={busy !== null || !anyConnected}>
                {busy === 'publish' ? <><Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" aria-hidden />{t('posts.publishing')}</> : t('posts.publishNow')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setOpen(false)} disabled={busy !== null}>{t('posts.cancel')}</Button>
            </div>
          </div>
        )}

        {editable && !open && (
          <div className="flex flex-wrap gap-2">
            {!story && (
              <Button size="sm" variant="outline" onClick={save} disabled={saving || !dirty}>
                {saving && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" aria-hidden />}
                {t('posts.saveCaption')}
              </Button>
            )}
            <Button size="sm" onClick={() => setOpen(true)}>{post.status === 'scheduled' ? t('posts.reschedule') : t('posts.publish')}</Button>
            {post.status === 'scheduled' && (
              <Button size="sm" variant="outline" onClick={unschedule} disabled={busy !== null}>
                {busy === 'unschedule' && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" aria-hidden />}
                {t('posts.unschedule')}
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={remove}>{t('posts.delete')}</Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
