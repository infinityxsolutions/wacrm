import crypto from 'node:crypto'
import { parseAppSecrets } from '@/lib/whatsapp/webhook-signature'

/**
 * Verify Instagram's `X-Hub-Signature-256` (HMAC-SHA256 of the raw body).
 * Meta signs with the Instagram app secret or the parent Meta app secret
 * depending on setup, so any configured secret may match. Fails closed when
 * none is configured.
 */
export function verifyInstagramSignature(
  rawBody: string,
  header: string | null,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const secrets = [...parseAppSecrets(env.INSTAGRAM_APP_SECRET), ...parseAppSecrets(env.META_APP_SECRET)]
  if (secrets.length === 0 || !header?.startsWith('sha256=')) return false
  const given = Buffer.from(header)
  let ok = false
  for (const secret of secrets) {
    const expected = Buffer.from('sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex'))
    if (expected.length === given.length && crypto.timingSafeEqual(expected, given)) ok = true
  }
  return ok
}

/** Constant-time check of the webhook subscription verify token. */
export function verifyTokenMatches(expected: string | undefined, presented: string | null): boolean {
  if (!expected || !presented) return false
  const a = crypto.createHash('sha256').update(expected).digest()
  const b = crypto.createHash('sha256').update(presented).digest()
  return crypto.timingSafeEqual(a, b)
}
