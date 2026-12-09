import { HttpInstagram } from './instagram.client'
import { NoopInstagram } from './noop.instagram'
import type { InstagramApi } from './instagram.types'

export * from './instagram.types'

/** Real client when INSTAGRAM_APP_ID and INSTAGRAM_APP_SECRET are set, else a no-op. */
export function createInstagram(
  env: Record<string, string | undefined> = process.env,
  deps: { fetch?: typeof fetch } = {},
): InstagramApi {
  const id = env.INSTAGRAM_APP_ID?.trim()
  const secret = env.INSTAGRAM_APP_SECRET?.trim()
  if (!id || !secret) return new NoopInstagram()
  return new HttpInstagram(id, secret, deps.fetch, env.INSTAGRAM_ENABLE_PUBLISH?.trim() === 'true')
}
