import { readCappedBody } from '@/lib/whatsapp/webhook-body'
import { originAllowed } from './input'

export const MAX_CAPTURE_BODY_BYTES = 32 * 1024

export type BodyResult = { ok: true; value: unknown } | { ok: false; reason: 'too_large' | 'invalid' }

/**
 * Reads a lead post. Accepts JSON (including text/plain, which a browser can send without a
 * preflight) and URL-encoded forms. Anything else, or a body over 32 KB, is refused.
 */
export async function readLeadBody(request: Request): Promise<BodyResult> {
  const raw = await readCappedBody(request, MAX_CAPTURE_BODY_BYTES)
  if (raw === null) return { ok: false, reason: 'too_large' }
  const type = (request.headers.get('content-type') ?? '').toLowerCase()
  try {
    if (type.includes('application/x-www-form-urlencoded')) {
      const out: Record<string, string> = {}
      for (const [k, v] of new URLSearchParams(raw)) if (!(k in out)) out[k] = v
      return { ok: true, value: out }
    }
    return { ok: true, value: JSON.parse(raw) as unknown }
  } catch {
    return { ok: false, reason: 'invalid' }
  }
}

/**
 * CORS headers for a browser post from a business's own website. Requests with no Origin
 * (servers, Zapier, Google) need none. With no allowed origins listed any site may post; with
 * some listed, only those. The key in the URL is public, so this keeps casual misuse out and
 * is not a security boundary: anyone can send a request that names any Origin.
 */
export function corsFor(origin: string | null, allowed: readonly string[]): { ok: boolean; headers: Record<string, string> } {
  if (origin === null) return { ok: true, headers: {} }
  if (!originAllowed(origin, allowed)) return { ok: false, headers: {} }
  return {
    ok: true,
    headers: {
      'Access-Control-Allow-Origin': allowed.length === 0 ? '*' : origin,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    },
  }
}
