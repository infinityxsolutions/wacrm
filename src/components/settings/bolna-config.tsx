'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Eye, EyeOff, Loader2, PhoneCall } from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { SettingsPanelHead } from './settings-panel-head';

const MASKED_KEY = '••••••••••••••••';

interface BolnaConfigShape {
  isActive: boolean;
}

export function BolnaConfig() {
  const { canEditSettings } = useAuth();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [config, setConfig] = useState<BolnaConfigShape | null>(null);

  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/bolna/config');
        const data = await res.json();
        if (cancelled) return;
        if (data.config) setConfig(data.config);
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

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await fetch('/api/bolna/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: apiKey || undefined }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? 'Failed to save');
        return;
      }
      setConfig(data.config);
      setApiKey('');
      toast.success('Bolna settings saved');
    } catch {
      toast.error('Failed to save Bolna settings');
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
        title="AI voice calling (Bolna)"
        description="Connect your Bolna account so automations can place outbound AI voice calls — e.g. calling a new lead back automatically. Build and tune the agent itself (prompt, voice, caller-id number) in your Bolna dashboard; this just gives the automation builder a key to call it with."
      />

      <Alert>
        <PhoneCall className="h-4 w-4" />
        <AlertTitle>Bolna account required</AlertTitle>
        <AlertDescription>
          Create a Bolna account and build your voice agent at{' '}
          <a
            href="https://platform.bolna.ai"
            target="_blank"
            rel="noreferrer"
            className="underline"
          >
            platform.bolna.ai
          </a>{' '}
          first. The API key lives under your account menu → API Keys.
        </AlertDescription>
      </Alert>

      <Card>
        <CardHeader>
          <CardTitle>Bolna API key</CardTitle>
          <CardDescription>
            Encrypted at rest and never shown again after saving. The automation builder&apos;s &quot;Call via
            Bolna agent&quot; step then asks for the specific agent id to use per automation.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="bolna-api-key">API key</Label>
            <div className="relative">
              <Input
                id="bolna-api-key"
                type={showKey ? 'text' : 'password'}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={config ? MASKED_KEY : 'Paste your Bolna API key'}
                disabled={!canEditSettings}
              />
              <button
                type="button"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground"
                onClick={() => setShowKey((s) => !s)}
                tabIndex={-1}
              >
                {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            {config && (
              <p className="text-xs text-muted-foreground">Leave blank to keep the key already saved.</p>
            )}
          </div>

          {canEditSettings && (
            <Button onClick={handleSave} disabled={saving}>
              {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              Save
            </Button>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
