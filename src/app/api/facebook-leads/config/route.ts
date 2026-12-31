import { NextResponse } from 'next/server'
import { ForbiddenError, UnauthorizedError, requireRole, toErrorResponse } from '@/lib/auth/account'
import { decrypt, encrypt } from '@/lib/whatsapp/encryption'
import {
  canReadAds,
  GraphApiError,
  pageWebhookFields,
  resolvePageAccessToken,
  subscribePageWebhooks,
  verifyPageAccessToken,
} from '@/lib/facebook-leads/graph'
import { supabaseAdmin } from '@/lib/facebook-leads/config'
import { retryCampaigns } from '@/lib/leads/campaigns'

const BASE_COLUMNS = 'page_id, is_active, messenger_enabled, messenger_ai_enabled, comments_ai_enabled'
const PUBLIC_COLUMNS = `${BASE_COLUMNS}, last_synced_at, last_sync_error`

/**
 * This account's settings row. Falls back to the columns before 118, so the
 * page keeps working in the minutes between a deploy and its database update.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function loadConfigRow(db: any, accountId: string): Promise<{ data: any; error: any }> {
  const first = await db.from('facebook_leads_config').select(PUBLIC_COLUMNS).eq('account_id', accountId).maybeSingle()
  if (first.error?.code !== '42703') return first
  return db.from('facebook_leads_config').select(BASE_COLUMNS).eq('account_id', accountId).maybeSingle()
}

interface Delivery {
  lastLeadAt: string | null
  failedLeads: number
}

function toPublicShape(
  row: {
    page_id: string
    is_active: boolean
    messenger_enabled?: boolean
    messenger_ai_enabled?: boolean
    comments_ai_enabled?: boolean
    last_synced_at?: string | null
    last_sync_error?: string | null
  },
  delivery: Delivery = { lastLeadAt: null, failedLeads: 0 },
) {
  return {
    lastSyncedAt: row.last_synced_at ?? null,
    lastSyncError: row.last_sync_error ?? null,
    lastLeadAt: delivery.lastLeadAt,
    failedLeads: delivery.failedLeads,
    pageId: row.page_id,
    isActive: row.is_active,
    messengerEnabled: row.messenger_enabled ?? false,
    messengerAiEnabled: row.messenger_ai_enabled ?? false,
    commentsAiEnabled: row.comments_ai_enabled ?? false,
    webhookUrl: `${process.env.NEXT_PUBLIC_SITE_URL}/api/facebook-leads/webhook`,
    messengerWebhookUrl: `${process.env.NEXT_PUBLIC_SITE_URL}/api/facebook-messenger/webhook`,
  }
}

/** When the newest lead arrived, and how many are saved without their details (fetch failed). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function loadDelivery(db: any, accountId: string): Promise<Delivery> {
  const [{ data: newest }, { count }] = await Promise.all([
    db
      .from('facebook_leads')
      .select('created_at')
      .eq('account_id', accountId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    db
      .from('facebook_leads')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId)
      .not('fetch_error', 'is', null),
  ])
  return { lastLeadAt: (newest as { created_at?: string } | null)?.created_at ?? null, failedLeads: count ?? 0 }
}

export async function GET() {
  try {
    const { accountId } = await requireRole('viewer')
    const db = supabaseAdmin()
    const { data, error } = await loadConfigRow(db, accountId)
    if (error) throw error
    if (!data) return NextResponse.json({ config: null })
    const delivery = await loadDelivery(db, accountId).catch(() => undefined)
    return NextResponse.json({ config: toPublicShape(data, delivery) })
  } catch (err) {
    if (err instanceof UnauthorizedError || err instanceof ForbiddenError) return toErrorResponse(err)
    console.error('[facebook-leads/config GET]', err)
    return NextResponse.json({ error: 'Failed to load configuration' }, { status: 500 })
  }
}

export async function POST(req: Request) {
  try {
    const { accountId } = await requireRole('admin')
    const body = await req.json()
    const pageId = typeof body.pageId === 'string' ? body.pageId.trim() : ''
    const pageAccessToken = typeof body.pageAccessToken === 'string' ? body.pageAccessToken.trim() : ''
    const messengerEnabled = Boolean(body.messengerEnabled)
    const messengerAiEnabled = Boolean(body.messengerAiEnabled)
    const commentsAiEnabled = Boolean(body.commentsAiEnabled)

    if (!pageId || !/^\d+$/.test(pageId)) {
      return NextResponse.json({ error: 'Enter a valid Facebook Page ID (numeric)' }, { status: 400 })
    }

    const db = supabaseAdmin()

    // One Page belongs to one workspace: Meta sends each lead once, to one
    // callback, so a second workspace on the same Page would split or lose leads.
    const { data: samePage, error: samePageErr } = await db
      .from('facebook_leads_config')
      .select('account_id')
      .eq('page_id', pageId)
      .eq('is_active', true)
    if (samePageErr) throw samePageErr
    if (((samePage ?? []) as { account_id: string }[]).some((r) => r.account_id !== accountId)) {
      return NextResponse.json(
        { error: 'This Facebook Page is already connected to another GrowthXAi workspace. Disconnect it there first, so its leads go to one place.' },
        { status: 409 },
      )
    }

    let tokenEncrypted: string
    let tokenPlain: string | null = pageAccessToken || null
    if (pageAccessToken) {
      try {
        await verifyPageAccessToken(pageId, pageAccessToken)
      } catch (err) {
        const message =
          err instanceof GraphApiError
            ? `Meta rejected this Page Access Token: ${err.message}`
            : 'Could not reach Meta to verify this token'
        return NextResponse.json({ error: message }, { status: 400 })
      }
      // Store the Page's own token even if a system-user token was pasted.
      const pageToken = (await resolvePageAccessToken(pageId, pageAccessToken)) ?? pageAccessToken
      tokenPlain = pageToken
      tokenEncrypted = encrypt(pageToken)
    } else {
      const { data: existing } = await db
        .from('facebook_leads_config')
        .select('page_access_token_encrypted')
        .eq('account_id', accountId)
        .maybeSingle()
      if (!existing) {
        return NextResponse.json({ error: 'Page Access Token is required' }, { status: 400 })
      }
      tokenEncrypted = existing.page_access_token_encrypted
      try {
        tokenPlain = decrypt(tokenEncrypted)
      } catch {
        tokenPlain = null
      }
      // An older save may hold a system-user token: upgrade it to the Page token.
      if (tokenPlain) {
        const pageToken = await resolvePageAccessToken(pageId, tokenPlain)
        if (pageToken && pageToken !== tokenPlain) {
          tokenPlain = pageToken
          tokenEncrypted = encrypt(pageToken)
        }
      }
    }

    const { error } = await db.from('facebook_leads_config').upsert(
      {
        account_id: accountId,
        page_id: pageId,
        page_access_token_encrypted: tokenEncrypted,
        messenger_enabled: messengerEnabled,
        messenger_ai_enabled: messengerAiEnabled,
        comments_ai_enabled: commentsAiEnabled,
      },
      { onConflict: 'account_id' },
    )
    if (error) throw error

    // Keep the pasted token too: the Page token stored above is not told which campaign a lead
    // came from. Saved on its own, so a failure here never loses the connection.
    let campaignAccess: boolean | undefined
    if (pageAccessToken) {
      campaignAccess = await canReadAds(pageAccessToken)
      const { error: adsError } = await db
        .from('facebook_leads_config')
        .update({ ads_token_encrypted: encrypt(pageAccessToken) })
        .eq('account_id', accountId)
      if (adsError) {
        campaignAccess = false
        console.error('[facebook-leads/config POST] saving the ads token failed:', adsError.message)
      } else {
        await retryCampaigns(db, accountId)
      }
    }

    // Subscribe the app to this Page's webhooks so leads, messages and
    // comments actually arrive. The settings are saved either way; the
    // result is shown to the user.
    const fields = pageWebhookFields({ messengerEnabled, commentsAiEnabled })
    const subscription = tokenPlain
      ? await subscribePageWebhooks(pageId, tokenPlain, fields)
      : { ok: false as const, fields, error: 'The saved token could not be read; paste the token again' }
    if (!subscription.ok) console.error('[facebook-leads/config POST] page subscription failed:', subscription.error)

    const { data } = await loadConfigRow(db, accountId)
    const delivery = await loadDelivery(db, accountId).catch(() => undefined)
    return NextResponse.json({ config: toPublicShape(data, delivery), subscription, campaignAccess })
  } catch (err) {
    if (err instanceof UnauthorizedError || err instanceof ForbiddenError) return toErrorResponse(err)
    console.error('[facebook-leads/config POST]', err)
    return NextResponse.json({ error: 'Failed to save configuration' }, { status: 500 })
  }
}
