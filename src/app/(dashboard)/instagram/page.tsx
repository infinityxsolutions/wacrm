'use client';

import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Camera, Loader2, Send, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { AiPanel } from '@/components/instagram/ai-panel';
import { AnalyticsPanel } from '@/components/instagram/analytics-panel';
import { LeadsPanel } from '@/components/instagram/leads-panel';
import { createClient } from '@/lib/supabase/client';

interface Connection {
  username: string;
  profile_picture_url: string | null;
  status: 'active' | 'expired' | 'disconnected';
  token_expires_at: string | null;
}
type Source = 'dm' | 'comment' | 'story_reply' | 'story_mention' | 'ice_breaker';
interface Pipeline {
  id: string;
  name: string;
  stages: { id: string; name: string }[];
}
interface TagRow {
  id: string;
  name: string;
}
interface Automation {
  id: string;
  name: string;
  trigger_source: Source;
  trigger_type: 'keyword' | 'any';
  trigger_value: string;
  media_id: string | null;
  reply_mode: 'both' | 'dm_only' | 'public_only';
  dm_message: string;
  public_replies: string[];
  is_active: boolean;
  hit_count: number;
  capture_phone: boolean;
  require_follow: boolean;
}
interface Media {
  id: string;
  caption: string | null;
  media_type: string;
  permalink: string | null;
}
interface Convo {
  id: string;
  sender_username: string | null;
  ig_sender_id: string;
  last_message_at: string;
  last_message_preview: string | null;
  last_inbound_at: string | null;
  ai_disabled: boolean;
  ai_handoff_summary: string | null;
}
interface Draft {
  id: string;
  conversation_id: string;
  content: string;
  created_at: string;
}
interface Msg {
  id: string;
  direction: 'in' | 'out';
  source: string;
  content: string;
  created_at: string;
}

