import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Every place the AI acts on its own must ask the pause switch first. If you add a new autonomous
// sender (a new channel, a new follow-up runner), add its file here and call isAiPaused before it
// sends. This test fails when a listed file stops doing so, so the switch cannot quietly stop working.
const SENDERS: { file: string; why: string }[] = [
  { file: 'src/lib/ai/auto-reply.ts', why: 'WhatsApp AI replies' },
  { file: 'src/lib/instagram/processor.ts', why: 'Instagram AI replies' },
  { file: 'src/lib/first-touch/first-touch.ts', why: 'instant first message to a new lead' },
  { file: 'src/lib/callbacks/queue.ts', why: 'call-back notice and call' },
  { file: 'src/app/api/nurture/cron/route.ts', why: 'follow-ups' },
  { file: 'src/app/api/plivo/webhook/route.ts', why: 'AI voice calls' },
  { file: 'src/lib/facebook-messenger/inbound.ts', why: 'Messenger AI replies (both Page webhook routes call it)' },
  { file: 'src/lib/facebook-comments/process.ts', why: 'public AI replies to Facebook comments' },
  { file: 'src/lib/appointments/aftercare.ts', why: 'after-visit check-ins, review requests and recalls' },
  { file: 'src/lib/social/schedule.ts', why: 'scheduled Instagram and Facebook posts that are published on a timer' },
]

describe('the AI pause switch covers every autonomous sender', () => {
  for (const { file, why } of SENDERS) {
    it(`${file} (${why}) checks isAiPaused`, () => {
      const source = readFileSync(join(process.cwd(), file), 'utf8')
      expect(source).toMatch(/import\s*\{[^}]*\bisAiPaused\b[^}]*\}\s*from\s*'@\/lib\/ai-controls\/controls'/)
      expect(source).toMatch(/\bisAiPaused\(/)
    })
  }
})
