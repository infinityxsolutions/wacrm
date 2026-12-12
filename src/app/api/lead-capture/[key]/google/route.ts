import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { runAutomationsForTrigger } from '@/lib/automations/engine'
import { buildFirstTouchDeps } from '@/lib/first-touch/deps'
import { sendFirstTouch } from '@/lib/first-touch/first-touch'
import { readLeadBody } from '@/lib/lead-capture/http'
import { ingestLead } from '@/lib/lead-capture/ingest'
import { parseGoogleLead } from '@/lib/lead-capture/input'
import { secretsMatch } from '@/lib/lead-capture/keys'
import { loadConfigByPublicKey } from '@/lib/lead-capture/store'
import { checkRateLimit } from '@/lib/rate-limit'

type Ctx = { params: Promise<{ key: string }> }

/**
 * POST /api/lead-capture/{key}/google (public) — Google Ads lead form webhook.
 *
 * Google posts each lead as JSON with a `google_key` the advertiser typed into the form's
 * webhook settings. The key in the URL picks the account; `google_key` proves the post is
 * Google's and not a stranger's, and is compared in constant time. Google retries a delivery
 * that does not get a 200, and its lead id is unique per account, so a retry never doubles a
 * lead. "Send test data" from Google's form builder is recorded but creates no contact.
 */
export async function POST(request: Request, { params }: Ctx) {
  const { key } = await params
  const db = supabaseAdmin()
  const config = await loadConfigByPublicKey(db, key).catch((err) => {
    console.error('[lead-capture/google] config lookup failed:', err instanceof Error ? err.message : err)
    return null
  })
  if (!config?.enabled) return NextResponse.json({ ok: false, error: 'not_found' }, { status: 404 })

  if (!checkRateLimit(`lead-capture-google:${key}`, { limit: 300, windowMs: 60_000 }).success) {
    return NextResponse.json({ ok: false, error: 'rate_limited' }, { status: 429 })
  }

  const body = await readLeadBody(request)
  if (!body.ok) return NextResponse.json({ ok: false, error: body.reason }, { status: body.reason === 'too_large' ? 413 : 400 })

  const parsed = parseGoogleLead(body.value)
  if (!parsed.ok) return NextResponse.json({ ok: false, error: 'invalid' }, { status: 400 })
  if (!secretsMatch(config.googleKey, parsed.googleKey)) return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })

  try {
    await ingestLead(
      {
        db,
        accountId: config.accountId,
        defaultCountryCode: config.defaultCountryCode,
        onNewContact: (contactId) => runAutomationsForTrigger({ accountId: config.accountId, triggerType: 'new_contact_created', contactId }),
        onLead: async (contactId, service) => {
          await sendFirstTouch(buildFirstTouchDeps(db), { accountId: config.accountId, contactId, source: 'google_lead_form', service })
        },
      },
      parsed.lead,
    )
  } catch (err) {
    console.error('[lead-capture/google] lead failed:', err instanceof Error ? err.message : err)
    // Not a 200: Google will retry, and the lead id keeps a successful earlier attempt from doubling.
    return NextResponse.json({ ok: false, error: 'server_error' }, { status: 500 })
  }
  return NextResponse.json({ ok: true })
}
