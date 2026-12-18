export interface IgSendResult {
  ok: boolean
  id?: string
  /** Stable classification so callers can react (e.g. mark a token expired). */
  failure?: 'token_invalid' | 'window_closed' | 'other'
  error?: string
}

export interface IgProfile {
  ig_user_id: string
  username: string
  profile_picture_url: string | null
}

export interface IgMedia {
  id: string
  caption: string | null
  media_type: string
  permalink: string | null
  thumbnail_url: string | null
}

export interface IgTokenGrant {
  accessToken: string
  /** Seconds until the token expires. */
  expiresIn: number
}

/** The slice of the Instagram API (Instagram Login) that GrowthXAi uses. */
export interface InstagramApi {
  /** True when the Instagram app id and secret are configured. */
  readonly enabled: boolean
  authorizeUrl(state: string, redirectUri: string): string
  /** Exchange the OAuth code for a short-lived token, then a 60-day token. */
  exchangeCode(code: string, redirectUri: string): Promise<IgTokenGrant>
  refreshToken(token: string): Promise<IgTokenGrant>
  getProfile(token: string): Promise<IgProfile>
  /** Subscribe this account's comments and messages to our webhook. */
  subscribeWebhooks(token: string): Promise<boolean>
  /** Send a text DM. `recipient` is a user id, or a comment id for a private reply. */
  sendDm(token: string, recipient: { id: string } | { commentId: string }, text: string): Promise<IgSendResult>
  replyToComment(token: string, commentId: string, text: string): Promise<IgSendResult>
  /** Replace the account's ice-breaker buttons (up to 4). An empty list clears them. */
  setIceBreakers(token: string, items: { question: string; payload: string }[]): Promise<boolean>
  getUsername(token: string, igScopedId: string): Promise<string | null>
  /** Does this person follow the business? null when Instagram does not say (callers then do not gate). */
  getFollowStatus(token: string, igScopedId: string): Promise<boolean | null>
  listMedia(token: string): Promise<IgMedia[]>
}

export class InstagramNotConfiguredError extends Error {
  constructor() {
    super('Instagram is not configured')
    this.name = 'InstagramNotConfiguredError'
  }
}

export class InstagramAuthError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InstagramAuthError'
  }
}
