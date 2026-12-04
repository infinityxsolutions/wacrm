import { describe, it, expect } from 'vitest'
import { decideNurture, MAX_NUDGES } from './engine'

const HOUR = 3_600_000
const DAY = 24 * HOUR

describe('decideNurture', () => {
  it('never acts on an opted-out contact, no matter how silent', () => {
    const d = decideNurture({ stage: 'lead', channel: 'whatsapp', silenceMs: 30 * DAY, nudgesSent: 0, optedOut: true })
    expect(d.act).toBe(false)
    expect(d.reason).toMatch(/opt/i)
  })

         it('does not fire the first nudge before 24h silence', () => {
           const d = decideNurture({ stage: 'lead', channel: 'instagram', silenceMs: 10 * HOUR, nudgesSent: 0 })
           expect(d.act).toBe(false)
         })

         it('fires a soft check-in as the first nudge once a lead goes quiet 24h', () => {
           const d = decideNurture({ stage: 'lead', channel: 'instagram', silenceMs: 25 * HOUR, nudgesSent: 0 })
           expect(d).toMatchObject({ act: true, kind: 'soft_check_in' })
         })

         it('waits longer for a cold lead than for a lead before the first nudge', () => {
           const lead = decideNurture({ stage: 'lead', channel: 'instagram', silenceMs: 25 * HOUR, nudgesSent: 0 })
           const cold = decideNurture({ stage: 'cold', channel: 'instagram', silenceMs: 25 * HOUR, nudgesSent: 0 })
           expect(lead.act).toBe(true)
           expect(cold.act).toBe(false)
         })

         it('escalates toward an offer on later nudges for a lead', () => {
           const d = decideNurture({ stage: 'lead', channel: 'instagram', silenceMs: 0, nudgesSent: 2, sinceLastNudgeMs: 10 * DAY })
           expect(d.act).toBe(true)
           expect(d.kind).toBe('offer')
         })

         it('stops for good once the cap is hit, even with huge silence', () => {
           const d = decideNurture({ stage: 'lead', channel: 'instagram', silenceMs: 100 * DAY, nudgesSent: MAX_NUDGES, sinceLastNudgeMs: 100 * DAY })
           expect(d.act).toBe(false)
           expect(d.reason).toMatch(/cap/)
         })

         it('gives more room after an engaged-but-unconverted nudge instead of crowding', () => {
           const base = { stage: 'lead' as const, channel: 'instagram' as const, silenceMs: 0, nudgesSent: 1 }
           const soon = decideNurture({ ...base, sinceLastNudgeMs: 4 * DAY, engagedSinceLastNudge: true })
           const notEngaged = decideNurture({ ...base, sinceLastNudgeMs: 4 * DAY, engagedSinceLastNudge: false })
           expect(soon.act).toBe(false)
           expect(notEngaged.act).toBe(true)
         })

         it('requires a template when a WhatsApp contact is outside the service window', () => {
           const d = decideNurture({ stage: 'lead', channel: 'whatsapp', silenceMs: 25 * HOUR, nudgesSent: 0, outsideServiceWindow: true })
           expect(d).toMatchObject({ act: true, requiresTemplate: true })
         })

         it('never requires a template on Instagram', () => {
           const d = decideNurture({ stage: 'lead', channel: 'instagram', silenceMs: 25 * HOUR, nudgesSent: 0, outsideServiceWindow: true })
           expect(d.requiresTemplate).toBeFalsy()
         })
})
