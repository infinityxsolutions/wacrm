'use client';

import { useState } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { parseFailures } from '@/lib/social/failures';
import type { SocialPost } from './types';

type Network = 'instagram' | 'facebook';

async function call(url: string, method: string, body?: unknown): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { ok: res.ok, data: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

/** One post: its image, an editable caption, the publish step and what happened. */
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
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState(false);
  const [targets, setTargets] = useState<Record<Network, boolean>>({ instagram: connected.instagram, facebook: connected.facebook });
  const [publishing, setPublishing] = useState(false);

  const editable = post.status === 'draft' || post.status === 'failed';
  const failures = parseFailures(post.error);
  const networkName = (n: Network) => t(n);

  async function save() {
    setSaving(true);
    const r = await call(`/api/social/posts/${post.id}`, 'PATCH', { caption });
    setSaving(false);
    if (!r.ok) return void toast.error(String(r.data.error ?? t('loadFailed')));
    onChange((r.data as { post: SocialPost }).post);
    toast.success(t('posts.captionSaved'));
  }

  async function publish() {
    const chosen = (['instagram', 'facebook'] as Network[]).filter((n) => targets[n] && connected[n]);
    if (chosen.length === 0) return void toast.error(t('posts.pickNetwork'));
    setPublishing(true);
    const r = await call(`/api/social/posts/${post.id}/publish`, 'POST', { targets: chosen, caption: caption.trim() || undefined });
    setPublishing(false);
    if (!r.ok) return void toast.error(String(r.data.error ?? t('loadFailed')));
    const next = (r.data as { post: SocialPost }).post;
    onChange(next);
    setCaption(next.caption);
    setOpen(false);
    if (next.status === 'published') toast.success(t('posts.published'));
    else toast.error(t('posts.partial'));
  }

  async function remove() {
    if (!window.confirm(t('posts.deleteConfirm'))) return;
    const r = await call(`/api/social/posts/${post.id}`, 'DELETE');
    if (!r.ok) return void toast.error(String(r.data.error ?? t('loadFailed')));
    onDeleted(post.id);
    toast.success(t('posts.deleted'));
  }

  const anyConnected = connected.instagram || connected.facebook;

  return (
    <Card>
      <CardContent className="space-y-4 p-4">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={post.composite_url} alt={post.service} className="aspect-[4/5] w-full rounded-lg object-cover" loading="lazy" />
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate font-medium">{post.service}</p>
            {post.vehicle && <p className="truncate text-sm text-muted-foreground">{post.vehicle}</p>}
          </div>
          <Badge variant={post.status === 'published' ? 'default' : post.status === 'failed' ? 'destructive' : 'secondary'}>{t(`posts.status.${post.status}`)}</Badge>
        </div>

        {editable ? (
          <div className="space-y-2">
            <Label htmlFor={`caption-${post.id}`}>{t('posts.caption')}</Label>
            <Textarea id={`caption-${post.id}`} value={caption} rows={6} maxLength={2200} onChange={(e) => setCaption(e.target.value)} />
          </div>
        ) : (
          <p className="whitespace-pre-wrap text-sm">{post.caption}</p>
        )}

        {failures.length > 0 && (
          <ul className="space-y-1 text-sm text-destructive">
            {failures.map((f) => (
              <li key={f.target}>{t(`failure.${f.failure}`, { network: networkName(f.target) })}</li>
            ))}
          </ul>
        )}
        {post.status === 'published' && post.published_at && (
          <p className="text-sm text-muted-foreground">{t('posts.publishedOn', { date: format.dateTime(new Date(post.published_at), { dateStyle: 'medium', timeStyle: 'short' }) })}</p>
        )}

        {editable && open && (
          <div className="space-y-3 rounded-lg border p-3">
            <p className="text-sm font-medium">{t('posts.publishTo')}</p>
            {(['instagram', 'facebook'] as Network[]).map((n) => (
              <div key={n} className="flex items-center justify-between gap-4">
                <Label htmlFor={`${post.id}-${n}`}>
                  {networkName(n)}
                  {!connected[n] && <span className="ml-2 text-xs text-muted-foreground">{t('notConnected')}</span>}
                </Label>
                <Switch id={`${post.id}-${n}`} checked={targets[n] && connected[n]} disabled={!connected[n]} onCheckedChange={(v) => setTargets((s) => ({ ...s, [n]: v }))} />
              </div>
            ))}
            {!anyConnected && <p className="text-sm text-muted-foreground">{t('posts.noNetworks')}</p>}
            <div className="flex gap-2">
              <Button size="sm" onClick={publish} disabled={publishing || !anyConnected}>
                {publishing ? <><Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" aria-hidden />{t('posts.publishing')}</> : t('posts.publishNow')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setOpen(false)} disabled={publishing}>{t('posts.cancel')}</Button>
            </div>
          </div>
        )}

        {editable && !open && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={save} disabled={saving || caption.trim() === post.caption.trim()}>
              {saving && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" aria-hidden />}
              {t('posts.saveCaption')}
            </Button>
            <Button size="sm" onClick={() => setOpen(true)}>{t('posts.publish')}</Button>
            <Button size="sm" variant="ghost" onClick={remove}>{t('posts.delete')}</Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
