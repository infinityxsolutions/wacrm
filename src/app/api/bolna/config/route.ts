import { NextResponse } from 'next/server'
import { ForbiddenError, UnauthorizedError, requireRole, toErrorResponse } from '@/lib/auth/account'
import { encrypt } from '@/lib/whatsapp/encryption'
import { verifyBolnaApiKey, BolnaApiError } from '@/lib/bolna/client'
import { supabaseAdmin } from '@/lib/bolna/config'

/** Never return the decrypted API key to the browser — mirrors plivo/config's handling of auth_token. */
function toPublicShape(row: { is_active: boolean }) {
  return { isActive: row.is_active }
}

export async function GET() {
  try {
    const { accountId } = await requireRole('viewer')
    const db = supabaseAdmin()
    const { data, error } = await db
      .from('bolna_config')
      .select('is_active')
      .eq('account_id', accountId)
      .maybeSingle()
    if (error) throw error
    if (!data) return NextResponse.json({ config: null })
    return NextResponse.json({ config: toPublicShape(data) })
  } catch (err) {
    if (err instanceof UnauthorizedError || err instanceof ForbiddenError) return toErrorResponse(err)
    console.error('[bolna/config GET]', err)
    return NextResponse.json({ error: 'Failed to load Bolna configuration' }, { status: 500 })
  }
}

export async function POST(req: Request) {
  try {
    const { accountId } = await requireRole('admin')
    const body = await req.json()
    const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''

    const db = supabaseAdmin()

    // Keep the existing (encrypted) key if the caller didn't supply a
    // new one — the settings form shows a masked placeholder, same UX
    // as PlivoConfig's auth token field.
    let apiKeyEncrypted: string
    if (apiKey) {
      try {
        await verifyBolnaApiKey(apiKey)
      } catch (err) {
        const message =
          err instanceof BolnaApiError
            ? `Bolna rejected this API key: ${err.message}`
            : 'Could not reach Bolna to verify this key'
        return NextResponse.json({ error: message }, { status: 400 })
      }
      apiKeyEncrypted = encrypt(apiKey)
    } else {
      const { data: existing } = await db
        .from('bolna_config')
        .select('api_key_encrypted')
        .eq('account_id', accountId)
        .maybeSingle()
      if (!existing) {
        return NextResponse.json({ error: 'API key is required' }, { status: 400 })
      }
      apiKeyEncrypted = existing.api_key_encrypted
    }

    const { error } = await db.from('bolna_config').upsert(
      { account_id: accountId, api_key_encrypted: apiKeyEncrypted, is_active: true },
      { onConflict: 'account_id' },
    )
    if (error) throw error

    const { data } = await db.from('bolna_config').select('is_active').eq('account_id', accountId).single()

    return NextResponse.json({ config: toPublicShape(data) })
  } catch (err) {
    if (err instanceof UnauthorizedError || err instanceof ForbiddenError) return toErrorResponse(err)
    console.error('[bolna/config POST]', err)
    return NextResponse.json({ error: 'Failed to save Bolna configuration' }, { status: 500 })
  }
}
