import {
  InstagramAuthError,
  type IgMedia,
  type IgProfile,
  type IgSendResult,
  type IgTokenGrant,
  type InstagramApi,
} from './instagram.types'

const GRAPH = 'https://graph.instagram.com/v24.0'
const SCOPES = ['instagram_business_basic', 'instagram_business_manage_messages', 'instagram_business_manage_comments']
/** Needed only to publish photo posts. Requested only when INSTAGRAM_ENABLE_PUBLISH=true, so a Meta app that has not enabled it keeps connecting. */
const PUBLISH_SCOPE = 'instagram_business_content_publish'

export function instagramScopes(publish: boolean): string {
  return (publish ? [...SCOPES, PUBLISH_SCOPE] : SCOPES).join(',')
}

interface GraphError {
  error?: { message?: string; code?: number; error_subcode?: number }
}

/** Error code 190 = invalid/expired token; 10 with subcode 2534022 = outside the 24-hour reply window. */
export function classifyFailure(err: GraphError['error']): IgSendResult['failure'] {
  if (!err) return 'other'
  if (err.code === 190) return 'token_invalid'
  if (err.code === 10 || err.error_subcode === 2534022 || err.error_subcode === 2018278) return 'window_closed'
  return 'other'
}

export class HttpInstagram implements InstagramApi {
  readonly enabled = true

  constructor(
    private readonly appId: string,
    private readonly appSecret: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly publish = false,
  ) {}

  authorizeUrl(state: string, redirectUri: string): string {
    const q = new URLSearchParams({
      enable_fb_login: '0',
      force_authentication: '1',
      client_id: this.appId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: instagramScopes(this.publish),
      state,
    })
    return `https://www.instagram.com/oauth/authorize?${q}`
  }

