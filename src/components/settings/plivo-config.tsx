'use client';

import { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { toast } from 'sonner';
import { Eye, EyeOff, Loader2, Phone, MessageCircle, Headset, Sparkles } from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Switch } from '@/components/ui/switch';
import { SettingsPanelHead } from './settings-panel-head';

// Pulls in the Plivo Web SDK, so it's kept out of the main settings
// bundle and only loaded once the agent actually opts in.
const Softphone = dynamic(() => import('@/components/calls/softphone').then((m) => m.Softphone), {
  ssr: false,
});

const MASKED_TOKEN = '••••••••••••••••';
const SOFTPHONE_OPT_IN_KEY = 'wacrm:softphone-opted-in';

interface PlivoConfigShape {
  authId: string;
  plivoPhoneNumber: string | null;
  plivoWhatsappNumber: string | null;
  aiVoiceEnabled: boolean;
  isActive: boolean;
  webhookConfigured: boolean;
  answerUrl: string;
  hangupUrl: string;
  whatsappAnswerUrl: string;
}

export function PlivoConfig() {
  const { canEditSettings } = useAuth();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [config, setConfig] = useState<PlivoConfigShape | null>(null);
  const [softphoneOn, setSoftphoneOn] = useState(false);

  const [authId, setAuthId] = useState('');
  const [authToken, setAuthToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [phoneNumber, setPhoneNumber] = useState('');
  const [whatsappNumber, setWhatsappNumber] = useState('');
  const [aiVoiceEnabled, setAiVoiceEnabled] = useState(false);

  useEffect(() => {
    setSoftphoneOn(typeof window !== 'undefined' && window.localStorage.getItem(SOFTPHONE_OPT_IN_KEY) === '1');
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/plivo/config');
        const data = await res.json();
        if (cancelled) return;
        if (data.config) {
          setConfig(data.config);
          setAuthId(data.config.authId);
          setPhoneNumber(data.config.plivoPhoneNumber ?? '');
          setWhatsappNumber(data.config.plivoWhatsappNumber ?? '');
          setAiVoiceEnabled(data.config.aiVoiceEnabled);
        }
      } catch {
        // soft fail — the form just starts empty; Save still works
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const toggleSoftphone = (on: boolean) => {
    setSoftphoneOn(on);
    window.localStorage.setItem(SOFTPHONE_OPT_IN_KEY, on ? '1' : '0');
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await fetch('/api/plivo/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          authId,
          authToken: authToken || undefined,
          plivoPhoneNumber: phoneNumber || null,
          plivoWhatsappNumber: whatsappNumber || null,
          aiVoiceEnabled,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? 'Failed to save');
        return;
      }
      setConfig(data.config);
      setAuthToken('');
      toast.success('Plivo settings saved');
    } catch {
      toast.error('Failed to save Plivo settings');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <SettingsPanelHead
        title="Voice calling"
        description="Connect Plivo for regular phone calls (PSTN) — separate from WhatsApp calling. Once connected, the same AI assistant configured under WhatsApp → Agent setup can also answer phone calls."
      />

      <Alert>
        <Phone className="h-4 w-4" />
        <AlertTitle>Plivo account required</AlertTitle>
        <AlertDescription>
          Create a Plivo account, complete Business KYC (needs a Business PAN or GST certificate, not
          Udyam alone), and buy a phone number at{' '}
          <a
            href="https://console.plivo.com"
            target="_blank"
            rel="noreferrer"
            className="underline"
          >
            console.plivo.com
          </a>{' '}
          before filling this in.
        </AlertDescription>
      </Alert>

      <Card>
        <CardHeader>
          <CardTitle>Plivo credentials</CardTitle>
          <CardDescription>
            From Plivo Console → Home → the Auth ID / Auth Token card. The Auth Token is encrypted at
            rest and never shown again after saving.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="plivo-auth-id">Auth ID</Label>
            <Input
              id="plivo-auth-id"
              value={authId}
              onChange={(e) => setAuthId(e.target.value)}
              placeholder="MAXXXXXXXXXXXXXXXXXX"
              disabled={!canEditSettings}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="plivo-auth-token">Auth Token</Label>
            <div className="relative">
              <Input
                id="plivo-auth-token"
                type={showToken ? 'text' : 'password'}
                value={authToken}
                onChange={(e) => setAuthToken(e.target.value)}
                placeholder={config ? MASKED_TOKEN : 'Paste your Plivo Auth Token'}
                disabled={!canEditSettings}
              />
              <button
                type="button"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground"
                onClick={() => setShowToken((s) => !s)}
                tabIndex={-1}
              >
                {showToken ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            {config && (
              <p className="text-xs text-muted-foreground">
                Leave blank to keep the Auth Token already saved.
              </p>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor="plivo-number">Plivo phone number (PSTN)</Label>
            <Input
              id="plivo-number"
              value={phoneNumber}
              onChange={(e) => setPhoneNumber(e.target.value)}
              placeholder="+9180XXXXXXXX"
              disabled={!canEditSettings}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="plivo-whatsapp-number">WhatsApp Business number (linked in Plivo)</Label>
            <Input
              id="plivo-whatsapp-number"
              value={whatsappNumber}
              onChange={(e) => setWhatsappNumber(e.target.value)}
              placeholder="+9180XXXXXXXX"
              disabled={!canEditSettings}
            />
            <p className="text-xs text-muted-foreground">
              The same number connected under WhatsApp → Numbers in your Plivo console, once your WABA is
              linked there and WhatsApp Calling is enabled on it.
            </p>
          </div>
          <div className="flex items-center justify-between rounded-lg border p-3">
            <div>
              <p className="text-sm font-medium">AI voice answering</p>
              <p className="text-xs text-muted-foreground">
                When on, inbound calls to this number are answered by your AI assistant (same
                provider/key/knowledge base as WhatsApp). When off, inbound calls get a message to
                use WhatsApp instead, until outbound-dial-to-team is added.
              </p>
            </div>
            <Switch checked={aiVoiceEnabled} onCheckedChange={setAiVoiceEnabled} disabled={!canEditSettings} />
          </div>

          {canEditSettings && (
            <Button onClick={handleSave} disabled={saving}>
              {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              Save
            </Button>
          )}
        </CardContent>
      </Card>

      {config && (
        <Card>
          <CardHeader>
            <CardTitle>Plivo Application setup</CardTitle>
            <CardDescription>
              In Plivo Console → Applications, create (or edit) an Application with these URLs, then
              assign it to your purchased number — Phone Numbers → your number → Application.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">Answer URL</Label>
              <Input readOnly value={config.answerUrl} className="font-mono text-xs" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">Hangup URL</Label>
              <Input readOnly value={config.hangupUrl} className="font-mono text-xs" />
            </div>
            <p className="text-xs text-muted-foreground">
              Answer Method and Hangup Method should both be <code>POST</code>.
            </p>
            <div className="space-y-1 border-t pt-3">
              <Label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <MessageCircle className="size-3.5" />
                WhatsApp Calling Answer URL
              </Label>
              <Input readOnly value={config.whatsappAnswerUrl} className="font-mono text-xs" />
              <p className="text-xs text-muted-foreground">
                Paste this under WhatsApp → Numbers → Configure Number → Answer URL, after toggling on
                &quot;Enable WhatsApp Calling&quot;. This is separate from the Plivo Application above.
              </p>
            </div>
          </CardContent>
        </Card>
      )}

      {config && (
        <Card className="overflow-hidden border-border/60">
          <div className="h-1 w-full bg-gradient-to-r from-teal-400 via-cyan-500 to-indigo-500" />
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Headset className="size-4 text-primary" />
              Agent line
            </CardTitle>
            <CardDescription>
              Go online to answer WhatsApp voice calls right here in your browser. When you&apos;re online,
              an inbound call rings to you first; if you don&apos;t pick up in time, your AI assistant takes
              over automatically — no call is ever left unanswered.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex items-center justify-between rounded-xl border bg-gradient-to-br from-muted/40 to-transparent p-4">
              <div className="flex items-center gap-3">
                <span
                  className={`flex size-9 items-center justify-center rounded-full ${
                    softphoneOn ? 'bg-emerald-500/15 text-emerald-600' : 'bg-muted text-muted-foreground'
                  }`}
                >
                  <Sparkles className="size-4" />
                </span>
                <div>
                  <p className="text-sm font-medium">{softphoneOn ? "You're online" : 'Go online for calls'}</p>
                  <p className="text-xs text-muted-foreground">
                    {softphoneOn
                      ? 'Keep this tab open — inbound WhatsApp calls will ring here.'
                      : 'Your browser mic will be used only while you answer a call.'}
                  </p>
                </div>
              </div>
              <Switch checked={softphoneOn} onCheckedChange={toggleSoftphone} />
            </div>
          </CardContent>
        </Card>
      )}

      {softphoneOn && <Softphone />}
    </div>
  );
}
