'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';

interface Settings {
  enabled: boolean;
  max_replies: number;
  ask_phone: boolean;
  goal: string;
  guardrails: string;
  lead_pipeline_id: string | null;
  lead_stage_id: string | null;
  lead_tag_id: string | null;
  allow_tag_ids: string[];
  allow_stage_ids: string[];
  mode: 'auto' | 'approve';
    nurture_enabled: boolean;
}
interface ActionRow {
  id: string;
  action: 'reply' | 'capture_phone' | 'add_note' | 'handoff' | 'blocked' | 'tag_contact' | 'move_deal' | 'draft' | 'save_answer' | 'ready_to_book' | 'book_appointment' | 'mark_refusal';
  detail: string | null;
  username: string | null;
  created_at: string;
}
interface Pipeline {
  id: string;
  name: string;
  stages: { id: string; name: string }[];
}
interface Tag {
  id: string;
  name: string;
}

async function api(url: string, init?: RequestInit): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const res = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) } });
  return { ok: res.ok, data: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

/**
 * The owner's control panel for the Instagram AI: switch it on, say what it
 * should achieve and what it must never do, cap how many replies it may send
 * per chat, choose where leads go, and read everything it has done.
 */
export function AiPanel({ pipelines, tags }: { pipelines: Pipeline[]; tags: Tag[] }) {
  const t = useTranslations('InstagramUi.ai');
  const [settings, setSettings] = useState<Settings | null>(null);
  const [ready, setReady] = useState(true);
  const [actions, setActions] = useState<ActionRow[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [s, a] = await Promise.all([api('/api/instagram/ai'), api('/api/instagram/ai/actions')]);
      if (cancelled) return;
      if (s.ok) {
        const d = s.data as { settings: Settings; ai_ready: boolean };
        setSettings({ ...d.settings, allow_tag_ids: d.settings.allow_tag_ids ?? [], allow_stage_ids: d.settings.allow_stage_ids ?? [], mode: d.settings.mode === 'approve' ? 'approve' :'auto', nurture_enabled: d.settings.nurture_enabled !== false });
        setReady(d.ai_ready);
      }
      if (a.ok) setActions((a.data as { actions: ActionRow[] }).actions ?? []);
    })();
    return () => {
      cancelled = true;
    };
  }, [reload]);

  if (!settings) return <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />;

  const set = (patch: Partial<Settings>) => setSettings({ ...settings, ...patch });
  const toggle = (key: 'allow_tag_ids' | 'allow_stage_ids', id: string, on: boolean) => {
    const cur = settings[key];
    set({ [key]: on ? [...cur, id].slice(0, 10) : cur.filter((x) => x !== id) });
  };
  const stages = pipelines.find((p) => p.id === settings.lead_pipeline_id)?.stages ?? [];

  const save = async () => {
    setSaving(true);
    const { ok, data } = await api('/api/instagram/ai', { method: 'PUT', body: JSON.stringify(settings) });
    setSaving(false);
    if (ok) {
      toast.success(t('saved'));
      setReload((n) => n + 1);
    } else toast.error((data.error as string) ?? t('failed'));
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>{t('title')}</CardTitle>
          <CardDescription>{t('desc')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {!ready && <p className="rounded-md bg-amber-500/10 p-2 text-sm text-amber-700 dark:text-amber-400">{t('notReady')}</p>}
          <label className="flex items-center gap-2 text-sm font-medium">
            <Switch checked={settings.enabled} onCheckedChange={(on) => set({ enabled: on })} />
            {t('enable')}
          </label>
          <p className="text-xs text-muted-foreground">{t('enableHint')}</p>

          <div className="space-y-1.5 rounded-md border p-3">
            <p className="text-sm font-medium">{t('modeTitle')}</p>
            <div className="flex flex-col gap-2 sm:flex-row sm:gap-6">
              {(['auto', 'approve'] as const).map((m) => (
                <label key={m} className="flex items-center gap-2 text-sm">
                  <input type="radio" name="ai_mode" checked={settings.mode === m} onChange={() => set({ mode: m })} />
                  {t(`mode.${m}`)}
                </label>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">{t(`modeHint.${settings.mode}`)}</p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="ai_goal">{t('goal')}</Label>
            <Textarea id="ai_goal" rows={2} maxLength={500} value={settings.goal} placeholder={t('goalPlaceholder')} onChange={(e) => set({ goal: e.target.value })} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ai_rules">{t('rules')}</Label>
            <Textarea id="ai_rules" rows={4} maxLength={800} value={settings.guardrails} placeholder={t('rulesPlaceholder')} onChange={(e) => set({ guardrails: e.target.value })} />
            <p className="text-xs text-muted-foreground">{t('rulesHint')}</p>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="ai_max">{t('maxReplies')}</Label>
              <Input id="ai_max" type="number" min={1} max={20} value={settings.max_replies} onChange={(e) => set({ max_replies: Number(e.target.value) })} />
              <p className="text-xs text-muted-foreground">{t('maxRepliesHint')}</p>
            </div>
            <label className="flex items-center gap-2 self-center text-sm">
              <Switch checked={settings.ask_phone} onCheckedChange={(on) => set({ ask_phone: on })} />
              {t('askPhone')}
            </label>
          </div>

                  <div className="space-y-1.5 rounded-md border p-3">
                            <label className="flex items-center gap-2 text-sm font-medium">
                                        <Switch checked={settings.nurture_enabled} onCheckedChange={(on) => set({ nurture_enabled: on })} />
                              {t('nurtureEnable')}
                            </label>
                            <p className="text-xs text-muted-foreground">{t('nurtureEnableHint')}</p>
                  </div>
          
          <div className="space-y-2 rounded-md border p-3">
            <p className="text-sm font-medium">{t('destination')}</p>
            <p className="text-xs text-muted-foreground">{t('destinationHint')}</p>
            <div className="grid gap-3 sm:grid-cols-3">
              <select
                className="h-9 rounded-md border bg-background px-2 text-sm"
                aria-label={t('pipeline')}
                value={settings.lead_pipeline_id ?? ''}
                onChange={(e) => set({ lead_pipeline_id: e.target.value || null, lead_stage_id: null })}
              >
                <option value="">{t('pipeline')}: {t('none')}</option>
                {pipelines.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
              <select
                className="h-9 rounded-md border bg-background px-2 text-sm"
                aria-label={t('stage')}
                disabled={!settings.lead_pipeline_id}
                value={settings.lead_stage_id ?? ''}
                onChange={(e) => set({ lead_stage_id: e.target.value || null })}
              >
                <option value="">{t('stage')}: {t('none')}</option>
                {stages.map((st) => (
                  <option key={st.id} value={st.id}>{st.name}</option>
                ))}
              </select>
              <select
                className="h-9 rounded-md border bg-background px-2 text-sm"
                aria-label={t('tag')}
                value={settings.lead_tag_id ?? ''}
                onChange={(e) => set({ lead_tag_id: e.target.value || null })}
              >
                <option value="">{t('tag')}: {t('none')}</option>
                {tags.map((tg) => (
                  <option key={tg.id} value={tg.id}>{tg.name}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-3 rounded-md border p-3">
            <p className="text-sm font-medium">{t('allowTitle')}</p>
            <p className="text-xs text-muted-foreground">{t('allowHint')}</p>
            <div className="space-y-1.5">
              <p className="text-xs font-medium">{t('allowTags')}</p>
              {tags.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t('noTags')}</p>
              ) : (
                <div className="flex flex-wrap gap-3">
                  {tags.map((tg) => (
                    <label key={tg.id} className="flex items-center gap-1.5 text-sm">
                      <input type="checkbox" checked={settings.allow_tag_ids.includes(tg.id)} onChange={(e) => toggle('allow_tag_ids', tg.id, e.target.checked)} />
                      {tg.name}
                    </label>
                  ))}
                </div>
              )}
            </div>
            <div className="space-y-1.5">
              <p className="text-xs font-medium">{t('allowStages')}</p>
              {pipelines.every((p) => p.stages.length === 0) ? (
                <p className="text-xs text-muted-foreground">{t('noStages')}</p>
              ) : (
                pipelines.map((p) => (
                  <div key={p.id} className="flex flex-wrap items-center gap-3">
                    <span className="text-xs text-muted-foreground">{p.name}:</span>
                    {p.stages.map((st) => (
                      <label key={st.id} className="flex items-center gap-1.5 text-sm">
                        <input type="checkbox" checked={settings.allow_stage_ids.includes(st.id)} onChange={(e) => toggle('allow_stage_ids', st.id, e.target.checked)} />
                        {st.name}
                      </label>
                    ))}
                  </div>
                ))
              )}
            </div>
          </div>

          <Button disabled={saving || !!settings.lead_pipeline_id !== !!settings.lead_stage_id} onClick={() => void save()}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {t('save')}
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('log.title')}</CardTitle>
          <CardDescription>{t('log.desc')}</CardDescription>
        </CardHeader>
        <CardContent>
          {actions === null ? (
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          ) : actions.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('log.empty')}</p>
          ) : (
            <ul className="divide-y text-sm">
              {actions.map((a) => (
                <li key={a.id} className="flex flex-wrap items-start justify-between gap-2 py-2">
                  <div className="min-w-0">
                    <Badge variant={a.action === 'handoff' || a.action === 'blocked' ? 'destructive' : 'outline'}>{t(`log.action.${a.action}`)}</Badge>
                    {a.detail && <p className="mt-1 whitespace-pre-wrap break-words text-xs text-muted-foreground">{a.detail}</p>}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {a.username ? `@${a.username} · ` : ''}
                    {new Date(a.created_at).toLocaleString()}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
