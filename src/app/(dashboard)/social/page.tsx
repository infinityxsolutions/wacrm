'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useFormatter, useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { MediaPostForm } from '@/components/social/media-post-form';
import { NewPostForm } from '@/components/social/new-post-form';
import { PostCard } from '@/components/social/post-card';
import type { SocialPost } from '@/components/social/types';

interface Overview {
  posts: SocialPost[];
  ai_ready: boolean;
  instagram: { username: string } | null;
  facebook: { page_id: string } | null;
  has_logo: boolean;
}

export default function SocialPostsPage() {
  const t = useTranslations('SocialUi');
  const [data, setData] = useState<Overview | null>(null);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [mode, setMode] = useState<'media' | 'before_after'>('media');
  const format = useFormatter();

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = await fetch('/api/social/posts').catch(() => null);
      if (cancelled) return;
      if (!res || !res.ok) return void setFailed(true);
      setFailed(false);
      setData((await res.json()) as Overview);
    })();
    return () => {
      cancelled = true;
    };
  }, [reload]);

  const replace = (post: SocialPost) => setData((d) => (d ? { ...d, posts: d.posts.map((p) => (p.id === post.id ? post : p)) } : d));
  const connected = { instagram: !!data?.instagram, facebook: !!data?.facebook };
  // The calendar: scheduled posts, soonest first.
  const upcoming = useMemo(
    () => (data?.posts ?? []).filter((p) => p.status === 'scheduled' && p.scheduled_at).sort((a, b) => a.scheduled_at!.localeCompare(b.scheduled_at!)),
    [data],
  );

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-4 md:p-6">
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        <p className="text-muted-foreground">{t('subtitle')}</p>
        <div className="flex flex-wrap gap-2">
          <Badge variant={connected.instagram ? 'default' : 'secondary'}>{t('instagram')}: {connected.instagram ? t('connected') : t('notConnected')}</Badge>
          <Badge variant={connected.facebook ? 'default' : 'secondary'}>{t('facebook')}: {connected.facebook ? t('connected') : t('notConnected')}</Badge>
        </div>
      </div>

      {failed && <p className="text-sm text-destructive">{t('loadFailed')}</p>}
      {data && !data.ai_ready && (
        <p className="text-sm">
          {t('needAi')}{' '}
          <Link href="/agents" className="font-medium underline underline-offset-4">{t('openAgents')}</Link>
        </p>
      )}

      {data && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2" role="group" aria-label={t('mode.label')}>
            <Button type="button" size="sm" variant={mode === 'media' ? 'default' : 'outline'} onClick={() => setMode('media')}>{t('mode.media')}</Button>
            <Button type="button" size="sm" variant={mode === 'before_after' ? 'default' : 'outline'} onClick={() => setMode('before_after')}>{t('mode.beforeAfter')}</Button>
          </div>
          {mode === 'media' ? (
            <MediaPostForm aiReady={data.ai_ready} onCreated={() => setReload((n) => n + 1)} />
          ) : (
            <NewPostForm aiReady={data.ai_ready} hasLogo={data.has_logo} onCreated={() => setReload((n) => n + 1)} />
          )}
        </div>
      )}

      {data && upcoming.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">{t('calendar.title')}</h2>
          <ul className="divide-y rounded-lg border">
            {upcoming.map((p) => (
              <li key={p.id} className="flex items-center gap-3 p-3 text-sm">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={p.composite_url} alt="" className="h-10 w-10 shrink-0 rounded object-cover" loading="lazy" />
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{format.dateTime(new Date(p.scheduled_at!), { dateStyle: 'full', timeStyle: 'short' })}</p>
                  <p className="truncate text-muted-foreground">
                    {p.targets.map((n) => t(n === 'instagram' ? 'instagram' : 'facebook')).join(', ')} · {p.caption.split('\n')[0] || p.service}
                  </p>
                </div>
                <Badge variant="secondary">{t(`posts.kinds.${p.kind}`)}</Badge>
              </li>
            ))}
          </ul>
        </section>
      )}

      {data && (
        <section className="space-y-4">
          <h2 className="text-lg font-semibold">{t('posts.title')}</h2>
          {data.posts.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('posts.empty')}</p>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {data.posts.map((post) => (
                <PostCard
                  key={post.id}
                  post={post}
                  connected={connected}
                  onChange={replace}
                  onDeleted={(id) => setData((d) => (d ? { ...d, posts: d.posts.filter((p) => p.id !== id) } : d))}
                />
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
