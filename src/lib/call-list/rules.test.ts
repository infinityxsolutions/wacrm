import { describe, expect, it } from 'vitest'
import { toCsv } from './csv'
import { latestFollowUp } from './load'
import { callTime, formTiming, phoneInFormText, sortCallList, toCallListItem, type PersonFacts } from './rules'

const NOW = Date.parse('2027-01-01T11:00:00Z')
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString()
const person = (patch: Partial<PersonFacts> = {}): PersonFacts => ({
  key: 'contact:1', name: 'A', phone: '919876543210', interest: null, source: 'whatsapp', createdAt: ago(50), chats: [], messages: [],
  form: null, qualified: false, preferredTime: null, settled: false, optedOut: false, followUp: { status: null, note: null, at: null }, ...patch,
})
const chat = (hours: number | null) => ({ channel: 'instagram' as const, id: 'x', waitingSince: hours === null ? null : ago(hours), href: '/instagram?c=x' })
const item = (patch: Partial<PersonFacts>, hour = 17) => toCallListItem(person(patch), NOW, hour)
const soonForm = { at: ago(30), answers: [{ question: 'when would you like to visit?', answer: 'this_week' }, { question: 'best time', answer: '5pm_to_8pm' }] }

describe('toCallListItem', () => {
  it('is urgent while a free reply is still possible, and says until when', () => {
    expect(item({ chats: [chat(22)], messages: [{ text: 'Can discuss on Call. ❓', at: ago(22) }] })).toMatchObject({
      level: 'urgent', reasons: ['reply_ending', 'asked_call'], replyBy: new Date(NOW + 2 * 3_600_000).toISOString(),
    })
    expect(item({ chats: [chat(2)] })).toMatchObject({ level: 'urgent', reasons: ['reply_waiting'] })
  })
  it('stays urgent after the reply time when they asked for a call', () => {
    expect(item({ chats: [chat(27)], messages: [{ text: 'Call me', at: ago(27) }] })).toMatchObject({ level: 'urgent', reasons: ['asked_call'], replyBy: null })
  })
  it('reads the form: soon is ready to book, later is later, and the call time can be now', () => {
    expect(item({ form: soonForm })).toMatchObject({ level: 'ready', reasons: ['form_soon'], callTime: '5pm to 8pm', callNow: true })
    expect(item({ form: soonForm }, 11)).toMatchObject({ callNow: false })
    expect(item({ form: { at: ago(30), answers: [{ question: 'when', answer: 'in_the_next_2_weeks' }] } })).toMatchObject({ level: 'later' })
  })
  it('leaves out people who only asked the price, or only tapped the ad', () => {
    expect(item({ messages: [{ text: 'How much does it cost?', at: ago(5) }] })).toBeNull()
    expect(item({ messages: [{ text: 'Hi, I saw your ad for a visit. Please share the details.', at: ago(5) }] })).toBeNull()
  })
  it('leaves out people selling to the business', () => {
    expect(item({ chats: [chat(2)], messages: [{ text: 'Hello! I offer professional video services', at: ago(2) }] })).toBeNull()
  })
  it('never lists someone who opted out, said no, or already has a visit', () => {
    expect(item({ form: soonForm, optedOut: true })).toBeNull()
    expect(item({ form: soonForm, settled: true })).toBeNull()
    expect(item({ form: soonForm, messages: [{ text: 'No thanks', at: ago(1) }] })).toBeNull()
  })
  it('follows what the team did, until the customer writes again', () => {
    const wrote = { messages: [{ text: 'Call me', at: ago(10) }], chats: [chat(10)] }
    expect(item({ ...wrote, followUp: { status: 'booked', note: null, at: ago(1) } })).toBeNull()
    expect(item({ ...wrote, followUp: { status: 'no_answer', note: 'rang twice', at: ago(1) } })).toMatchObject({ level: 'ready', note: 'rang twice' })
    expect(item({ ...wrote, followUp: { status: 'not_interested', note: null, at: ago(20) } })).toMatchObject({ level: 'urgent' })
  })
})

it('puts the reply that ends first on top', () => {
  const list = [item({ key: 'contact:a', form: soonForm })!, item({ key: 'contact:b', chats: [chat(3)] })!, item({ key: 'contact:c', chats: [chat(20)] })!, item({ key: 'contact:d', messages: [{ text: 'call me', at: ago(30) }] })!]
  expect(sortCallList(list).map((i) => i.key)).toEqual(['contact:c', 'contact:b', 'contact:d', 'contact:a'])
})

it('understands form answers and the number in a copied form', () => {
  expect(formTiming([{ question: 'q', answer: 'just_collecting_information' }])).toBeNull()
  expect(callTime([{ question: 'q', answer: '10am_to_1pm' }])).toMatchObject({ from: 10, to: 13 })
  expect(phoneInFormText('Full name: A Phone number: 083320 46464 Best time')).toBe('8332046464')
  expect(phoneInFormText('hello')).toBeNull()
})

it('keeps a lead from running a formula in the downloaded sheet', () => {
  expect(toCsv([['=1+1', 'a "b"']])).toBe('\uFEFF"\'=1+1","a ""b"""')
})

it('uses the newest of the call list and the button tapped on the WhatsApp alert', () => {
  const row = { follow_up_status: 'no_answer' as const, follow_up_note: 'n', follow_up_at: ago(5), owner_outcome: 'booked', owner_outcome_at: ago(2) }
  expect(latestFollowUp(row)).toEqual({ status: 'booked', note: 'n', at: ago(2) })
  expect(latestFollowUp({ ...row, owner_outcome_at: ago(9) })).toMatchObject({ status: 'no_answer' })
})
