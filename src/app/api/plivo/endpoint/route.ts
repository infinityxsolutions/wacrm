import { NextResponse } from 'next/server'
import { ForbiddenError, UnauthorizedError, requireRole, toErrorResponse } from '@/lib/auth/account'
import { loadDecryptedPlivoConfig, supabaseAdmin } from '@/lib/plivo/config'
import { createEndpoint, deleteEndpoint, PlivoApiError } from '@/lib/plivo/client'
import { encrypt, decrypt } from '@/lib/whatsapp/encryption'

/**
 * Lets an agent register their browser as a Plivo SIP Endpoint ("connect
 * your browser" in Settings → Voice calling), so inbound WhatsApp (and,
 * later, PSTN) calls can ring there before falling back to the AI. One
 * Endpoint per (account, user) — see 086_plivo_endpoints.sql.
 *
 * The password is decrypted and returned here on purpose: the Plivo Web
 * SDK (src/components/calls/softphone.tsx) needs username+password in
 * the browser to register, same as any SIP softphone. It's never stored
 * client-side beyond the live session (the softphone keeps it only in
 * memory, re-fetching on reload) and only ever reaches the one agent
 * who owns this Endpoint, over their own authenticated request.
 */
export async function POST() {
  try {
    const { accountId, userId } = await requireRole('agent')
    const config = await loadDecryptedPlivoConfig(accountId)
    if (!config) {
      return NextResponse.json(
        { error: 'Set up Plivo for this account first in Settings → Voice calling.' },
        { status: 400 },
      )
    }

    const db = supabaseAdmin()
    const { data: existing } = await db
      .from('plivo_endpoints')
      .select('id, endpoint_username, endpoint_password_encrypted, is_active')
      .eq('account_id', accountId)
      .eq('user_id', userId)
      .maybeSingle()
    if (existing?.is_active) {
      return NextResponse.json({
        username: existing.endpoint_username,
        password: decrypt(existing.endpoint_password_encrypted),
      })
    }

    // Must be globally unique across the whole Plivo account (not just
    // this CRM account), so a short random suffix rather than the
    // agent's own name/id alone.
    const username = `agent_${accountId.slice(0, 8)}_${userId.slice(0, 8)}_${Math.random().toString(36).slice(2, 8)}`

    const created = await createEndpoint(config.authId, config.authToken, {
      username,
      alias: `wacrm agent ${userId.slice(0, 8)}`,
    })

    const { error: upsertError } = await db.from('plivo_endpoints').upsert(
      {
        account_id: accountId,
        user_id: userId,
        plivo_endpoint_id: created.endpointId,
        endpoint_username: username,
        endpoint_password_encrypted: encrypt(created.password),
        is_active: true,
      },
      { onConflict: 'account_id,user_id' },
    )
    if (upsertError) throw upsertError

    return NextResponse.json({ username, password: created.password })
  } catch (err) {
    if (err instanceof UnauthorizedError || err instanceof ForbiddenError) return toErrorResponse(err)
    const message = err instanceof PlivoApiError ? `Plivo couldn't create the endpoint: ${err.message}` : 'Failed to connect your browser'
    console.error('[plivo/endpoint POST]', err)
    return NextResponse.json({ error: message }, { status: 502 })
  }
}

/** Disconnects the signed-in agent's own softphone (e.g. switching devices, or turning it off at end of shift). */
export async function DELETE() {
  try {
    const { accountId, userId } = await requireRole('agent')
    const config = await loadDecryptedPlivoConfig(accountId)
    const db = supabaseAdmin()
    const { data: existing } = await db
      .from('plivo_endpoints')
      .select('id, plivo_endpoint_id')
      .eq('account_id', accountId)
      .eq('user_id', userId)
      .maybeSingle()
    if (!existing) return NextResponse.json({ ok: true })

    if (config) {
      await deleteEndpoint(config.authId, config.authToken, existing.plivo_endpoint_id).catch((err) =>
        // Plivo-side cleanup is best-effort — an orphaned Endpoint on
        // their end costs nothing and doesn't block us marking it
        // inactive locally so calls stop being dialed to it.
        console.error('[plivo/endpoint DELETE] Plivo-side delete failed', err),
      )
    }
    await db.from('plivo_endpoints').update({ is_active: false }).eq('id', existing.id)
    return NextResponse.json({ ok: true })
  } catch (err) {
    if (err instanceof UnauthorizedError || err instanceof ForbiddenError) return toErrorResponse(err)
    console.error('[plivo/endpoint DELETE]', err)
    return NextResponse.json({ error: 'Failed to disconnect your browser' }, { status: 500 })
  }
}