async function api(url: string, init?: RequestInit): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const res = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) } });
  return { ok: res.ok, data: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

const emptyForm = {
  name: '',
  trigger_source: 'dm' as Source,
  trigger_type: 'keyword' as 'keyword' | 'any',
  trigger_value: '',
  media_id: '',
  reply_mode: 'both' as 'both' | 'dm_only' | 'public_only',
  dm_message: '',
  public_replies: '',
  require_follow: false,
  follow_prompt: '',
  capture_phone: false,
  capture_prompt: '',
  capture_thanks: '',
  lead_pipeline_id: '',
  lead_stage_id: '',
  lead_tag_id: '',
};

export default function InstagramPage() {
  const t = useTranslations('InstagramUi');
  const params = useSearchParams();
  const [loading, setLoading] = useState(true);
  const [configured, setConfigured] = useState(false);
  const [redirectUri, setRedirectUri] = useState('');
  const [conn, setConn] = useState<Connection | null>(null);
  const [automations, setAutomations] = useState<Automation[]>([]);
  const [form, setForm] = useState(emptyForm);
  const [media, setMedia] = useState<Media[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [convos, setConvos] = useState<Convo[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [reply, setReply] = useState('');
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [draftText, setDraftText] = useState<Record<string, string>>({});
  const [pipelines, setPipelines] = useState<Pipeline[]>([]);
  const [tagRows, setTagRows] = useState<TagRow[]>([]);

  const load = useCallback(async () => {
    try {
      const status = await api('/api/instagram/status');
      if (status.ok) {
        const d = status.data as { configured: boolean; connection: Connection | null; redirect_uri: string };
        setConfigured(d.configured);
        setConn(d.connection);
        setRedirectUri(d.redirect_uri);
        if (d.connection) {
          const [a, c, dr] = await Promise.all([api('/api/instagram/automations'), api('/api/instagram/conversations'), api('/api/instagram/ai/drafts')]);
          if (dr.ok) setDrafts((dr.data as { drafts: Draft[] }).drafts ?? []);
          if (a.ok) setAutomations((a.data as { automations: Automation[] }).automations ?? []);
          if (c.ok) setConvos((c.data as { conversations: Convo[] }).conversations ?? []);
          const supabase = createClient();
          const [pl, st, tg] = await Promise.all([
            supabase.from('pipelines').select('id, name').order('name'),
            supabase.from('pipeline_stages').select('id, name, pipeline_id, position').order('position'),
            supabase.from('tags').select('id, name').order('name'),
          ]);
          const stages = (st.data ?? []) as { id: string; name: string; pipeline_id: string }[];
          setPipelines(((pl.data ?? []) as { id: string; name: string }[]).map((p) => ({ ...p, stages: stages.filter((x) => x.pipeline_id === p.id) })));
          setTagRows((tg.data ?? []) as TagRow[]);
        }
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (params.get('connected')) {
      toast.success(params.get('webhook') === '0' ? t('connectedNoWebhook') : t('connected'));
    }
    const err = params.get('ig_error');
    if (err) toast.error(t(`connectError.${['denied', 'login', 'state', 'not_configured', 'in_use', 'different_account'].includes(err) ? err : 'failed'}`));
  }, [params, t]);

  const connect = async () => {
    setBusy('connect');
    const { ok, data } = await api('/api/instagram/connect', { method: 'POST' });
    if (ok && typeof data.url === 'string') {
      window.location.assign(data.url);
      return;
    }
    setBusy(null);
    toast.error((data.error as string) ?? t('failed'));
  };

  const disconnect = async () => {
    if (!window.confirm(t('disconnectConfirm'))) return;
    setBusy('disconnect');
    const { ok, data } = await api('/api/instagram/connection', { method: 'DELETE' });
    setBusy(null);
    if (ok) {
      setConn(null);
      setAutomations([]);
      setConvos([]);
      setActiveId(null);
    } else toast.error((data.error as string) ?? t('failed'));
  };

  const loadMedia = async () => {
    setBusy('media');
    const { ok, data } = await api('/api/instagram/media');
    setBusy(null);
    if (ok) setMedia((data as { media: Media[] }).media ?? []);
    else toast.error((data.error as string) ?? t('failed'));
  };

  /** Publish the active ice-breaker buttons to Instagram (best effort, tells the owner if it fails). */
  const syncIceBreakers = async () => {
    const { ok, data } = await api('/api/instagram/ice-breakers/sync', { method: 'POST' });
    if (!ok || data.synced !== true) toast.error(t('iceSyncFailed'));
    else toast.success(t('iceSynced'));
  };

  const create = async () => {
    setBusy('create');
    const { ok, data } = await api('/api/instagram/automations', {
      method: 'POST',
      body: JSON.stringify({ ...form, media_id: form.trigger_source === 'comment' ? form.media_id : '' }),
    });
    setBusy(null);
    if (ok) {
      const wasIce = form.trigger_source === 'ice_breaker';
      setForm(emptyForm);
      toast.success(t('saved'));
      await load();
      if (wasIce) await syncIceBreakers();
    } else toast.error((data.error as string) ?? t('failed'));
  };

  const toggle = async (a: Automation, on: boolean) => {
    setAutomations((all) => all.map((x) => (x.id === a.id ? { ...x, is_active: on } : x)));
    const { ok, data } = await api(`/api/instagram/automations/${a.id}`, { method: 'PATCH', body: JSON.stringify({ is_active: on }) });
    if (!ok) {
      toast.error((data.error as string) ?? t('failed'));
      await load();
    } else if (a.trigger_source === 'ice_breaker') await syncIceBreakers();
  };

  const remove = async (a: Automation) => {
    if (!window.confirm(t('deleteConfirm'))) return;
    const { ok, data } = await api(`/api/instagram/automations/${a.id}`, { method: 'DELETE' });
    if (ok) {
      await load();
      if (a.trigger_source === 'ice_breaker') await syncIceBreakers();
    } else toast.error((data.error as string) ?? t('failed'));
  };

  /** Pause the AI on one chat, or resume it with a fresh reply allowance. */
  const setConvoAi = async (id: string, enabled: boolean) => {
    const { ok, data } = await api(`/api/instagram/conversations/${id}/ai`, { method: 'POST', body: JSON.stringify({ enabled }) });
    if (ok) await load();
    else toast.error((data.error as string) ?? t('failed'));
  };

  /** Send (optionally edited) or dismiss an AI draft that is waiting for approval. */
  const decideDraft = async (d: Draft, action: 'send' | 'dismiss') => {
    setBusy(`draft-${d.id}`);
    const edited = draftText[d.id];
    const { ok, data } = await api(`/api/instagram/ai/drafts/${d.id}`, {
      method: 'POST',
      body: JSON.stringify(action === 'send' ? { action, text: edited ?? d.content } : { action }),
    });
    setBusy(null);
    if (ok) {
      setDraftText((m) => Object.fromEntries(Object.entries(m).filter(([k]) => k !== d.id)));
      await Promise.all([load(), activeId ? openConvo(activeId) : Promise.resolve()]);
    } else {
      toast.error((data.error as string) ?? t('failed'));
      await load();
    }
  };

  const openConvo = async (id: string) => {
    setActiveId(id);
    setMsgs([]);
    const { ok, data } = await api(`/api/instagram/conversations/${id}/messages`);
    if (ok) setMsgs((data as { messages: Msg[] }).messages ?? []);
  };

  // /instagram?c=<id> opens that chat (links from All messages).
  const linkedChat = params.get('c');
  useEffect(() => {
    if (!linkedChat) return;
    let cancelled = false;
    (async () => {
      const { ok, data } = await api(`/api/instagram/conversations/${encodeURIComponent(linkedChat)}/messages`);
      if (cancelled || !ok) return;
      setActiveId(linkedChat);
      setMsgs((data as { messages: Msg[] }).messages ?? []);
    })();
    return () => {
      cancelled = true;
    };
  }, [linkedChat]);

  const send = async () => {
    if (!activeId || !reply.trim()) return;
    setBusy('send');
    const { ok, data } = await api(`/api/instagram/conversations/${activeId}/send`, { method: 'POST', body: JSON.stringify({ text: reply }) });
    setBusy(null);
    if (ok) {
      setReply('');
      await Promise.all([openConvo(activeId), load()]);
    } else toast.error((data.error as string) ?? t('failed'));
  };

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const isComment = form.trigger_source === 'comment';
  const isMention = form.trigger_source === 'story_mention';
  const isIce = form.trigger_source === 'ice_breaker';
  const needsKeywords = form.trigger_type === 'keyword' && !isMention && !isIce;
  const hasDm = !(isComment && form.reply_mode === 'public_only');
  const stagesOf = pipelines.find((p) => p.id === form.lead_pipeline_id)?.stages ?? [];
  const formReady =
    form.name.trim() &&
    (!needsKeywords || form.trigger_value.trim()) &&
    (!isIce || form.trigger_value.trim()) &&
    (form.reply_mode === 'public_only' && isComment ? true : form.dm_message.trim()) &&
    (!(isComment && form.trigger_type === 'any') || form.media_id.trim()) &&
    (!form.capture_phone || !!form.lead_pipeline_id === !!form.lead_stage_id);
  const active = convos.find((c) => c.id === activeId);
  const windowOpen = !!active?.last_inbound_at && Date.now() - new Date(active.last_inbound_at).getTime() < 24 * 60 * 60 * 1000;

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-4 md:p-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-semibold">
          <Camera className="h-6 w-6 text-primary" /> {t('title')}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">{t('subtitle')}</p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t('connection.title')}</CardTitle>
          <CardDescription>{t('connection.desc')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {!configured && <p className="text-sm text-amber-700 dark:text-amber-400">{t('notConfigured')}</p>}
          {conn ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {conn.profile_picture_url && <img src={conn.profile_picture_url} alt="" className="h-10 w-10 rounded-full" />}
                <div>
                  <p className="font-medium">@{conn.username}</p>
                  <Badge variant={conn.status === 'active' ? 'secondary' : 'destructive'}>{t(`connection.status.${conn.status}`)}</Badge>
                </div>
              </div>
              <div className="flex gap-2">
                {conn.status !== 'active' && (
                  <Button size="sm" disabled={busy !== null || !configured} onClick={() => void connect()}>
                    {t('connection.reconnect')}
                  </Button>
                )}
                <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void disconnect()}>
                  {t('connection.remove')}
                </Button>
              </div>
            </div>
          ) : (
            <>
              <Button disabled={busy !== null || !configured} onClick={() => void connect()}>
                {busy === 'connect' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {t('connection.connect')}
              </Button>
              <p className="text-xs text-muted-foreground">{t('connection.requirements')}</p>
            </>
          )}
          {redirectUri && <p className="text-xs text-muted-foreground">{t('connection.redirectHint', { uri: redirectUri })}</p>}
        </CardContent>
      </Card>

      {conn && (
        <Tabs defaultValue={params.get('c') ? 'inbox' : 'automations'}>
          <TabsList>
            <TabsTrigger value="automations">{t('tabs.automations')}</TabsTrigger>
            <TabsTrigger value="leads">{t('tabs.leads')}</TabsTrigger>
            <TabsTrigger value="ai">{t('tabs.ai')}</TabsTrigger>
            <TabsTrigger value="inbox">{t('tabs.inbox')}</TabsTrigger>
            <TabsTrigger value="analytics">{t('tabs.analytics')}</TabsTrigger>
          </TabsList>

          <TabsContent value="automations" className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle>{t('form.title')}</CardTitle>
                <CardDescription>{t('form.desc')}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid gap-4 md:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="ig_name">{t('form.name')}</Label>
                    <Input id="ig_name" value={form.name} maxLength={100} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                  </div>
                  <div className="space-y-1.5">
                    <Label>{t('form.when')}</Label>
                    <div className="flex flex-wrap gap-2">
                      {(['dm', 'comment', 'story_reply', 'story_mention', 'ice_breaker'] as const).map((v) => (
                        <Button key={v} type="button" size="sm" variant={form.trigger_source === v ? 'default' : 'outline'} onClick={() => setForm({ ...form, trigger_source: v, reply_mode: 'both', trigger_value: '', trigger_type: v === 'story_mention' || v === 'ice_breaker' ? 'any' : form.trigger_type === 'any' && v === 'dm' ? 'any' : 'keyword' })}>
                          {t(`form.source.${v}`)}
                        </Button>
                      ))}
                    </div>
                  </div>
                </div>

                {isMention && <p className="text-sm text-muted-foreground">{t('form.mentionHint')}</p>}
                {isIce && (
                  <div className="space-y-1.5">
                    <Label htmlFor="ig_ice">{t('form.iceQuestion')}</Label>
                    <Input id="ig_ice" value={form.trigger_value} maxLength={80} placeholder={t('form.icePlaceholder')} onChange={(e) => setForm({ ...form, trigger_value: e.target.value })} />
                    <p className="text-xs text-muted-foreground">{t('form.iceHint')}</p>
                  </div>
                )}
                <div className={isMention || isIce ? 'hidden' : 'space-y-1.5'}>
                  <Label>{t('form.match')}</Label>
                  <div className="flex gap-2">
                    {(['keyword', 'any'] as const).map((v) => (
                      <Button key={v} type="button" size="sm" variant={form.trigger_type === v ? 'default' : 'outline'} onClick={() => setForm({ ...form, trigger_type: v })}>
                        {t(`form.matchType.${v}`)}
                      </Button>
                    ))}
                  </div>
                  {needsKeywords && (
                    <Input value={form.trigger_value} placeholder={t('form.keywordsPlaceholder')} onChange={(e) => setForm({ ...form, trigger_value: e.target.value })} />
                  )}
                  {!needsKeywords && isComment && <p className="text-xs text-muted-foreground">{t('form.anyNeedsPost')}</p>}
                </div>

                {isComment && (
                  <div className="space-y-1.5">
                    <Label>{t('form.post')}</Label>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button type="button" size="sm" variant={form.media_id === '' ? 'default' : 'outline'} onClick={() => setForm({ ...form, media_id: '' })}>
                        {t('form.allPosts')}
                      </Button>
                      <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => void loadMedia()}>
                        {busy === 'media' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                        {t('form.choosePost')}
                      </Button>
                    </div>
                    {media && (
                      <ul className="max-h-48 divide-y overflow-auto rounded-md border text-xs">
                        {media.length === 0 && <li className="p-2 text-muted-foreground">{t('form.noPosts')}</li>}
                        {media.map((m) => (
                          <li key={m.id}>
                            <button type="button" className={`w-full p-2 text-left hover:bg-muted ${form.media_id === m.id ? 'bg-muted' : ''}`} onClick={() => setForm({ ...form, media_id: m.id })}>
                              <span className="font-medium">{m.media_type}</span> {(m.caption ?? t('form.noCaption')).slice(0, 80)}
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                    {form.media_id && <p className="text-xs text-muted-foreground">{t('form.postChosen', { id: form.media_id })}</p>}
                  </div>
                )}

                {isComment && (
                  <div className="space-y-1.5">
                    <Label>{t('form.replyMode')}</Label>
                    <div className="flex flex-wrap gap-2">
                      {(['both', 'dm_only', 'public_only'] as const).map((v) => (
                        <Button key={v} type="button" size="sm" variant={form.reply_mode === v ? 'default' : 'outline'} onClick={() => setForm({ ...form, reply_mode: v })}>
                          {t(`form.mode.${v}`)}
                        </Button>
                      ))}
                    </div>
                  </div>
                )}

                {!(isComment && form.reply_mode === 'public_only') && (
                  <div className="space-y-1.5">
                    <Label htmlFor="ig_dm">{t('form.dm')}</Label>
                    <Textarea id="ig_dm" rows={4} maxLength={1000} value={form.dm_message} onChange={(e) => setForm({ ...form, dm_message: e.target.value })} />
                    <p className="text-xs text-muted-foreground">{t('form.dmHint')}</p>
                  </div>
                )}
                {isComment && form.reply_mode !== 'dm_only' && (
                  <div className="space-y-1.5">
                    <Label htmlFor="ig_pub">{t('form.public')}</Label>
                    <Textarea id="ig_pub" rows={3} value={form.public_replies} placeholder={t('form.publicPlaceholder')} onChange={(e) => setForm({ ...form, public_replies: e.target.value })} />
                    <p className="text-xs text-muted-foreground">{t('form.publicHint')}</p>
                  </div>
                )}
                {hasDm && (
                  <div className="space-y-3 rounded-md border p-3">
                    <label className="flex items-center gap-2 text-sm font-medium">
                      <Switch checked={form.require_follow} onCheckedChange={(on) => setForm({ ...form, require_follow: on })} />
                      {t('follow.toggle')}
                    </label>
                    <p className="text-xs text-muted-foreground">{t('follow.hint')}</p>
                    {form.require_follow && (
                      <div className="space-y-1.5">
                        <Label htmlFor="ig_follow">{t('follow.prompt')}</Label>
                        <Input id="ig_follow" value={form.follow_prompt} maxLength={500} placeholder={t('follow.promptPlaceholder')} onChange={(e) => setForm({ ...form, follow_prompt: e.target.value })} />
                      </div>
                    )}
                  </div>
                )}
                {hasDm && (
                  <div className="space-y-3 rounded-md border p-3">
                    <label className="flex items-center gap-2 text-sm font-medium">
                      <Switch checked={form.capture_phone} onCheckedChange={(on) => setForm({ ...form, capture_phone: on })} />
                      {t('capture.toggle')}
                    </label>
                    <p className="text-xs text-muted-foreground">{t('capture.hint')}</p>
                    {form.capture_phone && (
                      <div className="space-y-3">
                        <div className="space-y-1.5">
                          <Label htmlFor="ig_prompt">{t('capture.prompt')}</Label>
                          <Input id="ig_prompt" value={form.capture_prompt} maxLength={300} placeholder={t('capture.promptPlaceholder')} onChange={(e) => setForm({ ...form, capture_prompt: e.target.value })} />
                        </div>
                        <div className="space-y-1.5">
                          <Label htmlFor="ig_thanks">{t('capture.thanks')}</Label>
                          <Input id="ig_thanks" value={form.capture_thanks} maxLength={500} placeholder={t('capture.thanksPlaceholder')} onChange={(e) => setForm({ ...form, capture_thanks: e.target.value })} />
                        </div>
                        <div className="grid gap-3 sm:grid-cols-3">
                          <div className="space-y-1.5">
                            <Label>{t('capture.pipeline')}</Label>
                            <select className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={form.lead_pipeline_id} onChange={(e) => setForm({ ...form, lead_pipeline_id: e.target.value, lead_stage_id: '' })}>
                              <option value="">{t('capture.none')}</option>
                              {pipelines.map((p) => (
                                <option key={p.id} value={p.id}>{p.name}</option>
                              ))}
                            </select>
                          </div>
                          <div className="space-y-1.5">
                            <Label>{t('capture.stage')}</Label>
                            <select className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={form.lead_stage_id} disabled={!form.lead_pipeline_id} onChange={(e) => setForm({ ...form, lead_stage_id: e.target.value })}>
                              <option value="">{t('capture.none')}</option>
                              {stagesOf.map((st) => (
                                <option key={st.id} value={st.id}>{st.name}</option>
                              ))}
                            </select>
                          </div>
                          <div className="space-y-1.5">
                            <Label>{t('capture.tag')}</Label>
                            <select className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={form.lead_tag_id} onChange={(e) => setForm({ ...form, lead_tag_id: e.target.value })}>
                              <option value="">{t('capture.none')}</option>
                              {tagRows.map((tg) => (
                                <option key={tg.id} value={tg.id}>{tg.name}</option>
                              ))}
                            </select>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}
                <Button disabled={busy !== null || !formReady} onClick={() => void create()}>
                  {busy === 'create' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {t('form.create')}
                </Button>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>{t('list.title')}</CardTitle>
              </CardHeader>
              <CardContent>
                {automations.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t('list.empty')}</p>
                ) : (
                  <ul className="divide-y">
                    {automations.map((a) => (
                      <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
                        <div className="min-w-0">
                          <p className="truncate font-medium">{a.name}</p>
                          <p className="truncate text-xs text-muted-foreground">
                            {t(`form.source.${a.trigger_source}`)} · {a.trigger_type === 'any' ? t('list.anyMessage') : a.trigger_value.split(',').join(', ')}{a.require_follow ? ` · ${t('list.followGate')}` : ''}{a.capture_phone ? ` · ${t('list.collects')}` : ''}
                            {a.media_id ? ` · ${t('list.onePost')}` : ''} · {t('list.hits', { n: a.hit_count })}
                          </p>
                        </div>
                        <div className="flex items-center gap-3">
                          <Switch checked={a.is_active} onCheckedChange={(on) => void toggle(a, on)} aria-label={t('list.active')} />
                          <Button size="icon" variant="ghost" aria-label={t('list.delete')} onClick={() => void remove(a)}>
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="leads">
            <LeadsPanel />
          </TabsContent>

          <TabsContent value="ai">
            <AiPanel pipelines={pipelines} tags={tagRows} />
          </TabsContent>

          <TabsContent value="analytics">
            <AnalyticsPanel />
          </TabsContent>

          <TabsContent value="inbox">
            <Card>
              <CardContent className="grid gap-4 pt-6 md:grid-cols-[260px_1fr]">
                <ul className="max-h-96 divide-y overflow-auto rounded-md border text-sm">
                  {convos.length === 0 && <li className="p-3 text-muted-foreground">{t('inbox.empty')}</li>}
                  {convos.map((c) => (
                    <li key={c.id}>
                      <button type="button" className={`w-full p-3 text-left hover:bg-muted ${activeId === c.id ? 'bg-muted' : ''}`} onClick={() => void openConvo(c.id)}>
                        <p className="flex items-center gap-2 truncate font-medium">
                          {c.sender_username ? `@${c.sender_username}` : c.ig_sender_id}
                          {c.ai_handoff_summary && <Badge variant="destructive">{t('inbox.needsPerson')}</Badge>}
                          {drafts.some((d) => d.conversation_id === c.id) && <Badge>{t('inbox.draftWaiting')}</Badge>}
                        </p>
                        <p className="truncate text-xs text-muted-foreground">{c.last_message_preview}</p>
                      </button>
                    </li>
                  ))}
                </ul>
                <div className="flex min-h-64 flex-col">
                  {!active ? (
                    <p className="text-sm text-muted-foreground">{t('inbox.pick')}</p>
                  ) : (
                    <>
                      {(active.ai_handoff_summary || active.ai_disabled) && (
                        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted p-2 text-xs">
                          <span>{active.ai_handoff_summary ?? t('inbox.aiPaused')}</span>
                          <Button size="sm" variant="outline" onClick={() => void setConvoAi(active.id, true)}>
                            {t('inbox.resumeAi')}
                          </Button>
                        </div>
                      )}
                      <div className="flex-1 space-y-2 overflow-auto pb-3">
                        {msgs.map((m) => (
                          <div key={m.id} className={`max-w-[85%] rounded-lg px-3 py-2 text-sm ${m.direction === 'out' ? 'ml-auto bg-primary text-primary-foreground' : 'bg-muted'}`}>
                            <p className="whitespace-pre-wrap">{m.content}</p>
                            <p className="mt-1 text-[10px] opacity-70">
                              {m.source === 'automation' ? `${t('inbox.auto')} · ` : m.source === 'ai' ? `${t('inbox.ai')} · ` : ''}
                              {new Date(m.created_at).toLocaleString()}
                            </p>
                          </div>
                        ))}
                      </div>
                      {drafts
                        .filter((d) => d.conversation_id === active.id)
                        .map((d) => (
                          <div key={d.id} className="mb-3 space-y-2 rounded-md border border-primary/40 bg-primary/5 p-3">
                            <p className="text-xs font-medium">{t('inbox.draftTitle')}</p>
                            <Textarea
                              rows={3}
                              maxLength={1000}
                              value={draftText[d.id] ?? d.content}
                              onChange={(e) => setDraftText((m) => ({ ...m, [d.id]: e.target.value }))}
                            />
                            <div className="flex flex-wrap gap-2">
                              <Button size="sm" disabled={busy !== null || !(draftText[d.id] ?? d.content).trim() || !windowOpen} onClick={() => void decideDraft(d, 'send')}>
                                {busy === `draft-${d.id}` ? <Loader2 className="h-4 w-4 animate-spin" /> : t('inbox.draftSend')}
                              </Button>
                              <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void decideDraft(d, 'dismiss')}>
                                {t('inbox.draftDismiss')}
                              </Button>
                            </div>
                            {!windowOpen && <p className="text-xs text-muted-foreground">{t('inbox.windowClosed')}</p>}
                          </div>
                        ))}
                      {windowOpen ? (
                        <div className="flex gap-2">
                          <Input value={reply} maxLength={1000} placeholder={t('inbox.replyPlaceholder')} onChange={(e) => setReply(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void send()} />
                          <Button disabled={busy !== null || !reply.trim()} onClick={() => void send()}>
                            {busy === 'send' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                          </Button>
                        </div>
                      ) : (
                        <p className="text-xs text-muted-foreground">{t('inbox.windowClosed')}</p>
                      )}
                    </>
                  )}
                </div>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}
