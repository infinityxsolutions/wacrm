import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// The platform console is for the platform owner only. Every route under /api/platform must check
// that itself, so a client in a sub-account (or anyone else) can never reach it. `me` is the one
// exception: it only reports whether the caller is an admin, and says no to everyone else.
const ROOT = path.join(process.cwd(), 'src', 'app', 'api', 'platform')
const OPEN = new Set([path.join(ROOT, 'me', 'route.ts')])

function routes(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) return routes(full)
    return e.name === 'route.ts' ? [full] : []
  })
}

describe('platform API routes', () => {
  const files = routes(ROOT)

  it('finds the routes', () => {
    expect(files.length).toBeGreaterThanOrEqual(6)
  })

  it.each(files.map((f) => [path.relative(process.cwd(), f), f]))('%s is platform-admin only', (_name, file) => {
    const source = fs.readFileSync(file as string, 'utf8')
    if (OPEN.has(file as string)) {
      expect(source).toContain('isPlatformAdminEmail')
      return
    }
    // Every exported handler starts with the guard.
    const handlers = [...source.matchAll(/export async function (GET|POST|PATCH|PUT|DELETE)\b[^{]*\{([\s\S]*?)\n\}/g)]
    expect(handlers.length).toBeGreaterThan(0)
    for (const [, verb, body] of handlers) {
      expect(body, `${verb} must call requirePlatformAdmin`).toMatch(/requirePlatformAdmin\(\)/)
    }
  })
})
