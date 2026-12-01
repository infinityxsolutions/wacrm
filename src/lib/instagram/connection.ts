import type { SupabaseClient } from '@supabase/supabase-js'

export { publicBaseUrl } from '@/lib/email/base-url'

/** Columns members may read: everything except the token. */
export const CONNECTION_PUBLIC_COLUMNS =
  'id, account_id, ig_user_id, username, profile_picture_url, token_expires_at, status, created_at'

export interface PublicConnection {
  id: string
  account_id: string
  ig_user_id: string
  username: string
  profile_picture_url: string | null
  token_expires_at: string | null
  status: 'active' | 'expired' | 'disconnected'
  created_at: string
}

export async function getPublicConnection(db: SupabaseClient, accountId: string): Promise<PublicConnection | null> {
  const { data, error } = await db
    .from('instagram_connections')
    .select(CONNECTION_PUBLIC_COLUMNS)
    .eq('account_id', accountId)
    .maybeSingle()
  if (error) throw error
  return (data as PublicConnection | null) ?? null
}

export interface ConnectionWithToken {
  id: string
  account_id: string
  ig_user_id: string
  status: string
  access_token_enc: string
  token_expires_at: string | null
}

/** Service-role read of a connection including its encrypted token. Callers must have checked the user's role. */
export async function getConnectionWithToken(service: SupabaseClient, accountId: string): Promise<ConnectionWithToken | null> {
  const { data, error } = await service
    .from('instagram_connections')
    .select('id, account_id, ig_user_id, status, access_token_enc, token_expires_at')
    .eq('account_id', accountId)
    .maybeSingle()
  if (error) throw error
  return (data as ConnectionWithToken | null) ?? null
}

export function instagramRedirectUri(request: Request, env: Record<string, string | undefined> = process.env): string {
  const explicit = env.INSTAGRAM_REDIRECT_URI?.trim()
  if (explicit) return explicit
  // Imported lazily-free: base URL logic lives with the email module.
  const base = env.NEXT_PUBLIC_SITE_URL?.trim()
  const origin = base ? base.replace(/\/+$/, '') : new URL(request.url).origin
  return `${origin}/api/instagram/callback`
}
