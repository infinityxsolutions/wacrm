import type { PostTarget } from './post-input'

/** Why one network did not publish. Pure, so the page can use it too. */
export type TargetFailure = 'token_invalid' | 'permission' | 'not_ready' | 'other' | 'not_connected' | 'missed'

export interface TargetResult {
  target: PostTarget
  ok: boolean
  failure?: TargetFailure
}

/** Compact, translatable form of the failures: "instagram:permission|facebook:other". */
export function encodeFailures(results: TargetResult[]): string | null {
  const failed = results.filter((r) => !r.ok)
  return failed.length ? failed.map((r) => `${r.target}:${r.failure ?? 'other'}`).join('|') : null
}

export function parseFailures(error: string | null): { target: PostTarget; failure: TargetFailure }[] {
  if (!error) return []
  const out: { target: PostTarget; failure: TargetFailure }[] = []
  for (const part of error.split('|')) {
    const [target, failure] = part.split(':')
    if ((target === 'instagram' || target === 'facebook') && failure) out.push({ target, failure: failure as TargetFailure })
  }
  return out
}
