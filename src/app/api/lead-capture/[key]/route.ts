import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { runAutomationsForTrigger } from '@/lib/automations/engine'
import { buildFirstTouchDeps } from '@/lib/first-touch/deps'
import { sendFirstTouch } from '@/lib/first-touch/first-touch'
import { corsFor, readLeadBody } from '@/lib/lead-capture/http'
import { ingestLead } from '@/lib/lead-capture/ingest'
import { parseWebsiteLead } from '@/lib/lead-capture/input'
import { loadConfigByPublicKey } from '@/lib/lead-capture/store'
import { checkRateLimit, getClientIp } from '@/lib/rate-limit'

type Ctx = { params: Promise<{ key: string }> }

const reply = (body: Record<string, unknown>, status: number, headers: Record<string, string> = {}) =>
  NextResponse.json(body, { status, headers })

/** Browser preflight for a form post from the business's own website. */
export async function OPTIONS(request: Request, { params }: Ctx) {
  const { key } = await params
  const config = await loadConfigByPublicKey(supabaseAdmin(), key).catch(() => null)
  if (!config?.enabled) return new NextResponse(null, { status: 404 })
  const cors = corsFor(request.headers.get('origin'), config.allowedOrigins)
  if (!cors.ok) return new NextResponse(null, { status: 403 })
  return new NextResponse(null, { status: 204, headers: cors.headers })
}

/**
 * POST /api/lead-capture/{key} (public) — a lead from a form on the business's own website.
 *
 * The key in the URL only says which account the lead is for; it is not a secret and sits in
 * the page. A lead needs a phone number or an email. A filled-in hidden `hp` field is a bot
 * and is acknowledged without being saved. Always answers quickly with a plain ok/not-ok:
 * what happened inside (new contact, known contact, no phone) is the owner's business.
 */
export async function POST(request: Request, { params }: Ctx) {
  const { key } = await params
  const db = supabaseAdmin()
  const config = await loadConfigByPublicKey(db, key).catch((err) => {
    console.error('[lead-capture] config lookup failed:', err instanceof Error ? err.message : err)
    return null
  })
  if (!config?.enabled) return reply({ ok: false, error: 'not_found' }, 404)

  const cors = corsFor(request.headers.get('origin'), config.allowedOrigins)
  if (!cors.ok) return reply({ ok: false, error: 'origin_not_allowed' }, 403)

  const ip = getClientIp(request)
  if (!checkRateLimit(`lead-capture:${key}:${ip}`, { limit: 10, windowMs: 60_000 }).success || !checkRateLimit(`lead-capture:${key}`, { limit: 120, windowMs: 60_000 }).success) {
    return reply({ ok: false, error: 'rate_limited' }, 429, cors.headers)
  }

  const body = await readLeadBody(request)
  if (!body.ok) return reply({ ok: false, error: body.reason }, body.reason === 'too_large' ? 413 : 400, cors.headers)

  const parsed = parseWebsiteLead(body.value)
  if (!parsed.ok) return reply({ ok: false, error: 'invalid' }, 400, cors.headers)
  if (parsed.honeypot) return reply({ ok: true }, 200, cors.headers)

  try {
    await ingestLead(
      {
        db,
        accountId: config.accountId,
        defaultCountryCode: config.defaultCountryCode,
        onNewContact: (contactId) => runAutomationsForTrigger({ accountId: config.accountId, triggerType: 'new_contact_created', contactId }),
        onLead: async (contactId, service) => {
          await sendFirstTouch(buildFirstTouchDeps(db), { accountId: config.accountId, contactId, source: 'website', service })
        },
      },
      parsed.lead,
    )
  } catch (err) {
    console.error('[lead-capture] website lead failed:', err instanceof Error ? err.message : err)
    return reply({ ok: false, error: 'server_error' }, 500, cors.headers)
  }
  return reply({ ok: true }, 200, cors.headers)
}
