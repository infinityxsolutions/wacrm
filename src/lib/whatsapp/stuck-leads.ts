// ============================================================
// "Stuck leads" — conversations that are waiting for a reply AND whose
// 24-hour WhatsApp session window has already closed, so a normal
// free-form reply would fail to send (issue: Gloss Garage dead leads,
// see flows/engine.ts matchReplyText for the related root-cause fix).
// Re-engaging them requires an approved message template, which is
// exempt from the 24-hour rule.
//
// This is intentionally a *subset* of the dashboard's broader "waiting"
// count (migration 059's `awaiting` CTE): a conversation can be waiting
// but still inside its 24h window, where the agent can just reply
// directly — sending a paid template there would be unnecessary. Only
// the window-closed subset actually needs this tool.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

const SESSION_WINDOW_HOURS = 24;

export interface StuckLead {
  conversationId: string;
  contactId: string;
  phone: string;
  name: string | null;
  /** When the customer's last inbound message arrived (ISO). */
  lastInboundAt: string;
}

/**
 * Conversations open, waiting on a reply, with an expired 24h session
 * window — mirrors the `awaiting` CTE in migration 059 plus the
 * window-expiry check, so this list and the dashboard's "Waiting" tile
 * never disagree about what counts as waiting.
 */
export async function loadStuckLeads(
  db: SupabaseClient,
  accountId: string
): Promise<StuckLead[]> {
  const cutoff = new Date(Date.now() - SESSION_WINDOW_HOURS * 60 * 60 * 1000).toISOString();

  const { data, error } = await db
    .from('conversations')
    .select('id, contact_id, last_inbound_at, last_reply_at, contacts(phone, name)')
    .eq('account_id', accountId)
    .neq('status', 'closed')
    .not('last_inbound_at', 'is', null)
    .lt('last_inbound_at', cutoff)
    .order('last_inbound_at', { ascending: true });

  if (error) {
    console.error('[stuck-leads] query failed:', error);
    throw new Error('Failed to load stuck conversations');
  }

  type Row = {
    id: string;
    contact_id: string | null;
    last_inbound_at: string | null;
    last_reply_at: string | null;
    contacts: { phone: string | null; name: string | null } | { phone: string | null; name: string | null }[] | null;
  };

  const rows = (data ?? []) as unknown as Row[];

  return rows
    // "Waiting" means the agent hasn't replied since that inbound
    // message landed — matches migration 059's awaiting predicate.
    .filter((r) => !r.last_reply_at || r.last_reply_at < r.last_inbound_at!)
    .map((r) => {
      const contact = Array.isArray(r.contacts) ? r.contacts[0] : r.contacts;
      return {
        conversationId: r.id,
        contactId: r.contact_id ?? '',
        phone: contact?.phone ?? '',
        name: contact?.name ?? null,
        lastInboundAt: r.last_inbound_at!,
      };
    })
    .filter((r) => !!r.phone && !!r.contactId);
}