  async exchangeCode(code: string, redirectUri: string): Promise<IgTokenGrant> {
    const res = await this.fetchImpl('https://api.instagram.com/oauth/access_token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.appId,
        client_secret: this.appSecret,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
        code,
      }),
      signal: AbortSignal.timeout(15000),
    })
    const short = (await res.json().catch(() => ({}))) as { access_token?: string; error_message?: string }
    if (!res.ok || !short.access_token) {
      throw new InstagramAuthError(short.error_message ?? `Instagram token exchange failed (${res.status})`)
    }

    const longRes = await this.fetchImpl(
      `${GRAPH.replace('/v24.0', '')}/access_token?${new URLSearchParams({
        grant_type: 'ig_exchange_token',
        client_secret: this.appSecret,
        access_token: short.access_token,
      })}`,
      { signal: AbortSignal.timeout(15000) },
    )
    const long = (await longRes.json().catch(() => ({}))) as { access_token?: string; expires_in?: number }
    if (!longRes.ok || !long.access_token) {
      // A short-lived token still works for about an hour; better than failing the connect.
      return { accessToken: short.access_token, expiresIn: 3600 }
    }
    return { accessToken: long.access_token, expiresIn: long.expires_in ?? 5_184_000 }
  }

  async refreshToken(token: string): Promise<IgTokenGrant> {
    const res = await this.fetchImpl(
      `${GRAPH.replace('/v24.0', '')}/refresh_access_token?${new URLSearchParams({
        grant_type: 'ig_refresh_token',
        access_token: token,
      })}`,
      { signal: AbortSignal.timeout(15000) },
    )
    const data = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number } & GraphError
    if (!res.ok || !data.access_token) {
      throw new InstagramAuthError(data.error?.message ?? `Instagram token refresh failed (${res.status})`)
    }
    return { accessToken: data.access_token, expiresIn: data.expires_in ?? 5_184_000 }
  }

  async getProfile(token: string): Promise<IgProfile> {
    const res = await this.fetchImpl(
      `${GRAPH}/me?${new URLSearchParams({ fields: 'user_id,username,profile_picture_url', access_token: token })}`,
      { signal: AbortSignal.timeout(15000) },
    )
    const d = (await res.json().catch(() => ({}))) as {
      user_id?: string | number
      id?: string | number
      username?: string
      profile_picture_url?: string
    } & GraphError
    const id = d.user_id ?? d.id
    if (!res.ok || id === undefined || !d.username) {
      throw new InstagramAuthError(d.error?.message ?? `Could not read the Instagram profile (${res.status})`)
    }
    return { ig_user_id: String(id), username: d.username, profile_picture_url: d.profile_picture_url ?? null }
  }

  async subscribeWebhooks(token: string): Promise<boolean> {
    try {
      const res = await this.fetchImpl(
        `${GRAPH}/me/subscribed_apps?${new URLSearchParams({ subscribed_fields: 'comments,messages,messaging_postbacks', access_token: token })}`,
        { method: 'POST', signal: AbortSignal.timeout(15000) },
      )
      const d = (await res.json().catch(() => ({}))) as { success?: boolean }
      return res.ok && d.success === true
    } catch {
      return false
    }
  }

  private async post(path: string, token: string, body: unknown): Promise<IgSendResult> {
    try {
      const res = await this.fetchImpl(`${GRAPH}/${path}?${new URLSearchParams({ access_token: token })}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      })
      const d = (await res.json().catch(() => ({}))) as { id?: string; message_id?: string } & GraphError
      if (!res.ok || d.error) {
        return { ok: false, failure: classifyFailure(d.error), error: d.error?.message ?? `HTTP ${res.status}` }
      }
      const id = d.message_id ?? d.id
      return id ? { ok: true, id } : { ok: true }
    } catch (err) {
      return { ok: false, failure: 'other', error: err instanceof Error ? err.message : 'Network error' }
    }
  }

  sendDm(token: string, recipient: { id: string } | { commentId: string }, text: string): Promise<IgSendResult> {
    const to = 'id' in recipient ? { id: recipient.id } : { comment_id: recipient.commentId }
    return this.post('me/messages', token, { recipient: to, message: { text } })
  }

  replyToComment(token: string, commentId: string, text: string): Promise<IgSendResult> {
    return this.post(`${encodeURIComponent(commentId)}/replies`, token, { message: text })
  }

  async setIceBreakers(token: string, items: { question: string; payload: string }[]): Promise<boolean> {
    const r = await this.post('me/messenger_profile', token, { platform: 'instagram', ice_breakers: items.slice(0, 4) })
    return r.ok
  }

  async getUsername(token: string, igScopedId: string): Promise<string | null> {
    try {
      const res = await this.fetchImpl(
        `${GRAPH}/${encodeURIComponent(igScopedId)}?${new URLSearchParams({ fields: 'username', access_token: token })}`,
        { signal: AbortSignal.timeout(8000) },
      )
      const d = (await res.json().catch(() => ({}))) as { username?: string }
      return res.ok && d.username ? d.username : null
    } catch {
      return null
    }
  }

  async getFollowStatus(token: string, igScopedId: string): Promise<boolean | null> {
    try {
      const res = await this.fetchImpl(
        `${GRAPH}/${encodeURIComponent(igScopedId)}?${new URLSearchParams({ fields: 'is_user_follow_business', access_token: token })}`,
        { signal: AbortSignal.timeout(8000) },
      )
      const d = (await res.json().catch(() => ({}))) as { is_user_follow_business?: unknown }
      return res.ok && typeof d.is_user_follow_business === 'boolean' ? d.is_user_follow_business : null
    } catch {
      return null
    }
  }

  async listMedia(token: string): Promise<IgMedia[]> {
    const res = await this.fetchImpl(
      `${GRAPH}/me/media?${new URLSearchParams({
        fields: 'id,caption,media_type,permalink,thumbnail_url,media_url',
        limit: '24',
        access_token: token,
      })}`,
      { signal: AbortSignal.timeout(15000) },
    )
    const d = (await res.json().catch(() => ({}))) as {
      data?: { id: string; caption?: string; media_type?: string; permalink?: string; thumbnail_url?: string; media_url?: string }[]
    } & GraphError
    if (!res.ok) throw new InstagramAuthError(d.error?.message ?? `Could not load posts (${res.status})`)
    return (d.data ?? []).map((m) => ({
      id: m.id,
      caption: m.caption ?? null,
      media_type: m.media_type ?? 'IMAGE',
      permalink: m.permalink ?? null,
      thumbnail_url: m.thumbnail_url ?? m.media_url ?? null,
    }))
  }
}
