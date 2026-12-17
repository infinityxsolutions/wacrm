'use client';

import { useEffect, useState, useCallback } from 'react';
import { toast } from 'sonner';
import { Loader2, Send, MessageCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ConversationsTabs } from '@/components/layout/conversations-tabs';

interface ConversationRow {
  id: string;
  sender_name: string | null;
  psid: string;
  last_message_at: string | null;
  ai_autoreply_disabled: boolean;
}
interface MessageRow {
  id: string;
  direction: 'inbound' | 'outbound';
  sender_type: 'customer' | 'agent' | 'bot';
  text: string | null;
  created_at: string;
}

// v1 Messenger inbox — deliberately minimal (list + thread + reply),
// matching the scope note in migration 078. Not the full Instagram-
// style inbox (no AI draft review, no lead capture, no analytics).
export default function MessengerPage() {
  const [conversations, setConversations] = useState<ConversationRow[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageRow[] | null>(null);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);

  const loadConversations = useCallback(async () => {
    try {
      const res = await fetch('/api/facebook-messenger/conversations');
      const data = await res.json();
      setConversations(data.conversations ?? []);
    } catch {
      toast.error('Failed to load Messenger conversations');
      setConversations([]);
    }
  }, []);

  useEffect(() => {
    void loadConversations();
  }, [loadConversations]);

  const loadMessages = useCallback(async (id: string) => {
    try {
      const res = await fetch(`/api/facebook-messenger/conversations/${id}/messages`);
      const data = await res.json();
      setMessages(data.messages ?? []);
    } catch {
      toast.error('Failed to load messages');
    }
  }, []);

  useEffect(() => {
    if (selectedId) void loadMessages(selectedId);
  }, [selectedId, loadMessages]);

  const handleSend = async () => {
    if (!selectedId || !draft.trim()) return;
    setSending(true);
    try {
      const res = await fetch(`/api/facebook-messenger/conversations/${selectedId}/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: draft.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? 'Failed to send');
        return;
      }
      setMessages((prev) => [...(prev ?? []), data.message]);
      setDraft('');
    } catch {
      toast.error('Failed to send message');
    } finally {
      setSending(false);
    }
  };

  if (conversations === null) {
    return (
      <div className="-m-4 sm:-m-6">
        <div className="px-4 pt-2 sm:px-6">
          <ConversationsTabs />
        </div>
        <div className="flex items-center justify-center py-20">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      </div>
    );
  }

  return (
    <div className="-m-4 flex h-[calc(100vh-3.5rem)] flex-col overflow-hidden sm:-m-6">
      {/* Channels group — Inbox / Messenger / Instagram / Notifications kept
          together and one tab-switch apart (see conversations-tabs.tsx). */}
      <div className="shrink-0 px-4 pt-2 sm:px-6">
        <ConversationsTabs />
      </div>
      <div className="flex flex-1 overflow-hidden">
      <div className="w-80 shrink-0 overflow-y-auto border-r">
        <div className="flex items-center gap-2 border-b p-4">
          <MessageCircle className="h-4 w-4 text-blue-500" />
          <h1 className="text-sm font-semibold">Messenger</h1>
        </div>
        {conversations.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">
            No Messenger conversations yet. Connect a Page and turn Messenger on under Settings →
            Facebook Lead Ads.
          </p>
        ) : (
          conversations.map((c) => (
            <button
              key={c.id}
              onClick={() => setSelectedId(c.id)}
              className={`block w-full border-b p-3 text-left text-sm hover:bg-muted ${
                selectedId === c.id ? 'bg-muted' : ''
              }`}
            >
              <div className="font-medium">{c.sender_name ?? `PSID ${c.psid.slice(0, 8)}…`}</div>
              <div className="text-xs text-muted-foreground">
                {c.last_message_at ? new Date(c.last_message_at).toLocaleString() : ''}
                {c.ai_autoreply_disabled ? ' · handed off' : ''}
              </div>
            </button>
          ))
        )}
      </div>

      <div className="flex flex-1 flex-col">
        {!selectedId ? (
          <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
            Select a conversation
          </div>
        ) : (
          <>
            <div className="flex-1 space-y-2 overflow-y-auto p-4">
              {(messages ?? []).map((m) => (
                <div
                  key={m.id}
                  className={`flex ${m.direction === 'outbound' ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`max-w-sm rounded-lg px-3 py-2 text-sm ${
                      m.direction === 'outbound'
                        ? 'bg-primary text-primary-foreground'
                        : 'bg-muted text-foreground'
                    }`}
                  >
                    {m.text}
                    {m.sender_type === 'bot' && (
                      <span className="ml-1 text-[10px] opacity-70">(AI)</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
            <div className="flex items-center gap-2 border-t p-3">
              <Input
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
                placeholder="Type a reply…"
              />
              <Button onClick={handleSend} disabled={sending || !draft.trim()}>
                {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              </Button>
            </div>
          </>
        )}
      </div>
      </div>
    </div>
  );
}
