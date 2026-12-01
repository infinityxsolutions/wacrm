import type { SupabaseClient } from '@supabase/supabase-js'
import type { InstagramApi } from './instagram.types'

export interface ConnectionTokenRow {
  id: string
  access_token_enc: string
  token_expires_at: string | null
}

const REFRESH_WINDOW_MS = 7 * 24 * 60 * 60 * 1000

/**
 * Decrypt a connection's token, refreshing it first when it expires within 7
 * days (Instagram tokens last 60 days). Refresh failures are logged and the
 * current token is used, so a hiccup never blocks a reply.
 */
export async function getAccessToken(
  db: SupabaseClient,
  api: InstagramApi,
  conn: ConnectionTokenRow,
  crypto: { encrypt: (s: string) => string; decrypt: (s: string) => string },
  now: Date = new Date(),
): Promise<string> {
  const token = crypto.decrypt(conn.access_token_enc)
  const expiresAt = conn.token_expires_at ? new Date(conn.token_expires_at).getTime() : null
  if (expiresAt === null || expiresAt - now.getTime() > REFRESH_WINDOW_MS || expiresAt < now.getTime()) return token
  try {
    const grant = await api.refreshToken(token)
    const { error } = await db
      .from('instagram_connections')
      .update({
        access_token_enc: crypto.encrypt(grant.accessToken),
        token_expires_at: new Date(now.getTime() + grant.expiresIn * 1000).toISOString(),
      })
      .eq('id', conn.id)
    if (error) console.error('[instagram] could not save the refreshed token:', error.message)
    return grant.accessToken
  } catch (err) {
    console.error('[instagram] token refresh failed:', err instanceof Error ? err.message : err)
    return token
  }
}
