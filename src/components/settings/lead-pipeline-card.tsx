"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Loader2, Workflow } from "lucide-react";
import { useTranslations } from "next-intl";

import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

interface Stage { id: string; name: string; position: number }
interface Pipeline { id: string; name: string; stages: Stage[] }
interface Settings { leadPipelineId: string | null; leadStageId: string | null; aiStageIds: string[] }

/**
 * Where leads from Facebook (lead ads, Messenger, Page comments) open their deal,
 * and which stages the WhatsApp and Messenger AI may move a deal into.
 * Instagram keeps its own copy of both on its AI page.
 */
export function LeadPipelineCard() {
  const t = useTranslations("Settings.leadPipeline");
  const { accountId, canEditSettings } = useAuth();
  const [pipelines, setPipelines] = useState<Pipeline[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [facebookConnected, setFacebookConnected] = useState(false);
  const [aiConfigured, setAiConfigured] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!accountId) return;
    let alive = true;
    (async () => {
      const supabase = createClient();
      const [{ data }, res] = await Promise.all([
        supabase.from("pipelines").select("id, name, pipeline_stages(id, name, position)").eq("account_id", accountId).order("created_at"),
        fetch("/api/lead-pipeline").then((r) => r.json()).catch(() => null),
      ]);
      if (!alive) return;
      setPipelines(
        ((data ?? []) as { id: string; name: string; pipeline_stages: Stage[] | null }[]).map((p) => ({
          id: p.id,
          name: p.name,
          stages: [...(p.pipeline_stages ?? [])].sort((a, b) => a.position - b.position),
        })),
      );
      setSettings(res?.settings ?? { leadPipelineId: null, leadStageId: null, aiStageIds: [] });
      setFacebookConnected(!!res?.facebookConnected);
      setAiConfigured(!!res?.aiConfigured);
    })();
    return () => { alive = false; };
  }, [accountId]);

  if (!settings) return null;
  const stages = pipelines.find((p) => p.id === settings.leadPipelineId)?.stages ?? [];
  const disabled = !canEditSettings || saving;

  async function save() {
    if (!settings) return;
    setSaving(true);
    const r = await fetch("/api/lead-pipeline", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(settings) });
    const j = await r.json().catch(() => ({}));
    setSaving(false);
    if (r.ok) toast.success(t("saved"));
    else toast.error(j.error ?? t("saveFailed"));
  }

  const toggleStage = (id: string, on: boolean) =>
    setSettings((s) => s && { ...s, aiStageIds: on ? [...s.aiStageIds, id] : s.aiStageIds.filter((x) => x !== id) });

  const selectClass =
    "h-9 w-full rounded-lg border border-border bg-muted px-2.5 text-sm text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:cursor-not-allowed disabled:opacity-60";

  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-foreground">
          <Workflow className="size-4 text-primary" />
          {t("title")}
        </CardTitle>
        <CardDescription className="text-muted-foreground">{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="space-y-2">
          <Label className="text-muted-foreground">{t("facebookLabel")}</Label>
          <p className="text-xs text-muted-foreground">{facebookConnected ? t("facebookHint") : t("facebookNotConnected")}</p>
          <div className="grid gap-2 sm:grid-cols-2">
            <select
              value={settings.leadPipelineId ?? ""}
              disabled={disabled || !facebookConnected}
              onChange={(e) => {
                const p = pipelines.find((x) => x.id === e.target.value);
                setSettings({ ...settings, leadPipelineId: p?.id ?? null, leadStageId: p?.stages[0]?.id ?? null });
              }}
              className={selectClass}
            >
              <option value="">{t("noDeal")}</option>
              {pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <select
              value={settings.leadStageId ?? ""}
              disabled={disabled || !settings.leadPipelineId}
              onChange={(e) => setSettings({ ...settings, leadStageId: e.target.value || null })}
              className={selectClass}
            >
              {stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
        </div>

        <div className="space-y-2">
          <Label className="text-muted-foreground">{t("aiLabel")}</Label>
          <p className="text-xs text-muted-foreground">{aiConfigured ? t("aiHint") : t("aiNotConfigured")}</p>
          {pipelines.map((p) => (
            <div key={p.id} className="space-y-1">
              <p className="text-xs font-medium text-foreground">{p.name}</p>
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                {p.stages.map((s) => (
                  <label key={s.id} className="flex items-center gap-1.5 text-sm text-foreground">
                    <input
                      type="checkbox"
                      disabled={disabled || !aiConfigured}
                      checked={settings.aiStageIds.includes(s.id)}
                      onChange={(e) => toggleStage(s.id, e.target.checked)}
                    />
                    {s.name}
                  </label>
                ))}
              </div>
            </div>
          ))}
        </div>

        <p className="text-xs text-muted-foreground">{t("instagramNote")}</p>

        {canEditSettings && (
          <Button onClick={save} disabled={saving} className="bg-primary text-primary-foreground hover:bg-primary/90">
            {saving ? <><Loader2 className="size-4 animate-spin" />{t("saving")}</> : t("save")}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
