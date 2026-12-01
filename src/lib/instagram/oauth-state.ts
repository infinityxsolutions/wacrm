import crypto from 'node:crypto'

// Signed, short-lived OAuth `state`. It ties the Instagram redirect back to
// the exact business and user that started the connection, so a forged or
// replayed callback cannot attach an Instagram account to someone else's
// business (the classic "login CSRF" on OAuth callbacks).

const TTL_MS = 10 * 60 * 1000

export interface OAuthState {
  accountId: string
  userId: string
}

const b64 = (s: string) => Buffer.from(s).toString('base64url')

function sign(payload: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(payload).digest('base64url')
}

export function createOAuthState(s: OAuthState, secret: string, now: number = Date.now()): string {
  const payload = b64(JSON.stringify({ a: s.accountId, u: s.userId, e: now + TTL_MS, n: crypto.randomBytes(8).toString('hex') }))
  return `${payload}.${sign(payload, secret)}`
}

export function verifyOAuthState(token: string | null | undefined, secret: string, now: number = Date.now()): OAuthState | null {
  if (!token || !secret) return null
  const [payload, sig, extra] = token.split('.')
  if (!payload || !sig || extra !== undefined) return null
  const expected = Buffer.from(sign(payload, secret))
  const given = Buffer.from(sig)
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null
  try {
    const d = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { a?: unknown; u?: unknown; e?: unknown }
    if (typeof d.a !== 'string' || typeof d.u !== 'string' || typeof d.e !== 'number' || d.e < now) return null
    return { accountId: d.a, userId: d.u }
  } catch {
    return null
  }
}
