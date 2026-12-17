import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { assertBroadcastQuota, getEntitlements } from '@/lib/billing/entitlements';
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit';
import { getT } from '@/lib/i18n/translate';
import { loadStuckLeads } from '@/lib/whatsapp/stuck-leads';
import { extractTemplateVariables } from '@/lib/whatsapp/template-validators';
import { createBroadcast, deliverBroadcast, BroadcastError } from '@/lib/whatsapp/broadcast-core';

const t = getT('Api');

/**
 * GET — preview: how many conversations are waiting with an expired
 * 24h session window right now, and the oldest one's age. Read-only,
 * so any agent (not just admins) can check before deciding to send.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('agent');
    const stuck = await loadStuckLeads(supabase, accountId);
    const oldest = stuck[0]?.lastInboundAt ?? null;
    return NextResponse.json({
      count: stuck.length,
      oldestInboundAt: oldest,
    });
  } catch (error) {
    console.error('[stuck-leads] GET failed:', error);
    return toErrorResponse(error);
  }
}

interface PostBody {
  template_name?: string;
  template_language?: string;
}

/**
 * POST — send the given approved template to every currently-stuck
 * conversation's contact, as one broadcast (so it's tracked, resumable,
 * and status-updated exactly like any other broadcast). Reuses
 * broadcast-core rather than re-implementing the Meta send + retry +
 * status-tracking logic a third time.
 *
 * Deliberately requires 'admin' — unlike an ordinary broadcast (which
 * an agent composes deliberately, recipient by recipient), this one
 * phone-blasts a template to every stuck contact on one click with no
 * per-recipient review, so it gets the stricter gate.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin');

    const limit = checkRateLimit(`broadcast:${userId}`, RATE_LIMITS.broadcast);
    if (!limit.success) {
      return rateLimitResponse(limit);
    }

    const body = (await request.json()) as PostBody;
    const templateName = body.template_name;
    if (!templateName) {
      return NextResponse.json({ error: t('broadcast.templateNameRequired') }, { status: 400 });
    }

    const stuck = await loadStuckLeads(supabase, accountId);
    if (stuck.length === 0) {
      return NextResponse.json({ error: 'No stuck conversations right now.' }, { status: 400 });
    }

    // Look up the template once to know how many body variables it
    // needs. This tool only auto-fills a single "customer name" slot —
    // anything more specific (service, price) can't be guessed safely
    // per contact, so refuse rather than send a templateful of blanks.
    const { data: templateRows } = await supabase
      .from('message_templates')
      .select('body_text')
      .eq('account_id', accountId)
      .eq('name', templateName)
      .limit(1);
    const bodyText = templateRows?.[0]?.body_text ?? '';
    const varCount = extractTemplateVariables(bodyText).length;
    if (varCount > 1) {
      return NextResponse.json(
        {
          error:
            'This template needs more than one variable (beyond the customer\'s name), which this tool can\'t fill in safely per contact. Pick a template with zero or one variable, or send a regular broadcast instead.',
        },
        { status: 400 }
      );
    }

    assertBroadcastQuota(await getEntitlements(supabase, accountId), stuck.length);

    const plan = await createBroadcast(supabase, accountId, userId, {
      name: `Re-engage stuck leads (${new Date().toISOString().slice(0, 10)})`,
      templateName,
      templateLanguage: body.template_language,
      recipients: stuck.map((lead) => ({
        to: lead.phone,
        params: varCount === 1 ? [lead.name || 'there'] : [],
      })),
    });

    // Fan-out happens here, synchronously — unlike the dashboard
    // composer's `after()` pattern, this is a deliberate one-off admin
    // action, so the caller waits and gets a definite sent/failed count
    // back rather than having to poll the Broadcasts page to find out
    // whether anything went out at all.
    await deliverBroadcast(supabase, plan);

    const { count: sent } = await supabase
      .from('broadcast_recipients')
      .select('id', { count: 'exact', head: true })
      .eq('broadcast_id', plan.broadcastId)
      .eq('status', 'sent');
    const { count: failed } = await supabase
      .from('broadcast_recipients')
      .select('id', { count: 'exact', head: true })
      .eq('broadcast_id', plan.broadcastId)
      .eq('status', 'failed');

    return NextResponse.json({
      broadcastId: plan.broadcastId,
      total: stuck.length,
      sent: sent ?? 0,
      failed: failed ?? 0,
      rejected: plan.rejected,
    });
  } catch (error) {
    if (error instanceof BroadcastError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('[stuck-leads] POST failed:', error);
    return toErrorResponse(error);
  }
}
