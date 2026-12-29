import { describe, expect, it } from 'vitest'
import { fakeDb } from '@/lib/instagram/fake-db.test-util'
import { decideNurture, SOFT_REFUSAL_PAUSE_MS } from './engine'
import { detectRefusal, isAcknowledgement } from './refusal'
import { scanNurtureCandidates } from './scan'
import { recordRefusal, trackInbound } from './track'

describe('detectRefusal', () => {
  it.each([
    'STOP', 'please stop', 'Not interested', "I'm not interested, thanks", 'Stop messaging me', "Don't message me", 'do not send me any more messages',
    'wrong number', 'interest ledu andi', 'message cheyakandi', 'msg pampoddu', 'message mat karo', 'interest nahi hai',
    'మెసేజ్ చేయకండి', 'ఆసక్తి లేదు', 'मैसेज मत करो', 'रुचि नहीं है', '💬 Comment: not interested',
  ])('hard: %s', (t) => expect(detectRefusal(t)).toBe('hard'))

  it.each([
    'No thanks its ok', 'No thank you', "no, it's fine", 'No need', "I don't want it", 'not required', 'vaddu andi', 'Avasaram ledu',
    'nahi chahiye', 'వద్దు', 'అవసరం లేదు', 'नहीं चाहिए',
  ])('soft: %s', (t) => expect(detectRefusal(t)).toBe('soft'))

  it.each([
    'No thank you, I need some time to think about it first.', "I'll think about it", 'Not now', 'later', 'just checking, maybe next month',
    'no', 'ok', "it's ok", 'Address ?', 'No thanks, but how much is cleaning?', 'not interested in implants, but I want gap closure',
    "Don't message, call me", "don't contact me before 5", "I didn't get your message", "I don't get your messages properly", 'the bleeding will not stop', 'can you stop the pain',
    'No need to worry, I will come Saturday', '', 'tarvata chustanu',
  ])('left to the AI: %s', (t) => expect(detectRefusal(t)).toBeNull())
})

it('tells a goodbye from renewed interest', () => {
  for (const t of ['ok', 'Okay thanks', 'tq', '👍', 'sare andi', 'ठीक है']) expect(isAcknowledgement(t)).toBe(true)
  for (const t of ['', 'ok?', 'ok Saturday', 'how much', 'Address']) expect(isAcknowledgement(t)).toBe(false)
})

const T0 = new Date('2026-12-29T06:00:00Z')
const later = (ms: number) => new Date(T0.getTime() + ms)
const DAY = 86_400_000
const inbound = (db: ReturnType<typeof fakeDb>['db'], text: string, now = T0) =>
  trackInbound(db, { accountId: 'A', channel: 'whatsapp', conversationId: 'cv1', contactId: 'c1', now, text })

describe('tracking refusals', () => {
  it('a hard no stops follow-ups on every channel of that person, for good', async () => {
    const f = fakeDb({
      nurture_contacts: [
        { id: 'ig', account_id: 'A', channel: 'instagram', conversation_id: 'x', contact_id: 'c1', opted_out: false },
        { id: 'other', account_id: 'A', channel: 'whatsapp', conversation_id: 'y', contact_id: 'c2', opted_out: false },
        { id: 'wa', account_id: 'A', channel: 'whatsapp', conversation_id: 'cv1', contact_id: 'c1', opted_out: false },
      ],
    })
    await inbound(f.db, 'Stop messaging me')
    await inbound(f.db, 'hello, what time do you open', later(DAY))
    const by = (id: string) => f.tables.nurture_contacts!.find((r) => r.id === id)!
    expect(by('wa')).toMatchObject({ opted_out: true, refusal: 'hard' })
    expect(by('ig').opted_out).toBe(true)
    expect(by('other').opted_out).toBe(false)
  })

  it('a soft no survives "ok thanks" and is forgotten when they ask something', async () => {
    const f = fakeDb()
    await inbound(f.db, 'No thanks its ok')
    await inbound(f.db, 'ok thanks')
    expect(f.tables.nurture_contacts![0]).toMatchObject({ refusal: 'soft', refused_at: T0.toISOString() })
    expect(f.tables.nurture_contacts![0]!.opted_out).not.toBe(true)
    await inbound(f.db, 'how much is cleaning', later(DAY))
    expect(f.tables.nurture_contacts![0]).toMatchObject({ refusal: null, refused_at: null })
  })

  it('does not touch another account', async () => {
    const f = fakeDb({ nurture_contacts: [{ id: 'n', account_id: 'B', channel: 'whatsapp', conversation_id: 'cv1', contact_id: null, opted_out: false }] })
    await recordRefusal(f.db, { accountId: 'A', channel: 'whatsapp', conversationId: 'cv1', level: 'hard', now: T0 })
    expect(f.tables.nurture_contacts![0]!.opted_out).toBe(false)
  })
})

describe('follow-ups after a soft no', () => {
  const base = { stage: 'lead' as const, channel: 'whatsapp' as const, silenceMs: 60 * DAY, nudgesSent: 1, sinceLastNudgeMs: 60 * DAY, outsideServiceWindow: true }

  it('waits about a month, follows up once, then stops', () => {
    expect(decideNurture({ ...base, softRefusal: { sinceMs: SOFT_REFUSAL_PAUSE_MS - 1, nudgedSince: false } }).act).toBe(false)
    expect(decideNurture({ ...base, softRefusal: { sinceMs: SOFT_REFUSAL_PAUSE_MS, nudgedSince: false } })).toMatchObject({ act: true, kind: 'final_call', requiresTemplate: true })
    expect(decideNurture({ ...base, softRefusal: { sinceMs: 90 * DAY, nudgedSince: true } }).act).toBe(false)
  })

  it('holds through the real scan', async () => {
    const f = fakeDb()
    await inbound(f.db, 'No thanks its ok')
    Object.assign(f.tables.nurture_contacts![0]!, { nudges_sent: 0, last_nudge_at: null, opted_out: false, engaged_since_last_nudge: false })
    const scan = (now: Date) =>
      scanNurtureCandidates({ db: f.db, now: () => now, outsideServiceWindow: async () => true, generateMessage: async () => 'hi', send: async () => true })
    expect((await scan(later(5 * DAY))).sent).toBe(0)
    expect((await scan(later(31 * DAY))).sent).toBe(1)
    expect((await scan(later(90 * DAY))).sent).toBe(0)
  })
})
